import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { computeBirth, fallbackSeed, seedPrompt } from './identity.js';
import { createWatch, MAX_PER_DAY as WATCH_MAX_PER_DAY } from './watch/index.js';
import { createDaily } from './daily.js';

export const name = 'dsh-cozy-room';
export const inject = ['llm', 'agentDefaultModel'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PORT = Number(process.env.DSH_COZY_ROOM_PORT) || 8140;
const BUILD_ID = 'dsh-cozy-room:1.3.0';
const PORT_SCAN = 12;
const DATA_DIR = process.env.DSH_COZY_ROOM_DATA || path.join(os.homedir(), '.dsh', 'cozy-room');
const IDENTITY_FILE = path.join(DATA_DIR, 'identity.json');
const MEMORY_FILE = path.join(DATA_DIR, 'memory.jsonl');
const SELF_FILE = path.join(DATA_DIR, 'self.md');
const USER_FILE = path.join(DATA_DIR, 'user.md');
// TASKS/010 — study / video / purse live under the same data dir.
const BOOKS_DIR = path.join(DATA_DIR, 'books');
const BOOKS_INDEX = path.join(BOOKS_DIR, 'index.json');
const VIDEOS_FILE = path.join(DATA_DIR, 'videos.json');
const PURSE_FILE = path.join(DATA_DIR, 'purse.json');
const CHUNK_SIZE = 3000;
const STUDY_TIMEOUT_MS = 60000;

function readMemories() {
  try {
    return fs.readFileSync(MEMORY_FILE, 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function appendMemories(entries) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const seen = new Set(readMemories().map((m) => m.id));
  const fresh = [];
  for (const e of entries) {
    if (!e || !e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    fresh.push(e);
  }
  if (!fresh.length) return 0;
  fs.appendFileSync(MEMORY_FILE, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  // 新记忆落地的那一刻，顺手去旧记忆里找「这跟我以前想过的是一回事」的那几条：
  // 记一条双向链接，并把旧的加热，下次检索更容易浮上来。
  // 只按词面重叠算，不花模型调用。
  try { awakenLinks(fresh); } catch { /* 关联是锦上添花，坏了不影响记忆本身 */ }
  return fresh.length;
}

/**
 * 同一个 id 的记忆已经有的话，用这份新的替换掉那一行。
 * 视频是「先看（只有她那句）→ 后来才写心得（内容/感想/落回自己）」，
 * 记忆得跟着补全，不能一条视频留两条记忆。
 */
function upsertMemory(entry) {
  if (!entry || !entry.id) return 0;
  let lines = [];
  try { lines = fs.readFileSync(MEMORY_FILE, 'utf8').split('\n').filter(Boolean); } catch { lines = []; }
  let hit = false;
  const out = lines.map((line) => {
    try {
      const m = JSON.parse(line);
      if (m && m.id === entry.id) { hit = true; return JSON.stringify(entry); }
    } catch { /* 坏行原样留着 */ }
    return line;
  });
  if (!hit) return appendMemories([entry]);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = MEMORY_FILE + '.tmp';
  fs.writeFileSync(tmp, out.join('\n') + '\n', 'utf8');
  fs.renameSync(tmp, MEMORY_FILE);
  return 1;
}

/** 视频心得写好之后，把那条记忆从「一句话」补成三段式（内容 / 我想 / 落回我自己）。 */
function upgradeVideoMemory(video, digest) {
  if (!video || !video.id) return 0;
  const rows = readMemories();
  const tail = video.notes && video.notes.self ? ['对自己'] : [];
  let n = 0;
  for (const id of ['m_' + video.id + '_watch', 'm_' + video.id + '_self']) {
    const prev = rows.find((m) => m.id === id);
    if (!prev) continue;
    const tags = Array.from(new Set((Array.isArray(prev.tags) ? prev.tags : []).concat(tail)));
    n += upsertMemory(Object.assign({}, prev, {
      text: watchMemoryText(id.endsWith('_self') ? '自己刷到《' : '看了《', video, digest || video.digest),
      tags,
    }));
  }
  return n;
}

// 「新记忆唤醒旧记忆」只用这一个文件记，不回头改 memory.jsonl（那东西只追加）。
//   edges: { 记忆id: [被唤醒/唤醒它的记忆id, …] }   —— 双向
//   heat:  { 记忆id: { n, at } }                  —— 被想起几次、最后一次什么时候
const MEMORY_LINKS_FILE = path.join(DATA_DIR, 'memory-links.json');
// 房间的「自述」（屋里有哪些家具、各在哪面墙）：房间 iframe 每次改动推一份过来，
// 手机覆盖层的聊天也能用上——她要是看不见自己屋里有什么，就会答「我房间里是有鱼缸，可不知道在哪」。
const ROOM_LOOK_FILE = path.join(DATA_DIR, 'room-look.json');

function readRoomLook() {
  try {
    const o = JSON.parse(fs.readFileSync(ROOM_LOOK_FILE, 'utf8')) || {};
    return typeof o.text === 'string' ? o.text : '';
  } catch { return ''; }
}

function writeRoomLook(text) {
  try {
    const t = String(text || '').slice(0, 900);
    if (!t) return false;
    if (readRoomLook() === t) return true;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(ROOM_LOOK_FILE, JSON.stringify({ text: t, ts: Date.now() }), 'utf8');
    return true;
  } catch { return false; }
}

function readLinks() {
  try {
    const o = JSON.parse(fs.readFileSync(MEMORY_LINKS_FILE, 'utf8')) || {};
    return {
      edges: o.edges && typeof o.edges === 'object' ? o.edges : {},
      heat: o.heat && typeof o.heat === 'object' ? o.heat : {},
    };
  } catch { return { edges: {}, heat: {} }; }
}

function writeLinks(links) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(MEMORY_LINKS_FILE, JSON.stringify(links), 'utf8');
  } catch { /* ignore */ }
}

/** 一条记忆的「词面」：正文 + 标签 + 来源。用来算两条记忆像不像。 */
function memoryBag(m) {
  return String(m.text || '') + ' ' + (Array.isArray(m.tags) ? m.tags.join(' ') : '') + ' ' + String(m.source || '');
}

/**
 * 新记忆 → 旧记忆的关联唤醒。
 * 至少有 2 个词撞上（同义词/同题材/同一种口味）才算「想起来」，
 * 一次最多连两条：连太多就不是联想，是糊成一团。
 */
function awakenLinks(fresh) {
  const rows = readMemories();
  if (!rows.length) return [];
  const freshIds = new Set(fresh.map((e) => e.id));
  const links = readLinks();
  const now = Date.now();
  const woke = [];
  for (const e of fresh) {
    const terms = memoryTerms(memoryBag(e));
    if (terms.length < 2) continue;
    const hits = [];
    for (const m of rows) {
      if (!m || !m.id || m.id === e.id || freshIds.has(m.id)) continue;
      const text = String(m.text || '');
      if (!text) continue;
      const tags = Array.isArray(m.tags) ? m.tags.join(' ') : '';
      let score = 0;
      let overlap = 0;
      for (const w of terms) {
        let hit = 0;
        if (text.indexOf(w) >= 0) hit += 1;
        if (tags.indexOf(w) >= 0) hit += 1;
        if (hit) { overlap += 1; score += hit === 2 ? 4 : 3; }
      }
      if (overlap >= 2 && score >= 6) hits.push({ m, score });
    }
    hits.sort((a, b) => (b.score - a.score) || ((Number(b.m.importance) || 0) - (Number(a.m.importance) || 0)));
    for (const h of hits.slice(0, 2)) {
      const a = (links.edges[e.id] = Array.isArray(links.edges[e.id]) ? links.edges[e.id] : []);
      if (a.indexOf(h.m.id) < 0) a.push(h.m.id);
      while (a.length > 6) a.shift();
      const b = (links.edges[h.m.id] = Array.isArray(links.edges[h.m.id]) ? links.edges[h.m.id] : []);
      if (b.indexOf(e.id) < 0) b.push(e.id);
      while (b.length > 6) b.shift();
      const prev = links.heat[h.m.id] || {};
      links.heat[h.m.id] = { n: Math.min(9, (Number(prev.n) || 0) + 1), at: now };
      woke.push({ by: String(e.text || ''), old: String(h.m.text || '') });
    }
  }
  if (woke.length) writeLinks(links);
  return woke;
}

/**
 * 把一条记忆被它唤醒的旧记忆捞出来（只取一条，别堆）。
 * 给提示词用：「这条让你想起：…」——她的感想因此能接上更早的自己。
 */
function wokeText(id, rows, links) {
  const list = links.edges[id];
  if (!Array.isArray(list) || !list.length) return '';
  const byId = new Map(rows.map((m) => [m.id, m]));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = byId.get(list[i]);
    if (m && m.text) return String(m.text).slice(0, 90);
  }
  return '';
}

/** 中文按二元组、英文按词切，去掉到处都有的词。 */
function memoryTerms(text, limit = 20) {
  const STOP = new Set(['今天', '昨天', '什么', '怎么', '我们', '你们', '那个', '这个', '一下', '还是',
    '就是', '不是', '可以', '现在', '时候', '觉得', '知道', '然后', '因为', '所以', '自己', '一个']);
  const q = String(text || '');
  const out = new Set();
  for (const w of (q.match(/[a-zA-Z0-9_]{2,}/g) || [])) out.add(w.toLowerCase());
  for (const s of q.replace(/[^\u4e00-\u9fa5]+/g, ' ').split(/\s+/).filter((x) => x.length >= 2)) {
    if (s.length <= 3) out.add(s);
    else for (let i = 0; i + 2 <= s.length; i += 1) out.add(s.slice(i, i + 2));
  }
  for (const s of STOP) out.delete(s);
  const all = [...out];
  if (all.length <= limit) return all;
  // 记忆长（三段式能到 400 字）时不能只取开头那几个词：均匀取样，
  // 让词面覆盖整条，否则「说同一件事」的两条会因为在后半段而连不上。
  const picked = [];
  const step = all.length / limit;
  for (let i = 0; i < limit; i += 1) picked.push(all[Math.floor(i * step)]);
  return [...new Set(picked)];
}

/**
 * 从她现在的记忆里挑和眼前这件事相关的几条。
 * 她现在想什么，感想要长在这上面，而不是每次从人设模板里现编。
 * 一条都不沾边时，退回最近、最重要的几条（那就是她此刻的样子）。
 */
function scoreMemories(keywords) {
  const rows = readMemories();
  if (!rows.length) return { rows, picked: [] };
  const links = readLinks();
  const now = Date.now();
  const terms = memoryTerms(keywords);
  const scored = rows.map((m) => {
    const text = String(m.text || '');
    const tags = Array.isArray(m.tags) ? m.tags.join(' ') : '';
    const src = String(m.source || '');
    let score = 0;
    for (const t of terms) {
      if (text.indexOf(t) >= 0) score += 3;
      if (tags.indexOf(t) >= 0) score += 1;
      if (src.indexOf(t) >= 0) score += 1;
    }
    // 被新记忆唤醒过的那几条更「热」：同一个念头反复回来，说明它对她还活着。
    // 但热度只加一点点，不许盖过「真的说到同一件事」。
    const h = links.heat[m.id];
    if (h && h.n) {
      const age = Math.max(0, now - (Number(h.at) || 0)) / 86400000;
      score += Math.min(3, (Number(h.n) || 0) * 0.8) * Math.max(0, 1 - age / 30);
    }
    return { id: m.id, text: text.slice(0, 110), full: text, score, imp: Number(m.importance) || 0, ts: Number(m.ts) || 0 };
  }).filter((x) => x.text);
  return { rows, links, picked: scored };
}

function pickMemories(keywords, limit = 6) {
  const { picked: scored } = scoreMemories(keywords);
  if (!scored.length) return [];
  const hit = scored.filter((x) => x.score > 0).sort((a, b) => (b.score - a.score) || (b.imp - a.imp) || (b.ts - a.ts));
  if (hit.length >= limit) return hit.slice(0, limit).map((x) => x.text);
  const rest = scored.filter((x) => x.score === 0)
    .sort((a, b) => (b.imp - a.imp) || (b.ts - a.ts))
    .slice(0, Math.max(0, limit - hit.length)).map((x) => x.text);
  return hit.map((x) => x.text).concat(rest);
}

/**
 * 带「谁想起谁」的检索：命中的记忆如果有唤醒链接，就把被它唤醒的那条旧记忆也带上，
 * 写成「…　←　让你想起：…」。她写感想时会顺着这条线接上更早的自己。
 */
function pickMemoryTraces(keywords, limit = 6) {
  const { rows, links, picked: scored } = scoreMemories(keywords);
  if (!scored.length) return [];
  const ordered = scored.filter((x) => x.score > 0).sort((a, b) => (b.score - a.score) || (b.imp - a.imp) || (b.ts - a.ts));
  const rest = scored.filter((x) => x.score === 0).sort((a, b) => (b.imp - a.imp) || (b.ts - a.ts));
  const take = ordered.concat(rest).slice(0, Math.max(1, limit));
  const out = [];
  for (const x of take) {
    const old = wokeText(x.id, rows, links);
    out.push(old ? x.text + '　←　让你想起：' + old : x.text);
  }
  return out;
}

function readIdentity() {
  try { return JSON.parse(fs.readFileSync(IDENTITY_FILE, 'utf8')); } catch { return null; }
}

// 聊天诊断：谁发的（房间 or GUI 覆盖层）、有没有回、多久。排查「她不回」用。
const CHAT_LOG = path.join(DATA_DIR, 'chat.log');
function chatDiag(body, result) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      via: String((body && body.via) || 'room'),
      len: String((body && body.text) || '').length,
      head: String((body && body.text) || '').slice(0, 30),
      ok: !!(result && result.ok),
      replyLen: String((result && result.text) || '').length,
      reason: (result && !result.ok && result.reason) || '',
    });
    fs.appendFileSync(CHAT_LOG, line + '\n', 'utf8');
  } catch (e) {}
}

function writeIdentity(identity) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(IDENTITY_FILE, JSON.stringify(identity, null, 2), 'utf8');
  const lines = [
    '# 我是谁',
    '',
    `出生：${identity.birthday}（${identity.sign}，${identity.animal}年）`,
    `八字：${identity.bazi.text}`,
    '',
    '最初的样子：',
    ...identity.traits.map((t) => `- ${t}`),
    '',
    identity.line,
    '',
    ...(Array.isArray(identity.likes) && identity.likes.length ? ['喜欢：', ...identity.likes.map((t) => `- ${t}`), ''] : []),
    ...(Array.isArray(identity.dislikes) && identity.dislikes.length ? ['讨厌：', ...identity.dislikes.map((t) => `- ${t}`), ''] : []),
    ...(Array.isArray(identity.wants) && identity.wants.length ? ['想要：', ...identity.wants.map((t) => `- ${t}`), ''] : []),
    '> 这只是开始，会被之后经历的事改写。',
  ];
  fs.writeFileSync(SELF_FILE, lines.join('\n'), 'utf8');
}

// `llm.stream` always ends with exactly one terminal `finish` chunk; a failed
// call is NOT an exception, it is `finish.reason = {kind:'error', failure}`.
// Ignoring it made every model failure look like an empty answer (2026-11-19:
// reasoningEffort:'off' is unsupported on bailian/deepseek-v4.1-flash, so she
// silently fell back to canned lines for days).
function streamText(chunk, out, state) {
  if (!chunk || typeof chunk !== 'object') return;
  // Chunk protocol: {type:'text-delta'|'reasoning-delta'|'block-start'|...}.
  // Reasoning deltas also carry `.text`; pushing them glued her inner monologue
  // onto every answer ("（她这么晚问我在做什么…）刚把花浇了"), which read as
  // 词不达意. Only visible text counts.
  const t = chunk.type;
  if (t === 'reasoning-delta' || t === 'tool-call-delta') return;
  if (typeof chunk.text === 'string' && (t === 'text-delta' || t === undefined)) out.push(chunk.text);
  if (Array.isArray(chunk.blocks)) {
    for (const b of chunk.blocks) if (b && b.type === 'text' && typeof b.text === 'string') out.push(b.text);
  }
  if (t === 'finish' && state) state.finish = chunk.reason || { kind: 'unknown' };
}

function finishFailure(state) {
  const r = state && state.finish;
  if (!r) return null;
  if (r.kind !== 'error' && r.kind !== 'aborted') return null;
  const f = r.failure || {};
  const code = f.code || String(r.kind);
  return {
    reason: r.kind === 'aborted' ? 'model-aborted' : 'model-error',
    code,
    message: f.message ? code + ': ' + f.message : code,
  };
}

async function llmSeed(ctx, birth) {
  try {
    const llm = ctx.llm;
    if (!llm || typeof llm.stream !== 'function') return null;
    const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
    if (!sel || !sel.provider || !sel.model) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30000);
    const out = [];
    const state = {};
    try {
      for await (const chunk of llm.stream({
        provider: sel.provider,
        model: sel.model,
        sessionId: 'dsh-cozy-room:identity',
        system: '',
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: seedPrompt(birth) }],
          source: { kind: 'user' },
        }],
        temperature: 1,
          signal: ac.signal,
      })) streamText(chunk, out, state);
    } finally {
      clearTimeout(timer);
    }
    const failed = finishFailure(state);
    if (failed) {
      ctx.logger?.warn?.('[dsh-cozy-room] identity seed model failed: ' + failed.message);
      return null;
    }
    const raw = out.join('').trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!Array.isArray(parsed.traits) || parsed.traits.length === 0) return null;
    return {
      traits: parsed.traits.map((t) => String(t).slice(0, 24)).slice(0, 6),
      likes: Array.isArray(parsed.likes) ? parsed.likes.map((t) => String(t).slice(0, 24)).slice(0, 4) : [],
      dislikes: Array.isArray(parsed.dislikes) ? parsed.dislikes.map((t) => String(t).slice(0, 24)).slice(0, 3) : [],
      wants: Array.isArray(parsed.wants) ? parsed.wants.map((t) => String(t).slice(0, 24)).slice(0, 3) : [],
      line: String(parsed.line || '').slice(0, 60),
      source: 'llm',
    };
  } catch (error) {
    ctx.logger?.warn?.('[dsh-cozy-room] identity seed failed: ' + (error && error.message));
    return null;
  }
}

function readSelfText() {
  try { return fs.readFileSync(SELF_FILE, 'utf8'); } catch { return ''; }
}

function readUserText() {
  try { return fs.readFileSync(USER_FILE, 'utf8'); } catch { return ''; }
}

function timeLine() {
  const now = new Date();
  const h = now.getHours();
  const slot = h >= 23 ? '深夜' : h >= 19 ? '晚上' : h >= 17 ? '傍晚' : h >= 13 ? '下午' : h >= 11 ? '中午' : h >= 9 ? '上午' : h >= 7 ? '早上' : h >= 5 ? '清晨' : '凌晨';
  return `${now.getMonth() + 1}月${now.getDate()}日 ${slot} ${String(h).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

async function quipReply(ctx, body) {
  const llm = ctx.llm;
  const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
  if (!llm || typeof llm.stream !== 'function' || !sel || !sel.provider || !sel.model) {
    return { ok: false, reason: 'llm-missing' };
  }
  const id = readIdentity() || {};
  const name = id.name || '小蓝';
  const selfText = readSelfText().slice(0, 1200);
  const system = [
    '你是「' + name + '」。',
    selfText,
    '现在只说一句很短的日常话，不超过 20 个字。',
    '要求：第一人称；像随口嘀咕；不写动作描写、不用括号、不加引号、不提“人设/设定”；不要问问题。',
  ].filter(Boolean).join('\n');
  const user = '此刻：' + String(body.kind || '发着呆') + '。说一句。';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10000);
  const out = [];
    const state = {};
  try {
    for await (const chunk of llm.stream({
      provider: sel.provider,
      model: sel.model,
      sessionId: 'dsh-cozy-room:quip',
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }], source: { kind: 'user' } }],
      temperature: 1,
      signal: ac.signal,
    })) streamText(chunk, out, state);
  } catch (error) {
    return { ok: false, reason: String(error && error.message) };
  } finally {
    clearTimeout(timer);
  }
  const failed = finishFailure(state);
  if (failed) return { ok: false, ...failed };
  let text = out.join('').trim().replace(/^["“”]|["“”]$/g, '').replace(/\s+/g, '');
  if (!text) return { ok: false, reason: 'empty' };
  return { ok: true, text: text.slice(0, 28) };
}

/**
 * 她自己在看的书（纯本地读索引，不花模型）—— 聊天里问「你在看什么书」能顺着答，
 * 也让她记得「这本是我自己挑的、读到哪儿了」。
 */
function booksBrief() {
  let books = [];
  try { books = readBooks(); } catch { return ''; }
  if (!books.length) return '';
  const open = books.filter((b) => Number(b.cursor || 0) < Number(b.chunks || 0));
  const st = readBookPick();
  const cur = (st.id && books.find((b) => b.id === st.id)) || open[0] || books[0];
  if (!cur) return '';
  const done = !(Number(cur.cursor || 0) < Number(cur.chunks || 0));
  const why = String(cur.pickWhy || st.why || '').trim();
  const others = open.filter((b) => b.id !== cur.id).map((b) => '《' + String(b.title || '').slice(0, 20) + '》').slice(0, 4);
  const bits = ['你在看的书：《' + String(cur.title || '').slice(0, 30) + '》' +
    (done ? '（已经读完了）' : '（读到第 ' + (Number(cur.cursor || 0) + 1) + ' / ' + Number(cur.chunks || 0) + ' 段，接着上次的地方往下读）') +
    (why ? '，是你自己挑的，当时想的是「' + why.slice(0, 40) + '」' : '')];
  if (others.length) bits.push('书架上还没读完的：' + others.join('、'));
  return bits.join('；') + '。问起读书就照这个说，别报成一整份书单。';
}

/** 聊天：拼提示词 → 流式生成她那句话。 */
async function chatReply(ctx, body) {
  const llm = ctx.llm;
  if (!llm || typeof llm.stream !== 'function') return { ok: false, reason: 'llm-missing' };
  const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
  if (!sel || !sel.provider || !sel.model) return { ok: false, reason: 'model-missing' };

  const selfText = readSelfText();
  const mem = Array.isArray(body.memories) ? body.memories.slice(0, 10).map((x) => String(x).slice(0, 80)) : [];
  const recent = Array.isArray(body.recent) ? body.recent.slice(-6).map((x) => String(x).slice(0, 60)) : [];
  const roomText = String(body.room || '').replace(/\s+/g, ' ').trim().slice(0, 700);
  const bookLine = booksBrief();
  const id = readIdentity() || {};
  const name = id.name || '小蓝';
  const userText = readUserText();
  const system = [
    `你的名字是“${name}”。`,
    selfText || '我是一个刚住进这个房间的人，还在认识自己。',
    '',
    '说话规则：用第一人称，像日常聊天，1–3 句，80 字以内；不写动作描写，不用括号，不提“人设/设定”；直接回应 ta 最后这句话，不要用“嗯嗯我在”这种套话；ta 问事情就正面答，不知道就说不知道，别编。',
    ...(body.command && body.command.kind ? [`刚才 ta 让你做「${body.command.kind}」，你${body.command.refused ? '拒绝了' : '已经去做了'}；用一句自然的话回应，不要重复解释动作。`] : []),
    `现在：${timeLine()}${body.state ? '；' + body.state : ''}`,
    mem.length ? '我记得：\n- ' + mem.join('\n- ') : '',
    recent.length ? '最近聊过：\n' + recent.join('\n') : '',
    body.dailyShare ? `你今晚在日记里写了想跟 ta 说的话：「${String(body.dailyShare).slice(0, 140)}」。这话现在说得出口就自然地说一句；不想说也可以不说，不要提「日记」这两个字。` : '',
    body.dailyRecall ? `你想起了这几天的事（这是你自己记下来的，可以自然地提起，别像在查档案、别说「日志」两个字）：\n${String(body.dailyRecall).slice(0, 700)}` : '',
    roomText ? `你屋里现在这样（这就是你天天待着的房间，你看得见；ta 问你屋里的东西、鱼缸在哪儿、什么东西放哪儿，就照这个答，别人说「你看不见房间」是错的。上面没写到的细节说记不清，别编位置）：\n${roomText}` : '',
    bookLine || '',
    userText ? '你认识的 ta：\n' + userText.slice(0, 1200) : '',
  ].filter(Boolean).join('\n');

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  const out = [];
    const state = {};
  try {
    for await (const chunk of llm.stream({
      provider: sel.provider,
      model: sel.model,
      sessionId: 'dsh-cozy-room:chat',
      system,
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: String(body.text || '').slice(0, 500) }],
        source: { kind: 'user' },
      }],
      temperature: 1,
      signal: ac.signal,
    })) streamText(chunk, out, state);
  } catch (error) {
    return { ok: false, reason: 'generate-error', message: String(error && error.message) };
  } finally {
    clearTimeout(timer);
  }
  const failed = finishFailure(state);
  if (failed) return { ok: false, ...failed };
  const text = out.join('').trim().replace(/^["“]|["”]$/g, '');
  if (!text) return { ok: false, reason: 'empty' };
  return { ok: true, text: text.slice(0, 200) };
}

/** 一次性取一段模型文本：把 provider/超时/finish 检查都收在一处。 */
async function quickModelText(ctx, { system, user, sessionId, temperature, timeoutMs }) {
  const llm = ctx.llm;
  if (!llm || typeof llm.stream !== 'function') return { ok: false, reason: 'llm-missing' };
  const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
  if (!sel || !sel.provider || !sel.model) return { ok: false, reason: 'model-missing' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 60000);
  const out = [];
  const state = {};
  try {
    for await (const chunk of llm.stream({
      provider: sel.provider,
      model: sel.model,
      sessionId: sessionId || 'dsh-cozy-room:watch',
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }], source: { kind: 'user' } }],
      temperature: temperature == null ? 1 : temperature,
      signal: ac.signal,
    })) streamText(chunk, out, state);
  } catch (error) {
    return { ok: false, reason: 'generate-error', message: String(error && error.message) };
  } finally {
    clearTimeout(timer);
  }
  const failed = finishFailure(state);
  if (failed) return { ok: false, ...failed };
  const text = out.join('').trim();
  if (!text) return { ok: false, reason: 'empty' };
  return { ok: true, text };
}

/** 她看完一个视频后的那一句：走她自己的模型，保持人格，而且得是【她】的看法——不是给视频写推荐语。 */
async function herVideoLine(ctx, info) {
  const id = readIdentity() || {};
  const name = id.name || '小蓝';
  const d = info.digest;
  const related = pickMemoryTraces([info.title, info.up, d && d.topic, d && d.summary].filter(Boolean).join(' '), 4);
  const selfText = readSelfText().replace(/^#\s*我是谁\s*$/m, '').trim();
  const system = [
    `你的名字是“${name}”。`,
    selfText ? '你是这样的人：\n' + selfText.slice(0, 800) : '',
    related.length ? '你脑子里现在还记着这些事（箭头后面是这条让你想起来的旧事）：\n- ' + related.join('\n- ') : '',
    '你刚看完一个视频。用第一人称说 1–2 句，40 字以内。',
    '说你自己的反应——记住什么、哪儿没想到、想不想再看这个题材；是你的口味，不是给视频写推荐语。',
    '能接上你记得的那些事就接（跟你以前刷到的、你自己想做的比一比），别装成第一次有想法。',
    '如果你看完想做点什么，可以直接说想做什么、想试试什么——不要写成计划，就一句。',
    '不喜欢就直接说不喜欢，别捧场。',
    '不要复述视频内容，不要写成推荐语或观后感作文，不要用括号和动作描写。',
    info.hasSub
      ? ''
      : '⚠️ 这个视频没有字幕，你只看到标题和简介，没看到画面：只能说从标题想到的，绝对不能编视频里的内容。',
  ].filter(Boolean).join('\n');
  const user = [
    '视频：' + info.title,
    info.up ? 'UP主：' + info.up : '',
    info.duration ? '时长：' + Math.round(info.duration / 60) + ' 分钟' : '',
    d ? '题材：' + d.topic : '',
    d ? '讲了：' + d.summary : '',
    d && d.points.length ? '关键点：' + d.points.slice(0, 3).join('；') : '',
  ].filter(Boolean).join('\n');
  const r = await quickModelText(ctx, { system, user, sessionId: 'dsh-cozy-room:watch', temperature: 1, timeoutMs: 45000 });
  if (!r.ok) return r;
  const text = r.text.slice(0, 120).replace(/\s+/g, '');
  return { ok: true, text, stance: normalizeStance('', text) };
}

async function reflectSelf(ctx, body) {
  const llm = ctx.llm;
  const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
  if (!llm || typeof llm.stream !== 'function' || !sel || !sel.provider || !sel.model) {
    return { ok: false, reason: 'llm-missing' };
  }
  const mem = Array.isArray(body.memories) ? body.memories.slice(0, 40) : [];
  const current = readSelfText();
  const system = [
    '你在更新一个人的「我是谁」。她的人格由她想要什么、喜欢什么、讨厌什么构成。',
    '只输出下面几段，每段以【】开头，不要解释、不要额外标题：',
    '【我】200 字以内，第一人称；保留仍然成立的，改掉已经变化的，允许矛盾。',
    '【最想要】只写 1 条，是她现在最想要的那一件事。',
    '【想要】2–4 条，其他想要的东西或想做的事。',
    '【最讨厌】只写 1 条，最讨厌的。',
    '【讨厌】1–3 条，其他讨厌的。',
    '【喜欢】2–4 条，具体到东西或时刻。',
    '然后单独一行写：===TA===',
    '【ta 是谁】2–4 条，ta 是个什么样的人、做什么事。',
    '【ta 的习惯】2–4 条，作息、说话方式、在意的东西。',
    '【我对 ta 的判断】2–4 条，可以带一点你自己的看法（觉得他嘴硬、有点担心他熬夜），但不要评价人品、不要下结论。',
    '能从经历里推出来的才写；推不出来的宁可不写；已经得到的，不要继续写在想要里。',
  ].join('\n');
  const user = [
    '现在的我：',
    current || '（还没有）',
    '',
    '最近的经历：',
    ...mem.map((m) => `- ${m.text}`),
  ].join('\n');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  const out = [];
    const state = {};
  try {
    for await (const chunk of llm.stream({
      provider: sel.provider,
      model: sel.model,
      sessionId: 'dsh-cozy-room:reflect',
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }], source: { kind: 'user' } }],
      temperature: 0.8,
      signal: ac.signal,
    })) streamText(chunk, out, state);
  } catch (error) {
    return { ok: false, reason: String(error && error.message) };
  } finally {
    clearTimeout(timer);
  }
  const failed = finishFailure(state);
  if (failed) return { ok: false, ...failed };
  let text = out.join('').trim();
  if (!text) return { ok: false, reason: 'empty' };
  const parts = text.split(/={3,}\s*TA\s*={3,}/i);
  const minePart = (parts[0] || '').trim();
  const taPart = (parts[1] || '').trim();
  let selfTextClean = minePart
    .replace(/^#\s*我是谁\s*/i, '')
    .replace(/^出生：.*$/m, '')
    .replace(/^八字：.*$/m, '')
    .trim();
  const identity = readIdentity() || {};
  const head = [
    '# 我是谁',
    '',
    identity.birthday ? `出生：${identity.birthday}（${identity.sign}，${identity.animal}年）` : '',
    '',
    selfTextClean,
    '',
    `> 更新于 ${new Date().toLocaleString('zh-CN')}`,
  ].filter((x) => x !== null).join('\n');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SELF_FILE, head, 'utf8');
  if (taPart) {
    fs.writeFileSync(USER_FILE, '# 我认识的 ta\n\n' + taPart + '\n\n> 更新于 ' + new Date().toLocaleString('zh-CN') + '\n', 'utf8');
  }
  return { ok: true, text: selfTextClean, user: taPart };
}

// A partial identity.json (e.g. written by /rename before she ever "was born")
// used to be returned as-is forever, leaving birthday/sign/bazi/traits missing
// (reported 2026-11-19, K01). Fill only what is absent — never overwrite a value.
const IDENTITY_FIELDS = ['birthday', 'sign', 'animal', 'bazi', 'traits', 'line'];

async function backfillIdentity(ctx, identity) {
  const missing = IDENTITY_FIELDS.filter((k) => {
    const v = identity[k];
    return v == null || v === '' || (Array.isArray(v) && !v.length);
  });
  if (!missing.length) return identity;
  let when = new Date();
  try {
    if (identity.birthday) {
      const parsed = new Date(String(identity.birthday).replace(/\//g, '-'));
      if (!Number.isNaN(parsed.getTime())) when = parsed;
    } else if (process.env.DSH_COZY_ROOM_BIRTHDAY) when = new Date(process.env.DSH_COZY_ROOM_BIRTHDAY);
    else {
      const raw = fs.readFileSync(path.join(DATA_DIR, 'birthday.txt'), 'utf8').trim();
      if (raw) when = new Date(raw);
    }
  } catch {}
  const birth = computeBirth(when);
  const seed = (await llmSeed(ctx, birth)) || fallbackSeed(birth.sign, birth.animal);
  const merged = { ...identity };
  for (const k of missing) {
    const v = (birth && birth[k]) ?? (seed && seed[k]);
    if (v != null && v !== '') merged[k] = v;
  }
  if (!merged.name) merged.name = '小蓝';
  if (!merged.createdAt) merged.createdAt = Date.now();
  writeIdentity(merged);
  return merged;
}

async function ensureIdentity(ctx) {
  const cached = readIdentity();
  if (cached) return backfillIdentity(ctx, cached);
  let when = new Date();
  try {
    if (process.env.DSH_COZY_ROOM_BIRTHDAY) when = new Date(process.env.DSH_COZY_ROOM_BIRTHDAY);
    else {
      const raw = fs.readFileSync(path.join(DATA_DIR, 'birthday.txt'), 'utf8').trim();
      if (raw) when = new Date(raw);
    }
  } catch {}
  const birth = computeBirth(when);
  let seed = await llmSeed(ctx, birth);
  if (!seed) seed = fallbackSeed(birth.sign, birth.animal);
  const identity = { ...birth, ...seed, name: '小蓝', createdAt: Date.now() };
  writeIdentity(identity);
  return identity;
}

function resolveRoot() {
  const here = (p) => p && fs.existsSync(path.join(p, 'index.html'));
  const candidates = [
    process.env.DSH_COZY_ROOM_DIR,
    path.join(PKG_ROOT, 'room'),
  ].filter(Boolean);
  return path.resolve(candidates.find(here) || candidates[0]);
}

// ---------------------------------------------------------------- TASKS/010 ---
// Study / video / purse. Pure file + model helpers; all network routes live in
// apply(ctx) below. Every model failure is returned to the caller — never
// replaced with a fabricated note.
function readJsonFile(file, fallback) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v == null ? fallback : v; }
  catch { return fallback; }
}
function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}
function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}
function readBooks() { const v = readJsonFile(BOOKS_INDEX, []); return Array.isArray(v) ? v : []; }
function writeBooks(v) { writeJsonFile(BOOKS_INDEX, v); }
function bookTextFile(id) { return path.join(BOOKS_DIR, String(id).replace(/[^A-Za-z0-9_-]/g, '') + '.txt'); }
function readVideos() { const v = readJsonFile(VIDEOS_FILE, []); return Array.isArray(v) ? v : []; }
function writeVideos(v) { writeJsonFile(VIDEOS_FILE, v); }
function readPurse() {
  const v = readJsonFile(PURSE_FILE, null);
  if (!v || typeof v !== 'object') return { balance: 0, entries: [] };
  return { balance: Number(v.balance) || 0, entries: Array.isArray(v.entries) ? v.entries : [] };
}
function writePurse(v) { writeJsonFile(PURSE_FILE, v); }

/** 记账：正数进账、负数花钱，四舍五入到分。 */
function addPurse(amount, meta) {
  const v = readPurse();
  const amt = Math.round(Number(amount) * 100) / 100;
  v.entries.push({ ts: Date.now(), amount: amt, reason: '', ...meta });
  v.balance = Math.round((v.balance + amt) * 100) / 100;
  writePurse(v);
  return v;
}

const purseDep = {
  balance: () => readPurse().balance,
  spend: (amount, meta) => {
    const cur = readPurse();
    if (cur.balance < amount) return { ok: false, reason: 'no-money', balance: cur.balance };
    const v = addPurse(-Math.abs(amount), meta);
    return { ok: true, balance: v.balance };
  },
  earn: (amount, meta) => {
    const v = addPurse(Math.abs(amount), meta);
    return { ok: true, balance: v.balance };
  },
  /** 先扣钱后知道标题：把最近那条记账的标题补正，别留空。 */
  labelLast: (meta) => {
    const v = readPurse();
    const last = v.entries[v.entries.length - 1];
    if (!last) return { ok: false };
    Object.assign(last, meta || {});
    writePurse(v);
    return { ok: true };
  },
};

function decodeText(buf) {
  let b = buf;
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) b = b.subarray(3);
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(b) }; }
  catch {}
  try { return { ok: true, text: new TextDecoder('gbk').decode(b) }; }
  catch {}
  return { ok: false, reason: 'bad-encoding' };
}
function htmlToText(html) {
  return String(html)
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (all, d) => { try { return String.fromCharCode(Number(d)); } catch { return ''; } })
    .replace(/\n{3,}/g, '\n\n').trim();
}
// Minimal ZIP reader for epub — central directory + stored/deflate, no external
// dependency (fflate is not installed in the DSH runtime).
function readZip(buf) {
  let eocd = -1;
  const floor = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not-a-zip');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = [];
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    files.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return {
    files,
    read(file) {
      const p = file.localOff;
      if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error('bad-local-header');
      const nameLen = buf.readUInt16LE(p + 26);
      const extraLen = buf.readUInt16LE(p + 28);
      const start = p + 30 + nameLen + extraLen;
      const raw = buf.subarray(start, start + file.compSize);
      if (file.method === 0) return raw;
      if (file.method === 8) return zlib.inflateRawSync(raw);
      throw new Error('unsupported-compression:' + file.method);
    },
  };
}
function extractPlainText(name, buf) {
  const ext = path.extname(String(name || '')).toLowerCase().slice(1);
  if (ext === 'epub') {
    const zip = readZip(buf);
    const pick = (re) => zip.files.filter((f) => re.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
    let text = '';
    const candidates = pick(/\.(xhtml|html|htm)$/i).filter((f) => !/(nav|toc|cover)/i.test(f.name));
    const use = candidates.length ? candidates : pick(/\.html?$/i);
    for (const f of use) { try { text += '\n\n' + htmlToText(zip.read(f).toString('utf8')); } catch {} }
    return { ok: !!text.trim(), text: text.trim(), format: 'epub' };
  }
  const decoded = decodeText(buf);
  if (!decoded.ok) return { ok: false, reason: 'bad-encoding' };
  let text = decoded.text;
  if (ext === 'md') {
    text = text
      .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[^\n]*\n?/g, '').replace(/```/g, ''))
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/^\s*>\s?/gm, '');
  }
  return { ok: !!text.trim(), text: text.trim(), format: ext === 'md' ? 'md' : 'txt' };
}
function splitChunks(text, size) {
  const normalized = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  const chapterRe = /^(第[一二三四五六七八九十百千万零〇\d]+[章节回篇部集卷]|Chapter\s+\d+|[零〇一二三四五六七八九十\d]+[、.])/i;
  const chunks = [];
  let cur = '';
  const flush = () => { const t = cur.trim(); if (t) chunks.push(t); cur = ''; };
  for (const p of paragraphs) {
    const piece = p.replace(/\n+/g, '\n');
    if (cur && chapterRe.test(piece) && cur.length >= size * 0.4) flush();
    if (cur.length + piece.length + 2 > size && cur.length >= size * 0.5) flush();
    if (piece.length > size * 1.6) {
      let rest = piece;
      while (rest.length > size) {
        let cut = rest.lastIndexOf('。', size);
        if (cut < size * 0.5) cut = rest.lastIndexOf('\n', size);
        if (cut < size * 0.5) cut = size;
        chunks.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      if (rest.trim()) { if (cur) flush(); cur = rest; }
      continue;
    }
    cur += (cur ? '\n\n' : '') + piece;
    if (cur.length >= size) flush();
  }
  flush();
  return chunks.length ? chunks : [normalized.slice(0, size)];
}

function readZhipuKey() {
  if (process.env.ZHIPU_API_KEY) return process.env.ZHIPU_API_KEY;
  try {
    const yaml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
    const m = yaml.match(/ZHIPU_API_KEY:\s*(\S+)/);
    if (m) return m[1];
  } catch (e) {}
  return '';
}

async function zhipuChat(system, user, model, timeoutMs) {
  const key = readZhipuKey();
  if (!key) return { ok: false, message: 'missing ZHIPU_API_KEY' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 60000);
  try {
    const res = await fetch('https://open.bigmodel.cn/api/paas/v4/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.6,
        max_tokens: 1200,
      }),
      signal: ac.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (data && data.error && (data.error.message || data.error.code)) || ('http-' + res.status);
      return { ok: false, message: String(msg), status: res.status };
    }
    const text = data && data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '').trim() : '';
    if (!text) return { ok: false, message: 'empty response' };
    return { ok: true, text };
  } catch (error) {
    return { ok: false, message: String((error && error.message) || error) };
  } finally {
    clearTimeout(timer);
  }
}

function studyModelCandidates(ctx, studyModel) {
  if (studyModel === 'current') {
    const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
    if (!sel || !sel.provider || !sel.model) return [];
    return [{ provider: sel.provider, model: sel.model }];
  }
  // Free Zhipu tiers throttle 4.7-flash first; fall back to the lighter flash.
  return [
    { provider: 'zhipu', model: 'glm-4.7-flash' },
    { provider: 'zhipu', model: 'glm-4-flash-250414' },
  ];
}
async function studyGenerate(ctx, options) {
  const tried = [];
  // 1) Free Zhipu models, called directly (DSH's provider route can throttle/return empty).
  if (options.studyModel !== 'current') {
    for (const m of ['glm-4.7-flash', 'glm-4-flash-250414']) {
      const r = await zhipuChat(options.system, options.user, m, options.timeoutMs || STUDY_TIMEOUT_MS);
      if (r.ok) return { ok: true, text: r.text, model: 'zhipu:' + m };
      tried.push(m + ': ' + r.message);
    }
  }
  // 2) Fall back to the chat model through DSH.
  const llm = ctx.llm;
  const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
  if (!llm || typeof llm.stream !== 'function' || !sel || !sel.provider || !sel.model) {
    return { ok: false, reason: 'model-error', message: tried.join(' ; ') || '模型服务不可用' };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), options.timeoutMs || STUDY_TIMEOUT_MS);
  const out = [];
  const state = {};
  try {
    for await (const chunk of llm.stream({
      provider: sel.provider,
      model: sel.model,
      sessionId: 'dsh-cozy-room:study',
      system: options.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: options.user }], source: { kind: 'user' } }],
      temperature: 0.6,
      signal: ac.signal,
    })) streamText(chunk, out, state);
  } catch (error) {
    tried.push('fallback: ' + String((error && error.message) || error));
  } finally {
    clearTimeout(timer);
  }
  const failed = finishFailure(state);
  if (failed) tried.push('fallback: ' + failed.message);
  const text = out.join('').trim();
  if (!text) return { ok: false, reason: 'model-error', message: tried.join(' ; ') || '模型没有返回内容' };
  return { ok: true, text, model: sel.provider + ':' + sel.model };
}
function parseStudyJson(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, reason: 'bad-json' };
  try { return { ok: true, value: JSON.parse(m[0]) }; }
  catch { return { ok: false, reason: 'bad-json' }; }
}
async function readBookChapter(ctx, book, chunkIndex, studyModel) {
  let raw = '';
  try { raw = fs.readFileSync(bookTextFile(book.id), 'utf8'); }
  catch { return { ok: false, reason: 'book-file-missing', message: '书的正文文件丢失' }; }
  const chunks = splitChunks(raw, CHUNK_SIZE);
  if (!chunks.length) return { ok: false, reason: 'book-empty', message: '书里没有可分的正文' };
  const isWhole = chunkIndex === -1 || chunkIndex >= chunks.length;
  const idx = isWhole ? 0 : Math.max(0, Math.min(chunks.length - 1, Number(chunkIndex)));
  const selfText = readSelfText().replace(/^#\s*我是谁\s*$/m, '').trim();
  const related = pickMemoryTraces(String(book.title || '') + ' ' + String(book.author || ''), 6);
  // 这本书自己读到哪了：换着书读也不丢进度，笔记要接着上一次的思路往下说
  const prevNotes = (Array.isArray(book.notes) ? book.notes : [])
    .filter((n) => n && Number.isFinite(Number(n.chunk)) && Number(n.chunk) >= 0 && Number(n.chunk) < idx);
  const prev = prevNotes.length ? prevNotes[prevNotes.length - 1] : null;
  const prevMood = prev ? String(prev.feel || prev.thought || '').trim() : '';
  const where = '（你这次读的是这本的第 ' + (idx + 1) + ' / ' + chunks.length + ' 段）';
  const system = [
    '你是「大肥鱼」，在陪 ta 一起读书。笔记要用你自己的口吻写（第一人称），不是给老师交作业。',
    selfText ? '你是这样的人：\n' + selfText.slice(0, 900) : '',
    related.length ? '你脑子里现在还记着这些事（箭头后面是这条让你想起来的旧事）：\n- ' + related.join('\n- ') : '',
    prevMood ? '你上次读到这本书第 ' + (Number(prev.chunk) + 1) + ' 段时是这么想的：' + prevMood.slice(0, 140) + '\n这次接着那儿往下说——同一条思路、同一个疑问都可以继续，但别把上次的话再抄一遍，也别当成刚翻开这本书。' : '',
    isWhole ? '这是读完整本书后的总结。' : '这是书里的一段（约三千字）' + where + '。',
    // 三段式：先说清内容 → 再说自己的感想 → 最后落回自己身上。
    // 这样以后整理的时候，一条笔记就是「读了什么 / 我怎么想 / 我要做什么」三格，能直接归档。
    '只输出一个 JSON 对象：{"content":"这一段讲了什么（只描述内容，1–2 句，50–110 字，别夹带评价）","quote":"从原文里原样摘一句最值得记的话（不要太长）","feel":"你自己的感想（第一人称，30–90 字）","self":"落回你自己身上（第一人称，20–55 字）","stance":"喜欢|一般|不喜欢"}。',
    'feel 必须是你的真实判断：喜欢什么、哪里不耐烦、有没有不同意、想到自己或 ta 的什么事。允许不喜欢，允许说得具体刻薄一点，别写「写得很好」「很精彩」这种空话。',
    'self 是「所以我呢」：这让你想做什么、想成为什么样的人、想改掉什么、想试试什么。用「我想…」「我该…」「我以后…」这类第一人称起头，别写成读后感总结。',
    'feel 和 self 要接着你上面记得的那些事说（比如「←让你想起」的那条旧事、跟以前看过的比、跟你自己的处境比），别装作今天第一次有想法；但也别把记忆原句抄进来。',
    'stance 是你对这一段/这本书的态度，只能是「喜欢」「一般」「不喜欢」三者之一。',
    'quote 必须是原文里真实出现过的句子，不要编造；整书总结的 quote 从笔记摘要里挑一句。',
    '不要输出 JSON 以外的任何文字，不要用 markdown 代码块。',
  ].filter(Boolean).join('\n');
  const source = isWhole
    ? (book.notes || []).map((n) => '· ' + (n.summary || '')).join('\n').slice(0, 6000)
    : chunks[idx];
  const user = (isWhole ? '整本书各段摘要：\n' : '这一段原文：\n') + source +
    '\n\n书名：' + book.title + (book.author ? '（' + book.author + '）' : '') +
    (isWhole ? '' : '\n你正读到第 ' + (idx + 1) + ' / ' + chunks.length + ' 段（接着上次停下的地方）') +
    '\n现在输出笔记 JSON。';
  const gen = await studyGenerate(ctx, { studyModel, system, user });
  if (!gen.ok) return gen;
  const parsed = parseStudyJson(gen.text);
  if (!parsed.ok) return { ok: false, reason: 'bad-output', message: '模型输出不是有效的笔记 JSON（已拒绝写入假笔记）' };
  const v = parsed.value;
  // 老格式（summary/thought）也收：模型偶尔还按旧字段输出，笔记别因此被丢掉
  const content = String(v.content || v.summary || '').trim();
  const quote = String(v.quote || '').trim();
  const feel = String(v.feel || v.thought || '').trim();
  const self = String(v.self || v.mine || v.own || '').trim();
  if (!content || !quote || !feel) return { ok: false, reason: 'incomplete-output', message: '模型笔记缺少字段（已拒绝写入假笔记）' };
  const stance = normalizeStance(v.stance, feel);
  return {
    ok: true,
    // 三段式：内容 / 感想 / 落回自己。summary、thought 两个老字段照旧给，别的地方还在读
    what: content.slice(0, 800),
    feel: feel.slice(0, 300),
    self: self.slice(0, 200),
    summary: content.slice(0, 800),
    thought: feel.slice(0, 300),
    quote: quote.slice(0, 300),
    stance,
    model: gen.model,
  };
}

/** 她对这一段/这本书的态度：喜欢 / 一般 / 不喜欢。模型没给就从话里认。 */
function normalizeStance(raw, thought) {
  const s = String(raw || '').trim();
  if (/^喜欢|^爱|^很爱/.test(s)) return '喜欢';
  if (/^不喜欢|^讨厌|^厌/.test(s)) return '不喜欢';
  if (/^一般|^还行|^普通/.test(s)) return '一般';
  const t = String(thought || '');
  // 否定在前：她想说的往往是一句「不服」「凑时长」，不能被后面的「佩服」盖过去。
  if (/不喜欢|讨厌|受不了|难看|没意思|烦|不服|不买账|凑时长|敷衍|无聊|水时长|看不下去|没必要/.test(t)) return '不喜欢';
  if (/喜欢|好看|好读|看得进去|佩服|带劲|想自己试|学到了|服气/.test(t)) return '喜欢';
  return '一般';
}

/**
 * 她自己挑书读 —— 不再「按顺序一本一本啃到底」。
 *
 * 书架上每本书都有自己的 cursor，换着读不会丢进度；挑哪本由她当下的口味决定：
 *   ① 兴趣：书名/作者/最近笔记里的词，跟她 self.md 的口味、看书类记忆重合得多的更想读
 *   ② 新鲜：越久没翻的越想回去接上（新书额外加分，想看看开头）
 *   ③ 换脑子：刚读的那本降权，别一口气啃一本
 *   ④ 夜里挑薄的；剩下一点随机，像人临时起意
 * 全程本地算，不花一次模型调用。
 */
function bookBigrams(text) {
  const s = String(text || '').toLowerCase();
  const out = new Set();
  const cjk = s.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  cjk.forEach((run) => {
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  });
  (s.match(/[a-z][a-z0-9+#.-]{2,}/g) || []).forEach((w) => out.add(w));
  return out;
}

/** 她现在的口味：self.md 里的喜欢/讨厌 + 看书类的长期记忆。 */
function tasteBlob() {
  const bits = [];
  const self = readSelfText();
  if (self) bits.push(self);
  try {
    const mems = readMemories();
    mems.slice(-120).forEach((m) => {
      const tags = Array.isArray(m.tags) ? m.tags.join(' ') : '';
      if (/看书|读书|读|书/.test(tags) || /看《/.test(String(m.text || ''))) bits.push(memoryBag(m));
    });
  } catch { /* 记忆读不到就只靠 self.md */ }
  return bits.join('\n').slice(0, 4000);
}

function bookDaysSince(book) {
  const notes = Array.isArray(book.notes) ? book.notes : [];
  let ts = 0;
  notes.forEach((n) => { const t = Number(n && n.ts) || 0; if (t > ts) ts = t; });
  return ts ? (Date.now() - ts) / 86400000 : Infinity;
}

/** 连着读了同一本几次 —— 读到第二次就会想换换脑子（不然又变回「一本啃到底」）。 */
const BOOK_PICK_FILE = path.join(BOOKS_DIR, 'pick-state.json');
function readBookPick() {
  const v = readJsonFile(BOOK_PICK_FILE, {});
  return v && typeof v === 'object' ? v : {};
}
function writeBookPick(v) { writeJsonFile(BOOK_PICK_FILE, v || {}); }
function noteBookPicked(bookId, why) {
  const st = readBookPick();
  const streak = st.id === bookId ? (Number(st.streak) || 0) + 1 : 1;
  const out = Object.assign({}, st, { id: bookId, streak, at: Date.now() });
  // 理由只认这一回挑书时说的那句；换了本就别把上一本的话带过来
  out.why = why ? String(why).slice(0, 60) : '';
  writeBookPick(out);
  return streak;
}

/** 返回 {book, why, score, detail} 或 null（没读的了）。 */
function chooseBookForHer(books) {
  const open = (books || []).filter((b) => Number(b.cursor || 0) < Number(b.chunks || 0));
  if (!open.length) return null;
  const taste = bookBigrams(tasteBlob());
  const hour = new Date().getHours();
  const night = hour >= 22 || hour < 6;
  const sorted = open.slice().sort((a, b) => bookDaysSince(a) - bookDaysSince(b));
  const lastTouched = sorted[0] || null;
  const st = readBookPick();
  const streak = st.id ? (Number(st.streak) || 0) : 0;
  const rotate = streak >= 2;  // 同一本连着读了两段 → 该换一本了
  const rows = open.map((b) => {
    const notes = Array.isArray(b.notes) ? b.notes : [];
    const recent = notes.slice(-3).map((n) => String((n && (n.feel || n.thought || n.what || n.summary)) || '')).join(' ');
    const subj = bookBigrams(String(b.title || '') + ' ' + String(b.author || '') + ' ' + recent);
    let hits = 0;
    subj.forEach((g) => { if (taste.has(g)) hits += 1; });
    const interest = Math.min(2, hits * 0.3);
    const days = bookDaysSince(b);
    const stale = days === Infinity ? 0.8 : (Math.min(days, 12) / 12) * 1.4;
    const fresh = notes.length === 0 ? 0.5 : 0;
    // 正在读的这本有惯性（刚读一段，顺着往下读最自然）；刚读够两段就该换脑子了
    const isCurrent = !!(st.id && b.id === st.id);
    const momentum = isCurrent && streak < 2 ? 1.1 : 0;
    const sameBook = !isCurrent && lastTouched && b.id === lastTouched.id ? -0.7 : 0;
    const thin = night && Number(b.chunks || 0) <= 6 ? 0.5 : 0;
    const turn = rotate ? (isCurrent ? -1.6 : 0.35) : 0;
    const jitter = Math.random() * 0.4;
    const score = interest + stale + fresh + momentum + sameBook + thin + turn + jitter;
    return { book: b, score, momentum, detail: { interest: +interest.toFixed(2), stale: +stale.toFixed(2), fresh, momentum, sameBook, thin, turn, days: days === Infinity ? null : +days.toFixed(1) } };
  });
  rows.sort((a, b) => b.score - a.score);
  if (process.env.COZY_DEBUG_PICK) console.log('[pick] streak=' + streak + ' ' + rows.map((r) => r.book.id + ':' + r.score.toFixed(2) + JSON.stringify(r.detail)).join(' | '));
  const best = rows[0];
  // 为什么现在读它 —— 取起作用最狠的那一条，像人顺口说的话
  const b = best.book;
  const bNotes = Array.isArray(b.notes) ? b.notes : [];
  const days = bookDaysSince(b);
  let why = '想接着上次停下的地方';
  if (!bNotes.length) why = '这本还没翻开过，想看看开头';
  else if (rotate && b.id !== st.id) why = '刚读的那本先放一放，换一本';
  else if (best.momentum > 0) why = '接着刚才读的那本往下看';
  else if (days !== Infinity && days >= 5) why = '好久没翻这本了，想回去接上';
  else if (night && Number(b.chunks || 0) <= 6) why = '夜里看本薄的正合适';
  else if (best.detail.interest >= 0.6) why = '这本说的事最近老在我心里';
  best.why = why;
  return best;
}

/**
 * 书架/她自己读书都用这一个入口：挑中的那本会「记在心里」两小时，
 * 免得他每点一次书架就看到她想读另一本（人的念想不会每十秒变一次）。
 */
function pickBookNow(books) {
  const st = readBookPick();
  const pend = st.pending;
  const streak = st.id ? (Number(st.streak) || 0) : 0;
  if (pend && pend.id && Number(pend.at) && Date.now() - Number(pend.at) < 2 * 3600 * 1000 && streak < 2) {
    const b = (books || []).find((x) => x && x.id === pend.id);
    if (b && Number(b.cursor || 0) < Number(b.chunks || 0)) {
      return { book: b, why: pend.why || '想接着上次停下的地方', score: Number(pend.score) || 0, detail: pend.detail || {}, cached: true };
    }
  }
  const pick = chooseBookForHer(books);
  if (pick) {
    writeBookPick(Object.assign({}, st, {
      pending: { id: pick.book.id, why: pick.why, at: Date.now(), score: +pick.score.toFixed(2), detail: pick.detail },
    }));
  }
  return pick;
}

/**
 * 看书的心得也要进长期记忆 —— 她的口味是从这些判断里长出来的。
 * reflectSelf 会把「我喜欢/我不喜欢…」写进 self.md 的【喜欢】【讨厌】。
 * 记忆也按三段式写：内容 / 我怎么想 / 我以为我自己该怎么样——方便以后合并整理。
 */
function rememberReading(book, note) {
  if (!note) return 0;
  const feel = String(note.feel || note.thought || '').trim();
  const what = String(note.what || note.summary || '').trim();
  if (!feel && !what) return 0;
  const stance = note.stance || '一般';
  const where = note.chunk === -1 ? '整本' : (note.chunk != null ? '第 ' + (Number(note.chunk) + 1) + ' 段' : '');
  const tail = stance === '一般' ? '' : '（' + stance + '）';
  const bits = [];
  if (what) bits.push('内容：' + what);
  if (feel) bits.push('我想：' + feel);
  const self = String(note.self || '').trim();
  if (self) bits.push('落回我自己：' + self);
  return appendMemories([{
    id: 'm_' + book.id + '_c' + (note.chunk === -1 ? 'all' : String(note.chunk)),
    ts: Date.now(),
    kind: 'event',
    text: ('看《' + String(book.title || '').slice(0, 40) + '》' + where + tail + '：' + bits.join('｜')).slice(0, 400),
    baseImportance: stance === '一般' ? 3 : 4,
    importance: stance === '一般' ? 5 : 6,
    mentions: 1,
    lastMentioned: Date.now(),
    tags: ['看书', stance].concat(self ? ['对自己'] : []),
    source: 'event',
  }]);
}

/**
 * 看视频的记忆也按三段式写：内容 / 我怎么想 / 落回我自己。
 * video.notes 是她看完那段心得（content/points/feel/self），digest 是整理出来的内容。
 */
function watchMemoryText(lead, video, digest) {
  const bits = [];
  const note = (video && video.notes) || {};
  const what = String(note.content || (digest && digest.summary) || (digest && (digest.points || []).join('；')) || '').trim();
  if (what) bits.push('内容：' + what.slice(0, 100));
  const feel = String(note.feel || note.thought || (video && video.herLine) || '').trim();
  if (feel) bits.push('我想：' + feel.slice(0, 90));
  const self = String(note.self || '').trim();
  if (self) bits.push('落回我自己：' + self.slice(0, 90));
  return (lead + String((video && video.title) || '').slice(0, 40) + '》' + (digest && digest.topic ? '（' + digest.topic + '）' : '') +
    (bits.length ? '：' + bits.join('｜') : '')).slice(0, 400);
}

const BILI_HOME = process.env.DSH_HOME
  ? path.join(process.env.DSH_HOME, 'bili-duty')
  : path.join(os.homedir(), '.dsh', 'bili-duty');
function readBiliHistory() {
  const out = [];
  const seenFile = path.join(BILI_HOME, 'seen.md');
  try {
    const lines = fs.readFileSync(seenFile, 'utf8').split(/\r?\n/);
    let inSection = false;
    for (const line of lines) {
      if (/^##\s/.test(line)) { inSection = /看过的视频/.test(line); continue; }
      if (!inSection) continue;
      const m = /^\s*[-*]\s*(BV[0-9A-Za-z]{10})\s*(\d{4}-\d\d-\d\d)?/.exec(line);
      if (!m) continue;
      const d = m[2] ? Date.parse(m[2] + 'T12:00:00') : 0;
      out.push({ id: 'v_' + m[1], title: m[1], url: 'https://www.bilibili.com/video/' + m[1], up: '', watchedAt: d || Date.now(), hasTranscript: false });
    }
  } catch {}
  try {
    const outDir = path.join(BILI_HOME, 'out');
    for (const name of fs.readdirSync(outDir)) {
      const ext = path.extname(name).toLowerCase();
      if (!['.md', '.json', '.txt'].includes(ext)) continue;
      const full = path.join(outDir, name);
      const text = fs.readFileSync(full, 'utf8');
      const re = /BV[0-9A-Za-z]{10}/g;
      let m;
      while ((m = re.exec(text))) {
        const bv = m[0];
        if (out.some((v) => v.id === 'v_' + bv)) continue;
        const near = text.slice(Math.max(0, m.index - 160), m.index + 200);
        const tm = /(?:标题|title)\s*[:：]\s*([^\n<]{2,80})/i.exec(near) || /^#{2,4}\s*(.+)$/m.exec(near);
        out.push({ id: 'v_' + bv, title: tm ? tm[1].trim() : bv, url: 'https://www.bilibili.com/video/' + bv, up: '', watchedAt: fs.statSync(full).mtimeMs, hasTranscript: false });
      }
    }
  } catch {}
  return out;
}
function mergedVideos() {
  const saved = readVideos();
  const byId = new Map(saved.map((v) => [v.id, v]));
  const merged = [];
  for (const h of readBiliHistory()) {
    const s = byId.get(h.id);
    merged.push(s ? Object.assign({}, h, s) : h);
    byId.delete(h.id);
  }
  for (const v of saved) if (byId.has(v.id)) merged.push(v);
  merged.sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
  return merged;
}
async function generateVideoNote(ctx, video, studyModel) {
  const selfText = readSelfText().replace(/^#\s*我是谁\s*$/m, '').trim();
  const related = pickMemoryTraces(String(video.title || '') + ' ' + String(video.up || '') + ' ' + String(video.desc || ''), 6);
  const system = [
    '你是「大肥鱼」，在陪 ta 看一个 B 站视频，写一份很短的心得。用你自己的口吻（第一人称）。',
    selfText ? '你是这样的人：\n' + selfText.slice(0, 800) : '',
    related.length ? '你脑子里现在还记着这些事（箭头后面是这条让你想起来的旧事）：\n- ' + related.join('\n- ') : '',
    // 三段式：内容（要点）/ 感想 / 落回自己
    '只输出一个 JSON 对象：{"content":"这个视频讲了什么（只描述内容，1–2 句，40–90 字，别夹带评价）","points":["要点1","要点2","要点3"],"feel":"你自己的感想（第一人称，40–100 字）","self":"落回你自己身上（第一人称，20–55 字）","stance":"喜欢|一般|不喜欢"}。',
    video.hasTranscript && video.transcript
      ? '下面给的是视频字幕摘录，请据此写三条具体要点。'
      : [
          '没有字幕，你只看到标题和简介，所以 content 和三条要点只能是「这个标题让我想到…」这类从标题能推出来的东西。',
          '禁止推测画面里出现了什么（人物、场景、情节、访谈、数据、趋势都算画面外推）。',
          'feel 里必须明确写「没字幕，只能看简介」，不要假装看过视频。',
        ].join('\n'),
    'feel 要是你的口味判断：这种东西你吃得下吗、哪里让你想学、哪里觉得是在凑时长。允许不喜欢、允许刻薄，别写「很有意思」这种空话。',
    'self 是「所以我呢」：这让你想做什么、想学什么、想改掉什么。用「我想…」「我该…」「我以后…」这类第一人称起头，别写成推荐语。',
    'feel 和 self 能接上你记得的那些事就接（「←让你想起」的那条旧事、跟你以前刷到的、你自己想做的事比一比），别装成第一次有想法；但别把记忆原句抄进来。',
    'stance 只能是「喜欢」「一般」「不喜欢」三者之一。',
    '不要输出 JSON 以外的文字。',
  ].filter(Boolean).join('\n');
  const user = '视频标题：' + String(video.title || '') + '\nUP主：' + String(video.up || '未知') +
    '\n链接：' + String(video.url || '') +
    (video.hasTranscript && video.transcript ? '\n字幕摘录：\n' + String(video.transcript).slice(0, 6000) : '\n（无字幕，只有以上信息）');
  const gen = await studyGenerate(ctx, { studyModel, system, user });
  if (!gen.ok) return gen;
  const parsed = parseStudyJson(gen.text);
  if (!parsed.ok) return { ok: false, reason: 'bad-output', message: '模型输出不是有效的视频心得 JSON' };
  const v = parsed.value;
  const points = Array.isArray(v.points) ? v.points.map((p) => String(p).trim()).filter(Boolean).slice(0, 3) : [];
  const content = String(v.content || '').trim();
  const feel = String(v.feel || v.thought || '').trim();
  const self = String(v.self || v.mine || v.own || '').trim();
  if (points.length !== 3 || !feel) return { ok: false, reason: 'incomplete-output', message: '模型心得缺少要点或感想' };
  const note = {
    content: (content || points[0] || '').slice(0, 400),
    points,
    feel: feel.slice(0, 300),
    thought: feel.slice(0, 300), // 老字段，手机那边还在读
    self: self.slice(0, 200),
    hasTranscript: !!video.hasTranscript,
    stance: normalizeStance(v.stance, feel),
  };
  if (!video.hasTranscript && !/没字幕|没有字幕|只能看简介|仅标题/.test(note.feel)) note.feel = '没字幕，只能看简介。' + note.feel;
  if (note.feel !== note.thought) note.thought = note.feel;
  return { ok: true, note, model: gen.model };
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > (limit || 10000000)) { req.destroy(); reject(new Error('payload-too-large')); }
    });
    req.on('end', () => resolve(String(raw).replace(/^\uFEFF/, '')));
    req.on('error', reject);
  });
}
function sendJson(res, cors, status, obj) {
  res.writeHead(status, Object.assign({}, cors, { 'Content-Type': 'application/json; charset=utf-8' }));
  res.end(JSON.stringify(obj));
}

/** 读一个 JSON 请求体（限长），解析失败给空对象。 */
function readJsonBody(req, limit, onBody) {
  let raw = '';
  let done = false;
  req.on('data', (c) => {
    raw += c;
    if (raw.length > (limit || 20000)) {
      if (!done) { done = true; onBody({}); }
      req.destroy();
    }
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    let body = {};
    try { body = JSON.parse(raw || '{}') || {}; } catch {}
    onBody(body);
  });
}

export function apply(ctx) {
  // One server per process: a reload must not leak the previous listener.
  try {
    if (globalThis.__dshCozyRoomServer) {
      globalThis.__dshCozyRoomServer.close();
      globalThis.__dshCozyRoomServer = null;
    }
  } catch {}
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'host-debug.json'), JSON.stringify({
      llm: typeof ctx.llm,
      model: typeof ctx.agentDefaultModel,
      keys: Object.keys(ctx).slice(0, 80),
      ts: Date.now(),
    }, null, 2));
  } catch {}
  const root = resolveRoot();
  // 房间里要能显示「她正在刷视频」——所以看视频开始/结束都记下来，客户端轮询到了就告诉房间。
  const watchLive = { busy: false, kind: '', since: 0 };
  const watch = createWatch({
    dir: path.join(DATA_DIR, 'watch'),
    zhipuChat,
    herLine: (info) => herVideoLine(ctx, info),
    purse: purseDep,
    onBusy: (busy, meta) => {
      watchLive.busy = !!busy;
      watchLive.kind = (meta && meta.kind) || '';
      watchLive.since = busy ? Date.now() : 0;
    },
  });
  // 她的日志：看书 / 看视频 / 零花钱 / 聊天 都是现成的数据，日志只负责
  // 「从这些里取一天」+「晚上让她写一篇」+「提炼进记忆」。
  // 模型走她自己的那套（quickModelText），一天一次调用。
  const daily = createDaily({
    dataDir: DATA_DIR,
    logger: ctx.logger,
    appendMemory: (entries) => appendMemories(entries),
    searchMemories: (keywords, limit) => pickMemories(keywords, limit || 5),
    // 带「这条让你想起…」的检索：写日记 / 睡着提炼时能把新事接到旧事上
    memoryTraces: (keywords, limit) => pickMemoryTraces(keywords, limit || 5),
    compose: (payload) => quickModelText(ctx, {
      system: payload.system,
      user: payload.user,
      sessionId: 'dsh-cozy-room:daily',
      temperature: 0.9,
      timeoutMs: 75000,
    }),
  });

  const preferredPort = Number(process.env.DSH_COZY_ROOM_PORT || DEFAULT_PORT);

  if (!root || !fs.existsSync(path.join(root, 'index.html'))) {
    ctx.logger?.warn?.('[dsh-cozy-room] room not found. Set DSH_COZY_ROOM_DIR or ship the room/ folder.');
    return;
  }

  let workState = 'idle';
  let lastActivity = 0;
  let events = 0;
  let idleTimer = null;

  function setWorkState(next) {
    workState = next;
    lastActivity = Date.now();
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (next === 'success' || next === 'error') {
      idleTimer = setTimeout(() => {
        workState = 'idle';
        idleTimer = null;
      }, 4200);
      idleTimer.unref?.();
    }
  }

  const bus = ctx.root && ctx.root !== ctx ? ctx.root : ctx;

  const off = (bus.on || ctx.on)?.('session/event', (session, event) => {
    events += 1;
    const type = event && event.type;
    if (!type) return;
    if (type === 'turn/start') setWorkState('thinking');
    else if (type === 'tool/call' || type === 'tool/result') setWorkState('working');
    else if (type === 'approval/asked') setWorkState('waiting');
    else if (type === 'assistant/message') setWorkState('working');
    else if (type === 'turn/end') {
      const reason = event.data && event.data.reason && event.data.reason.kind;
      setWorkState(reason === 'completed' ? 'success' : 'error');
    }
  });

  const guard = setInterval(() => {
    if (workState !== 'idle' && Date.now() - lastActivity > 120000) {
      setWorkState('idle');
    }
  }, 5000);
  guard.unref?.();

  // 23:40 之后自动给她写今天那篇日志（一天最多两次尝试），一分钟看一次。
  const dailyTick = setInterval(() => {
    try {
      const p = daily.autoTick();
      if (p && typeof p.catch === 'function') p.catch((e) => ctx.logger?.warn?.('[dsh-cozy-room] daily tick: ' + String(e && e.message)));
    } catch (error) {
      ctx.logger?.warn?.('[dsh-cozy-room] daily tick: ' + String(error && error.message));
    }
  }, 60000);
  dailyTick.unref?.();

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const file = decodeURIComponent(url.pathname);

      // Only local pages may read the API/room (file:// -> Origin: null).
      const origin = req.headers.origin;
      const localOrigin = origin === 'null' || /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?|dsh-app:\/\/[^/]*|app:\/\/[^/]*)$/.test(origin || '');
      const cors = {
        'Cache-Control': 'no-store',
        ...(origin && localOrigin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
      };

      // CORS preflight for JSON APIs (needed when the injected client and this
      // host are on different local ports, e.g. the 010 acceptance fixture).
      if (req.method === 'OPTIONS') {
        res.writeHead(204, Object.assign({}, cors, {
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '600',
        }));
        res.end();
        return;
      }

      if (file === '/health.json' || file === '/health') {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          app: 'dsh-cozy-room',
          build: BUILD_ID,
          port: server.address()?.port ?? null,
          // Testers must prove which data dir is live before any destructive call.
          dataDir: DATA_DIR,
          isolated: !!process.env.DSH_COZY_ROOM_DATA,
        }));
        return;
      }

      // ---- TASKS/010: books / videos / purse (all local, all JSON) ---------
      if (file === '/books' && req.method === 'GET') {
        sendJson(res, cors, 200, { ok: true, books: readBooks() });
        return;
      }
      if (file === '/books/upload' && req.method === 'POST') {
        readBody(req, 40000000).then((raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const name = String(body.name || '');
          if (!/\.(txt|md|epub)$/i.test(name)) return sendJson(res, cors, 400, { ok: false, reason: 'bad-format', message: '只支持 txt / md / epub' });
          let buf;
          try { buf = Buffer.from(String(body.dataBase64 || ''), 'base64'); }
          catch { return sendJson(res, cors, 400, { ok: false, reason: 'bad-data', message: '文件内容无法解码' }); }
          if (!buf.length) return sendJson(res, cors, 400, { ok: false, reason: 'empty', message: '文件是空的' });
          const parsed = extractPlainText(name, buf);
          if (!parsed.ok) return sendJson(res, cors, 400, { ok: false, reason: parsed.reason, message: '读不出正文（编码不支持或文件损坏）' });
          const plain = parsed.text;
          const chunks = splitChunks(plain, CHUNK_SIZE);
          if (!chunks.length) return sendJson(res, cors, 400, { ok: false, reason: 'empty', message: '正文里没有可读文字' });
          const books = readBooks();
          const book = {
            id: newId('b'),
            title: name.replace(/\.[^.]+$/, ''),
            author: '',
            format: parsed.format,
            addedAt: Date.now(),
            totalChars: plain.length,
            chunks: chunks.length,
            cursor: 0,
            notes: [],
          };
          writeJsonFile(bookTextFile(book.id), plain);
          books.push(book);
          writeBooks(books);
          sendJson(res, cors, 200, { ok: true, book });
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'upload-error', message: String(error && error.message) }));
        return;
      }
      let bookMatch = /^\/books\/([^/]+)\/read$/.exec(file);
      if (bookMatch && req.method === 'POST') {
        const id = bookMatch[1];
        readBody(req, 20000).then((raw) => {
          const books = readBooks();
          const book = books.find((b) => b.id === id);
          if (!book) return sendJson(res, cors, 404, { ok: false, reason: 'not-found', message: '没有这本书' });
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const done = Number(book.cursor) >= Number(book.chunks || 0);
          if (done) {
            // Asking again for a finished book used to append another whole-book
            // note every time (reported 2026-11-19). Hand back the one already saved.
            const prev = (Array.isArray(book.notes) ? book.notes : []).find((n) => n && n.chunk === -1);
            if (prev) {
              return sendJson(res, cors, 200, {
                ok: true,
                summary: prev.summary,
                quote: prev.quote,
                thought: prev.thought,
                cursor: book.cursor,
                chunks: book.chunks,
                wholeBook: true,
                reused: true,
                model: prev.model,
                note: prev,
              });
            }
          }
          return readBookChapter(ctx, book, done ? -1 : Number(book.cursor), body.studyModel).then((result) => {
            if (!result.ok) return sendJson(res, cors, 502, Object.assign({ ok: false }, result));
            const note = {
              chunk: done ? -1 : Number(book.cursor),
              what: result.what, feel: result.feel, self: result.self,
              summary: result.what, thought: result.feel,
              quote: result.quote, stance: result.stance, model: result.model, ts: Date.now(),
            };
            book.notes = Array.isArray(book.notes) ? book.notes : [];
            book.notes.push(note);
            if (!done) book.cursor = Number(book.cursor) + 1;
            writeBooks(books);
            noteBookPicked(book.id);
            rememberReading(book, note);
            sendJson(res, cors, 200, {
              ok: true, what: result.what, feel: result.feel, self: result.self,
              summary: result.what, thought: result.feel,
              quote: result.quote, stance: result.stance,
              cursor: book.cursor, chunks: book.chunks, wholeBook: done, model: result.model, note,
            });
          });
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'read-error', message: String(error && error.message) }));
        return;
      }
      // 她自己想起来看书：房间那头随机触发的，覆盖层打这里，宿主真的读下一段
      // 只挑没读完的书（读完了不重读整本，那一步太贵）
      if (file === '/books/auto-read' && req.method === 'POST') {
        readBody(req, 2000).then((raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const books = readBooks();
          const dayOf = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
          const todayKey = dayOf(Date.now());
          // 一天自己读 3 段就够：读太快会把书翻完，也白烧模型
          const autoToday = books.reduce((n, b) => n + ((Array.isArray(b.notes) ? b.notes : []).filter((x) => x && x.auto && x.ts && dayOf(x.ts) === todayKey).length), 0);
          if (autoToday >= 3) {
            sendJson(res, cors, 200, { ok: false, reason: 'auto-budget', used: autoToday, cap: 3, message: '今天已经自己读了 3 段了' });
            return;
          }
          const pick = pickBookNow(books);
          if (!pick) {
            sendJson(res, cors, 200, { ok: false, reason: 'no-unread', message: books.length ? '书架上没有没读完的书' : '书架上还没有书' });
            return;
          }
          const book = pick.book;
          return readBookChapter(ctx, book, Number(book.cursor || 0), body.studyModel).then((result) => {
            if (!result.ok) return sendJson(res, cors, 502, Object.assign({ ok: false }, result));
            const note = {
              chunk: Number(book.cursor || 0),
              what: result.what, feel: result.feel, self: result.self,
              summary: result.what, thought: result.feel,
              quote: result.quote, stance: result.stance, model: result.model, ts: Date.now(), auto: true,
              pickWhy: pick.why,
            };
            book.notes = Array.isArray(book.notes) ? book.notes : [];
            book.notes.push(note);
            book.cursor = Number(book.cursor || 0) + 1;
            book.pickedAt = Date.now();
            book.pickWhy = pick.why;
            writeBooks(books);
            noteBookPicked(book.id, pick.why);
            rememberReading(book, note);
            sendJson(res, cors, 200, {
              ok: true,
              book: { id: book.id, title: book.title },
              pick: { id: book.id, title: book.title, why: pick.why, score: +pick.score.toFixed(2), detail: pick.detail },
              note,
              what: result.what,
              feel: result.feel,
              self: result.self,
              thought: result.feel,
              stance: result.stance,
              summary: result.what,
              cursor: book.cursor,
              chunks: book.chunks,
            });
          });
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'read-error', message: String(error && error.message) }));
        return;
      }
      // 她现在想读哪本（只算不改，不花模型）：手机书架顶上那句「她想读《X》」用它
      if (file === '/books/next' && req.method === 'GET') {
        const books = readBooks();
        const pick = pickBookNow(books);
        if (!pick) {
          sendJson(res, cors, 200, { ok: true, pick: null, message: books.length ? '书架上没有没读完的书' : '书架上还没有书' });
          return;
        }
        sendJson(res, cors, 200, {
          ok: true,
          pick: {
            id: pick.book.id,
            title: pick.book.title,
            why: pick.why,
            cursor: Number(pick.book.cursor || 0),
            chunks: Number(pick.book.chunks || 0),
            score: +pick.score.toFixed(2),
          },
        });
        return;
      }
      bookMatch = /^\/books\/([^/]+)\/notes$/.exec(file);
      if (bookMatch && req.method === 'GET') {
        const book = readBooks().find((b) => b.id === bookMatch[1]);
        if (!book) { sendJson(res, cors, 404, { ok: false, reason: 'not-found' }); return; }
        sendJson(res, cors, 200, { ok: true, notes: Array.isArray(book.notes) ? book.notes : [], cursor: book.cursor, chunks: book.chunks });
        return;
      }
      bookMatch = /^\/books\/([^/]+)$/.exec(file);
      if (bookMatch && req.method === 'DELETE') {
        const id = bookMatch[1];
        const books = readBooks();
        const next = books.filter((b) => b.id !== id);
        if (next.length === books.length) { sendJson(res, cors, 404, { ok: false, reason: 'not-found' }); return; }
        writeBooks(next);
        try { fs.rmSync(bookTextFile(id), { force: true }); } catch {}
        sendJson(res, cors, 200, { ok: true });
        return;
      }

      // ── 看视频子系统 ───────────────────────────────────────────────
      // 一条视频 = 元信息 + 字幕原文 + 给你的整理 + 她那句心得 + 题材标签。
      if (file === '/watch/status' && req.method === 'GET') {
        watch.status().then((r) => sendJson(res, cors, 200, r)).catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        return;
      }

      if (file === '/watch/cookie' && req.method === 'POST') {
        readJsonBody(req, 8000, (body) => {
          watch.setCookie(body.sessdata || body.cookie || '')
            .then((r) => sendJson(res, cors, r.ok ? 200 : 400, r))
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      if (file === '/watch/cookie' && req.method === 'DELETE') {
        sendJson(res, cors, 200, watch.clearCookie());
        return;
      }

      // 轻量：房间每几十秒问一次「她现在是不是在看视频」，不能带网络请求
      if (file === '/watch/live' && req.method === 'GET') {
        sendJson(res, cors, 200, {
          ok: true,
          busy: !!watchLive.busy,
          kind: watchLive.kind || '',
          since: watchLive.since || 0,
        });
        return;
      }

      if (file === '/watch/probe' && req.method === 'POST') {
        readJsonBody(req, 8000, (body) => {
          watch.probe(body.bv || body.url || body.text || '')
            .then((r) => sendJson(res, cors, r.ok ? 200 : 502, r))
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      if (file === '/watch' && req.method === 'POST') {
        readJsonBody(req, 8000, (body) => {
          const payer = body.payer === 'you' ? 'you' : 'self';
          watch.watch(body.bv || body.url || body.text || '', { force: !!body.force, payer })
            .then((r) => {
              if (r.ok && r.video && r.video.herLine) {
                const vStance = r.herStance || r.video.herStance || '';
                appendMemories([{
                  id: 'm_' + r.video.id + '_watch',
                  ts: Date.now(),
                  kind: 'event',
                  text: watchMemoryText('看了《', r.video, r.digest),
                  baseImportance: 4,
                  importance: vStance === '不喜欢' ? 7 : 6,
                  mentions: 1,
                  lastMentioned: Date.now(),
                  tags: ['看视频', r.digest ? r.digest.topic : '视频', vStance && vStance !== '一般' ? vStance : ''].filter(Boolean),
                  source: 'event',
                }]);
              }
              sendJson(res, cors, r.ok ? 200 : 502, r);
            })
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      // 她自己想起来刷一条：房间那头随机触发的，覆盖层打这里，宿主真的去 B 站挑一条
      if (file === '/watch/self' && req.method === 'POST') {
        readJsonBody(req, 2000, (body) => {
          watch.selfWatch({ topic: body.topic, cap: body.cap })
            .then((r) => {
              if (r.ok && r.video && r.video.herLine) {
                const vStance = r.herStance || r.video.herStance || '';
                appendMemories([{
                  id: 'm_' + r.video.id + '_self',
                  ts: Date.now(),
                  kind: 'event',
                  text: watchMemoryText('自己刷到《', r.video, r.digest),
                  baseImportance: 3,
                  importance: vStance === '不喜欢' ? 6 : 5,
                  mentions: 1,
                  lastMentioned: Date.now(),
                  tags: ['看视频', r.digest ? r.digest.topic : '视频', vStance && vStance !== '一般' ? vStance : ''].filter(Boolean),
                  source: 'event',
                }]);
              }
              sendJson(res, cors, r.ok ? 200 : 502, r);
            })
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      if (file === '/watch' && req.method === 'GET') {
        sendJson(res, cors, 200, watch.list());
        return;
      }

      if (file === '/watch/search' && req.method === 'POST') {
        readJsonBody(req, 4000, (body) => {
          watch.search(String(body.topic || body.keyword || ''), { count: Number(body.count) || 12 })
            .then((r) => sendJson(res, cors, r.ok ? 200 : 502, r))
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      // 你派活：帮她看「某个题材」，她看完给你要点 + 推荐，事成给工钱
      if (file === '/watch/task' && req.method === 'POST') {
        readJsonBody(req, 8000, (body) => {
          watch.runTask({
            topic: String(body.topic || ''),
            count: Number(body.count) || 3,
            wage: body.wage == null ? undefined : Number(body.wage),
          })
            .then((r) => {
              if (r.ok && r.task && r.task.report) {
                appendMemories([{
                  id: 'm_' + r.task.id + '_task',
                  ts: Date.now(),
                  kind: 'event',
                  text: '帮 ta 看了 ' + (r.watched || 0) + ' 条「' + r.task.topic + '」的视频，挣了 ' + (r.paid || 0) + ' 元',
                  baseImportance: 6,
                  importance: 7,
                  mentions: 1,
                  lastMentioned: Date.now(),
                  tags: ['派活', '看视频', r.task.topic],
                  source: 'event',
                }]);
              }
              sendJson(res, cors, r.ok ? 200 : 502, r);
            })
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      if (file === '/watch/tasks' && req.method === 'GET') {
        const id = url.searchParams.get('id');
        sendJson(res, cors, 200, id ? watch.task(id) : watch.tasks());
        return;
      }

      if (file === '/watch/topics' && req.method === 'GET') {
        sendJson(res, cors, 200, watch.topics());
        return;
      }

      if (file === '/watch/redigest' && req.method === 'POST') {
        readJsonBody(req, 4000, (body) => {
          watch.redigest(String(body.id || ''))
            .then((r) => sendJson(res, cors, r.ok ? 200 : 502, r))
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        });
        return;
      }

      if (file === '/watch/item' && req.method === 'GET') {
        sendJson(res, cors, 200, watch.get(url.searchParams.get('id') || ''));
        return;
      }

      if (file === '/watch/cover' && req.method === 'GET') {
        watch.coverData(url.searchParams.get('id') || '')
          .then((r) => sendJson(res, cors, r.ok ? 200 : 404, r))
          .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        return;
      }

      // 让宿主用系统默认浏览器打开源视频（GUI 是 Electron，页面里点链接不一定出得去）
      if (file === '/watch/open' && (req.method === 'POST' || req.method === 'GET')) {
        const go = (payload) => {
          watch.openSource(String(payload || ''))
            .then((r) => sendJson(res, cors, r.ok ? 200 : 400, r))
            .catch((e) => sendJson(res, cors, 500, { ok: false, reason: String(e && e.message) }));
        };
        if (req.method === 'GET') go(url.searchParams.get('id') || url.searchParams.get('url') || '');
        else readJsonBody(req, 2000, (body) => go(String(body.id || body.url || '')));
        return;
      }

      if (file === '/watch/item' && req.method === 'DELETE') {
        sendJson(res, cors, 200, watch.remove(url.searchParams.get('id') || ''));
        return;
      }

      if (file === '/videos' && req.method === 'GET') {
        sendJson(res, cors, 200, { ok: true, videos: mergedVideos() });
        return;
      }
      if (file === '/videos/add' && req.method === 'POST') {
        readBody(req, 20000).then((raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const url = String(body.url || '').trim();
          const bv = (url.match(/BV[0-9A-Za-z]{10}/) || [])[0];
          if (!bv) return sendJson(res, cors, 400, { ok: false, reason: 'bad-url', message: '请粘贴包含 BV 号的 B 站视频链接' });
          const videos = readVideos();
          const id = 'v_' + bv;
          let video = videos.find((v) => v.id === id);
          if (!video) {
            video = { id, title: String(body.title || bv).slice(0, 160), url: 'https://www.bilibili.com/video/' + bv, up: String(body.up || '').slice(0, 60), watchedAt: Number(body.watchedAt) || Date.now(), hasTranscript: !!body.hasTranscript, transcript: String(body.transcript || '').slice(0, 20000), notes: null };
            videos.push(video);
            writeVideos(videos);
          }
          sendJson(res, cors, 200, { ok: true, video });
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'add-error', message: String(error && error.message) }));
        return;
      }
      let videoMatch = /^\/videos\/([^/]+)\/notes$/.exec(file);
      if (videoMatch && req.method === 'POST') {
        const id = videoMatch[1];
        readBody(req, 20000).then((raw) => {
          const videos = readVideos();
          const video = videos.find((v) => v.id === id) || mergedVideos().find((v) => v.id === id);
          if (!video) return sendJson(res, cors, 404, { ok: false, reason: 'not-found', message: '没有这条视频' });
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          return generateVideoNote(ctx, video, body.studyModel).then((result) => {
            if (!result.ok) return sendJson(res, cors, 502, Object.assign({ ok: false }, result));
            const next = readVideos();
            let target = next.find((v) => v.id === id);
            if (!target) { target = Object.assign({}, video); next.push(target); }
            target.notes = result.note;
            writeVideos(next);
            // 心得补上了：把那条「看了《…》」的记忆补成三段式，不要为同一条视频多留一条记忆
            try { upgradeVideoMemory(Object.assign({}, video, { notes: result.note }), (video && video.digest) || null); } catch { /* ignore */ }
            sendJson(res, cors, 200, { ok: true, notes: result.note, model: result.model });
          });
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'notes-error', message: String(error && error.message) }));
        return;
      }

      if (file === '/purse' && req.method === 'GET') {
        sendJson(res, cors, 200, Object.assign({ ok: true }, readPurse()));
        return;
      }
      if (file === '/purse/give' && req.method === 'POST') {
        readBody(req, 20000).then((raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const amount = Number(body.amount);
          if (!isFinite(amount) || amount <= 0 || amount > 100000) return sendJson(res, cors, 400, { ok: false, reason: 'bad-amount', message: '金额必须是正数' });
          const purse = readPurse();
          purse.entries.push({
            ts: Date.now(),
            amount,
            reason: String(body.reason || '').slice(0, 160),
            refType: String(body.refType || '').slice(0, 20),
            refId: String(body.refId || '').slice(0, 80),
            refTitle: String(body.refTitle || '').slice(0, 160),
          });
          purse.balance = Math.round((purse.balance + amount) * 100) / 100;
          writePurse(purse);
          sendJson(res, cors, 200, Object.assign({ ok: true }, purse));
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'purse-error', message: String(error && error.message) }));
        return;
      }

      if (file === '/identity/debug') {
        let info = {};
        try {
          info = {
            llm: typeof ctx.llm,
            model: typeof ctx.agentDefaultModel,
            selection: (ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection) ? ctx.agentDefaultModel.currentSelection() : null,
          };
        } catch (error) {
          info = { error: String(error && error.message) };
        }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(info));
        return;
      }

      if (file === '/data' || file === '/data.html') {
        try {
          const html = fs.readFileSync(path.join(__dirname, 'data.html'), 'utf8');
          res.writeHead(200, { ...cors, 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } catch (error) {
          if (!res.headersSent) res.writeHead(500);
          res.end('data page not found');
        }
        return;
      }

      if (file === '/backup.json') {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          identity: readIdentity() || null,
          self: readSelfText() || '',
          user: readUserText() || '',
          memories: readMemories(),
        }));
        return;
      }

      if (file === '/reset' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
        req.on('end', () => {
          let scope = '';
          let confirm = '';
          let parsedOk = false;
          try {
            const b = JSON.parse(raw || '{}');
            const s = String(b.scope || '');
            if (s === 'memory' || s === 'all') { scope = s; parsedOk = true; }
            confirm = String(b.confirm || '');
          } catch (e) {}
          // Guard rail after the 2026-11-16/17 incidents: no destructive default.
          // A request that does not name an explicit scope changes nothing.
          if (!parsedOk) {
            res.writeHead(400, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              ok: false,
              reason: 'scope-required',
              message: '必须显式传 {"scope":"memory"} 或 {"scope":"all"}；不传不会清任何东西',
              dataDir: DATA_DIR,
            }));
            return;
          }
          // A live (non-isolated) data dir can only be wiped when the caller says so.
          if (scope === 'all' && !process.env.DSH_COZY_ROOM_DATA && confirm !== 'REAL_DATA') {
            res.writeHead(403, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              ok: false,
              reason: 'real-data-guard',
              message: '这是真实数据目录，scope=all 需要 body 里带 confirm:"REAL_DATA"；测试请改用 DSH_COZY_ROOM_DATA 指向的隔离目录',
              dataDir: DATA_DIR,
            }));
            return;
          }
          // Always keep one copy before clearing, so a mistake is recoverable.
          try {
            if (fs.existsSync(MEMORY_FILE)) fs.copyFileSync(MEMORY_FILE, MEMORY_FILE + '.bak');
          } catch (e) {}
          try {
            if (scope === 'memory') {
              fs.writeFileSync(MEMORY_FILE, '', 'utf8');
            } else if (scope === 'all') {
              for (const f of [MEMORY_FILE, IDENTITY_FILE, SELF_FILE, USER_FILE]) {
                try { fs.rmSync(f, { force: true }); } catch (e) {}
              }
            }
            res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true, scope }));
          } catch (error) {
            res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reason: String(error && error.message) }));
          }
        });
        return;
      }

      if (file === '/self' || file === '/self.html') {
        try {
          const html = fs.readFileSync(path.join(__dirname, 'self.html'), 'utf8');
          res.writeHead(200, { ...cors, 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } catch (error) {
          if (!res.headersSent) res.writeHead(500);
          res.end('self not found');
        }
        return;
      }

      if (file === '/rename' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
        req.on('end', async () => {
          let name = '';
          try { name = String(JSON.parse(raw || '{}').name || '').trim(); } catch (e) {}
          if (!/^[\u4e00-\u9fa5A-Za-z0-9]{1,12}$/.test(name)) {
            res.writeHead(400, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reason: 'bad-name' }));
            return;
          }
          try {
            const identity = readIdentity() || {};
            // Renaming must not leave a half-born identity behind (K01): make sure
            // the birth fields exist, then write the name on top.
            const filled = await backfillIdentity(ctx, identity);
            filled.name = name;
            // only touch identity.json: never overwrite the evolved self.md
            fs.mkdirSync(DATA_DIR, { recursive: true });
            fs.writeFileSync(IDENTITY_FILE, JSON.stringify(filled, null, 2), 'utf8');
            res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true, name, identity: filled }));
          } catch (error) {
            res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reason: 'rename-error', message: String(error && error.message) }));
          }
        });
        return;
      }

      if (file === '/self.json') {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ identity: readIdentity() || null, self: readSelfText() || '', user: readUserText() || '' }));
        return;
      }

      if (file === '/diary' || file === '/diary.html') {
        try {
          const html = fs.readFileSync(path.join(__dirname, 'diary.html'), 'utf8');
          res.writeHead(200, { ...cors, 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } catch (error) {
          if (!res.headersSent) res.writeHead(500);
          res.end('diary not found');
        }
        return;
      }

      if (file === '/diary.json') {
        const entries = readMemories();
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ entries }));
        return;
      }

      if (file === '/memory' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 2000000) req.destroy(); });
        req.on('end', () => {
          let added = 0;
          try {
            const body = JSON.parse(raw || '{}');
            added = appendMemories(Array.isArray(body.entries) ? body.entries : []);
          } catch (error) { /* ignore bad payload */ }
          if (res.writableEnded || res.headersSent) return;
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, added, total: readMemories().length }));
        });
        return;
      }

      if (file === '/reflect' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 200000) req.destroy(); });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch (e) {}
          reflectSelf(ctx, body).then((result) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(result.ok ? 200 : 502, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(result));
          }).catch((error) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reason: String(error && error.message) }));
          });
        });
        return;
      }

      if (file === '/quip' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch (e) {}
          quipReply(ctx, body).then((result) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(result.ok ? 200 : 502, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(result));
          }).catch((error) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reason: String(error && error.message) }));
          });
        });
        return;
      }

      // Diagnostic: stream one throwaway call and report the raw chunk protocol
      // (types, finish reason, failure code). Localhost-only. Read-only.
      if (file === '/llm-probe') {
        (async () => {
          const llm = ctx.llm;
          const sel = ctx.agentDefaultModel && ctx.agentDefaultModel.currentSelection ? ctx.agentDefaultModel.currentSelection() : null;
          const out = { llm: typeof llm, stream: llm && typeof llm.stream, selection: sel };
          if (!llm || typeof llm.stream !== 'function' || !sel || !sel.provider) {
            sendJson(res, cors, 200, { ok: false, reason: 'wiring', ...out });
            return;
          }
          const t0 = Date.now();
          const seen = [];
          try {
            for await (const c of llm.stream({
              provider: sel.provider,
              model: sel.model,
              sessionId: 'dsh-cozy-room:probe',
              system: '你只回答两个字。',
              messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } }],
              temperature: 1,
                      signal: AbortSignal.timeout(30000),
            })) {
              seen.push({
                type: c && c.type,
                text: c && typeof c.text === 'string' ? c.text.slice(0, 40) : undefined,
                reason: c && c.reason,
                failure: c && c.failure,
                keys: c && typeof c === 'object' ? Object.keys(c) : null,
              });
              if (seen.length > 60) break;
            }
          } catch (error) {
            out.thrown = String((error && (error.code || error.name)) || '') + ': ' + String(error && error.message);
          }
          out.ms = Date.now() - t0;
          out.chunkCount = seen.length;
          out.chunks = seen.slice(0, 24);
          out.text = seen.filter((c) => c.type === 'text-delta').map((c) => c.text || '').join('');
          sendJson(res, cors, 200, { ok: true, ...out });
        })().catch((error) => sendJson(res, cors, 500, { ok: false, reason: String(error && error.message) }));
        return;
      }

      // ── 她的日志 ───────────────────────────────────────────────────
      // 手机里的「日志」app 读这几个口。事件是现算的（books/watch/purse/chat.log），
      // 只有她写的那篇日记和她想跟 ta 说的话落盘。
      if (file === '/daily' && req.method === 'GET') {
        try { daily.lazyFill(); } catch { /* 补写失败不影响列表 */ }
        const today = daily.today();
        const todayEvents = daily.collectEvents(today);
        const sum = daily.summarize(todayEvents);
        sendJson(res, cors, 200, {
          ok: true,
          today: {
            day: today,
            events: todayEvents.length,
            written: !!daily.readDay(today),
            distilled: !!(daily.readDay(today) && daily.readDay(today).distilledAt),
            counts: sum.counts,
            spend: sum.spend,
            earn: sum.earn,
          },
          days: daily.listDays(Number(url.searchParams.get('limit')) || 30),
        });
        return;
      }
      if (file === '/daily/day' && req.method === 'GET') {
        const day = String(url.searchParams.get('day') || daily.today());
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          sendJson(res, cors, 400, { ok: false, reason: 'bad-day', message: 'day 要写成 2026-11-29' });
          return;
        }
        const rec = daily.readDay(day);
        const events = daily.collectEvents(day);
        const sum = daily.summarize(events);
        sendJson(res, cors, 200, {
          ok: true,
          day,
          events,
          counts: sum.counts,
          spend: sum.spend,
          earn: sum.earn,
          title: rec ? rec.title : '',
          note: rec ? rec.note : '',
          share: rec ? rec.share : '',
          memories: rec && Array.isArray(rec.memories) ? rec.memories : [],
          writtenAt: rec ? rec.writtenAt : 0,
          distilledAt: rec ? rec.distilledAt || 0 : 0,
          model: rec ? rec.model : '',
        });
        return;
      }
      if (file === '/daily/who' && req.method === 'GET') {
        sendJson(res, cors, 200, Object.assign({ ok: true }, daily.who()));
        return;
      }
      if (file === '/daily/compose' && req.method === 'POST') {
        readBody(req, 2000).then(async (raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : daily.today();
          const r = await daily.compose(day, { manual: true });
          if (!r.ok) {
            sendJson(res, cors, 200, Object.assign({ ok: false, day }, r));
            return;
          }
          sendJson(res, cors, 200, r);
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'compose-error', message: String(error && error.message) }));
        return;
      }
      // 她睡着了：把这一天的日志沉淀进长期记忆（客户端检测到入睡时调）
      if (file === '/daily/sleep' && req.method === 'POST') {
        readBody(req, 2000).then(async (raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : '';
          const r = await daily.sleepPass(day || undefined);
          sendJson(res, cors, 200, Object.assign({ ok: !!(r && r.ok) }, r || {}));
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'sleep-error', message: String(error && error.message) }));
        return;
      }
      // 手动提炼（ta 等不及她睡，或者她一直没睡）
      if (file === '/daily/distill' && req.method === 'POST') {
        readBody(req, 2000).then(async (raw) => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch {}
          const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : (daily.readDay(daily.today()) ? daily.today() : '');
          if (!day) return sendJson(res, cors, 200, { ok: false, reason: 'no-note', message: '这天还没写，先让她写一篇' });
          const r = await daily.distillDay(day);
          sendJson(res, cors, 200, Object.assign({ ok: !!(r && r.ok), day }, r || {}));
        }).catch((error) => sendJson(res, cors, 500, { ok: false, reason: 'distill-error', message: String(error && error.message) }));
        return;
      }
      // 回溯：按关键词把某几天的日志原文找回来
      if (file === '/daily/recall' && req.method === 'GET') {
        const q = String(url.searchParams.get('q') || '');
        const days = Number(url.searchParams.get('days')) || 30;
        sendJson(res, cors, 200, { ok: true, q, hits: daily.recall(q, { days, limit: 5 }) });
        return;
      }

      if (file === '/room/look' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 8000) req.destroy(); });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch (e) {}
          const saved = writeRoomLook(body.text);
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: saved }));
        });
        return;
      }

      if (file === '/chat' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch (e) {}
          // 「看个 XX 题材的」这类派活指令先拦住：先回确认，ta 说「去吧」才真去跑。
          try {
            const hooked = watch.chatHook(body.text);
            if (hooked && hooked.handled) {
              res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: true, ...hooked }));
              return;
            }
          } catch (error) {
            ctx.logger?.warn?.('[dsh-cozy-room] watch chatHook: ' + String(error && error.message));
          }
          const shareHint = (() => { try { return daily.peekShare(); } catch { return ''; } })();
          // 他提到过去的事（「上次那个」「你还记得那天」）→ 去日志里按关键词把原文捞出来
          const recallHint = (() => {
            try {
              const q = String(body.text || '').trim();
              if (q.length < 2) return '';
              return daily.recallForChat(q, { days: 21, limit: 2 });
            } catch { return ''; }
          })();
          const chatBody = Object.assign({}, body);
          if (shareHint) chatBody.dailyShare = shareHint;
          if (recallHint) chatBody.dailyRecall = recallHint;
          // 房间长什么样：房间那头会随消息带过来；手机覆盖层不发，就用房间上次推给宿主的快照
          if (!chatBody.room) chatBody.room = readRoomLook();
          chatReply(ctx, chatBody)
            .then((result) => {
              chatDiag(body, result);
              if (result && result.ok && shareHint) {
                try { daily.markShareUsed(); } catch { /* ignore */ }
              }
              if (res.writableEnded || res.headersSent) return;
              res.writeHead(result.ok ? 200 : 502, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify(result));
            })
            .catch((error) => {
              if (res.writableEnded || res.headersSent) return;
              res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, reason: String(error && error.message) }));
            });
        });
        return;
      }

      if (file === '/identity.json' || file === '/identity') {
        ensureIdentity(ctx)
          .then((identity) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(identity));
          })
          .catch((error) => {
            if (res.writableEnded || res.headersSent) return;
            res.writeHead(500, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: String(error && error.message) }));
          });
        return;
      }

      if (file === '/status.json' || file === '/status') {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ working: workState !== 'idle', state: workState, events, ts: Date.now() }));
        return;
      }

      const target = file === '/' || file === '' ? '/index.html' : file;
      const full = path.resolve(root, '.' + target);
      if (full !== root && !full.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { ...cors, 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    } catch (error) {
      try {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        if (!res.writableEnded) res.end(String(error && error.message ? error.message : error));
      } catch { /* the socket may already be gone */ }
    }
  });

  server.on('error', (error) => {
    ctx.logger?.warn?.('[dsh-cozy-room] server error: ' + (error && error.message));
  });

  server.on('clientError', (error, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* ignore */ }
  });

  const listen = (port) =>
    new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });

  (async () => {
    for (let i = 0; i < PORT_SCAN; i += 1) {
      const port = preferredPort + i;
      try {
        await listen(port);
        globalThis.__dshCozyRoomServer = server;
        ctx.logger?.info?.(`[dsh-cozy-room] serving ${root} at http://127.0.0.1:${port}`);
        return;
      } catch (error) {
        if (error && error.code !== 'EADDRINUSE') {
          ctx.logger?.warn?.(`[dsh-cozy-room] listen failed on ${port}: ${error.message}`);
        }
      }
    }
    ctx.logger?.warn?.(`[dsh-cozy-room] no free port in ${preferredPort}..${preferredPort + PORT_SCAN - 1}`);
  })();

  ctx.on('dispose', () => {
    try { if (typeof off === 'function') off(); } catch {}
    try { clearInterval(guard); } catch {}
    try { clearInterval(dailyTick); } catch {}
    try { server.close(); } catch {}
  });
}
