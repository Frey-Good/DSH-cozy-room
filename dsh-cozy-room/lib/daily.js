// 她的日志（daily log）
//
// 三件事：
//   1. 从已有数据里「取」出她一天做了什么 —— 看书 / 看视频 / 零花钱 / 跟你聊天。
//      不另存一份流水，避免和 books、watch/videos.json、purse.json 对不上。
//   2. 晚上让她用第一人称写一篇日记（一次模型调用：题目 + 正文 + 想跟他说的话 + 记忆）。
//   3. 从这篇日记里提炼 1–3 条记忆写进 memory.jsonl —— 日志于是成为她大脑的入口。
//
// 落盘：
//   <dataDir>/daily/<day>.json   结构化（手机读这个）
//   <dataDir>/daily/<day>.md     人能直接打开看的那一篇
//
// 没有任何定时器藏在这里；index.js 每分钟调一次 autoTick()。
import fs from 'node:fs';
import path from 'node:path';

const MAX_EVENTS_IN_PROMPT = 40;
const NOTE_DIR_NAME = 'daily';

function pad(n) { return (n < 10 ? '0' : '') + n; }
function dayKeyOf(ts) {
  const d = new Date(Number(ts) || Date.now());
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
function hhmm(ts) {
  const d = new Date(Number(ts) || 0);
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function dayLabel(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return String(day || '');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${Number(m[2])}月${Number(m[3])}日 ${WEEK[d.getDay()]}`;
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * @param {{dataDir:string, compose:(p:{system:string,user:string})=>Promise<{ok:boolean,text?:string,reason?:string,message?:string}>, appendMemory:(entries:any[])=>number, logger?:any}} deps
 */
export function createDaily(deps) {
  const dataDir = deps.dataDir;
  const noteDir = path.join(dataDir, NOTE_DIR_NAME);
  const composeModel = deps.compose;
  const appendMemory = typeof deps.appendMemory === 'function' ? deps.appendMemory : () => 0;
  const logger = deps.logger || null;
  const autoTried = Object.create(null);
  const lazyTried = Object.create(null);
  let inflight = null;

  function ensureDir() {
    try { fs.mkdirSync(noteDir, { recursive: true }); } catch { /* ignore */ }
  }

  // ---------------------------------------------------------------- 取素材
  function readBooks() {
    const raw = readJson(path.join(dataDir, 'books', 'index.json'), []);
    return Array.isArray(raw) ? raw : (raw && Array.isArray(raw.books) ? raw.books : []);
  }
  function readVideos() {
    const raw = readJson(path.join(dataDir, 'watch', 'videos.json'), []);
    return Array.isArray(raw) ? raw : (raw && Array.isArray(raw.videos) ? raw.videos : []);
  }
  function readPurse() {
    const raw = readJson(path.join(dataDir, 'purse.json'), null);
    if (!raw) return { balance: 0, entries: [] };
    return { balance: Number(raw.balance) || 0, entries: Array.isArray(raw.entries) ? raw.entries : [] };
  }
  function readChatLines() {
    const text = readText(path.join(dataDir, 'chat.log'));
    if (!text) return [];
    return text.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  }

  /** 一天里她做过的事，按时间排好。 */
  function collectEvents(day) {
    const out = [];
    const inDay = (ts) => ts && dayKeyOf(ts) === day;

    for (const book of readBooks()) {
      const notes = Array.isArray(book.notes) ? book.notes : [];
      for (const n of notes) {
        if (!n || !inDay(n.ts)) continue;
        out.push({
          t: n.ts,
          kind: 'read',
          icon: '📖',
          title: String(book.title || '一本书').trim(),
          detail: clip(n.thought || n.quote || n.summary || '', 200),
          ref: String(book.id || ''),
          auto: !!n.auto,
          chunk: n.chunk,
          chunks: book.chunks,
        });
      }
    }

    for (const v of readVideos()) {
      if (!inDay(v.watchedAt)) continue;
      out.push({
        t: v.watchedAt,
        kind: 'watch',
        icon: '🎬',
        title: String(v.title || ''),
        detail: clip(v.herLine || v.desc || '', 200),
        ref: String(v.id || v.bv || ''),
        payer: v.payer === 'you' ? 'you' : 'self',
        up: String(v.up || ''),
      });
    }

    for (const e of readPurse().entries) {
      if (!inDay(e.ts)) continue;
      const amount = Number(e.amount) || 0;
      const reason = String(e.reason || '');
      out.push({
        t: e.ts,
        kind: 'money',
        icon: amount < 0 ? '💸' : '💰',
        title: String(reason || e.refTitle || '零花钱').trim(),
        detail: amount < 0 ? '-' + Math.abs(amount) + ' 块' : '+' + Math.abs(amount) + ' 块',
        amount,
        ref: String(e.refId || ''),
        // 看视频/看书自己掏的那一两块，时间轴上跟上面那条重了，只留在零花钱合计里
        muted: /看视频|看书/.test(reason),
      });
    }

    const chats = readChatLines().filter((line) => {
      if (!line || !line.at) return false;
      const ts = Date.parse(line.at);
      return Number.isFinite(ts) && inDay(ts);
    });
    if (chats.length) {
      const okLines = chats.filter((c) => c.ok);
      const last = chats[chats.length - 1];
      out.push({
        t: Date.parse(last.at),
        kind: 'chat',
        icon: '💬',
        title: '跟我聊了 ' + chats.length + ' 句',
        detail: '',
        ref: '',
        count: chats.length,
        replied: okLines.length,
      });
    }

    out.sort((a, b) => a.t - b.t);
    return mergeMoneyEvents(out);
  }

  /**
   * 同一个数额、同一句话的零花钱在半小时内连着好几笔（ta 连着点打赏）
   * 合成一条：+35 块 ×7。不合并 timeline 会被这种记录刷满。
   */
  function mergeMoneyEvents(list) {
    const out = [];
    for (const e of list) {
      if (e.kind !== 'money' || e.muted) { out.push(e); continue; }
      const prev = out.slice().reverse().find((x) => x.kind === 'money' && !x.muted &&
        x.title === e.title && Math.sign(x.amount) === Math.sign(e.amount) && e.t - x.t <= 30 * 60 * 1000);
      if (!prev) { out.push(Object.assign({}, e, { times: 1 })); continue; }
      prev.amount += e.amount;
      prev.times += 1;
      prev.detail = (prev.amount < 0 ? '-' : '+') + Math.abs(prev.amount) + ' 块';
      prev.t = Math.min(prev.t, e.t);
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  function summarize(events) {
    const counts = { read: 0, watch: 0, watchSelf: 0, watchYou: 0, money: 0, chat: 0 };
    let spend = 0;
    let earn = 0;
    for (const e of events) {
      if (e.kind === 'read') counts.read += 1;
      else if (e.kind === 'watch') {
        counts.watch += 1;
        if (e.payer === 'you') counts.watchYou += 1; else counts.watchSelf += 1;
      } else if (e.kind === 'money') {
        counts.money += 1;
        if (e.amount < 0) spend += Math.abs(e.amount); else earn += e.amount;
      } else if (e.kind === 'chat') counts.chat += e.count || 0;
    }
    return { counts, spend, earn };
  }

  // ---------------------------------------------------------------- 读 / 写
  function readDay(day) {
    return readJson(path.join(noteDir, day + '.json'), null);
  }

  function writeDay(day, payload) {
    ensureDir();
    const json = path.join(noteDir, day + '.json');
    fs.writeFileSync(json, JSON.stringify(payload, null, 2), 'utf8');
    const events = Array.isArray(payload.events) ? payload.events : [];
    const md = [
      `# ${day} · ${payload.title || '这一天'}`,
      '',
      payload.note || '',
      '',
    ];
    if (payload.share) md.push('## 想跟他说', '', payload.share, '');
    md.push('## 这一天', '');
    for (const e of events) {
      if (e.muted) continue;
      if (e.kind === 'money') {
        md.push(`- ${hhmm(e.t)} ${e.icon || ''} 零花钱 ${e.detail}${e.times > 1 ? ' ×' + e.times : ''}${e.title ? '（' + e.title + '）' : ''}`);
        continue;
      }
      const bits = [hhmm(e.t), e.icon || '', e.title || ''].filter(Boolean).join(' ');
      md.push('- ' + bits + (e.detail ? '：' + clip(e.detail, 120) : ''));
    }
    const s = summarize(events);
    md.push('', `零花钱：${s.earn ? '+' + s.earn + ' ' : ''}${s.spend ? '-' + s.spend + ' ' : ''}`.replace(/\s+$/, ''));
    if (Array.isArray(payload.memories) && payload.memories.length) {
      md.push('', '## 进记忆', '');
      for (const m of payload.memories) md.push('- ' + (m.text || ''));
    }
    md.push('');
    fs.writeFileSync(path.join(noteDir, day + '.md'), md.join('\n'), 'utf8');
    return payload;
  }

  function listDays(limit = 30) {
    ensureDir();
    let files = [];
    try { files = fs.readdirSync(noteDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)); } catch { /* ignore */ }
    const rows = [];
    for (const f of files) {
      const day = f.slice(0, 10);
      const rec = readJson(path.join(noteDir, f), null);
      if (!rec) continue;
      rows.push({
        day,
        title: rec.title || '',
        summary: rec.summary || clip(rec.note, 60),
        counts: rec.counts || null,
        spend: rec.spend || 0,
        earn: rec.earn || 0,
        writtenAt: rec.writtenAt || 0,
        memories: Array.isArray(rec.memories) ? rec.memories.length : 0,
        share: rec.share || '',
      });
    }
    rows.sort((a, b) => (a.day < b.day ? 1 : -1));
    return rows.slice(0, Math.max(1, Math.min(200, limit)));
  }

  // ---------------------------------------------------------------- 写日记
  function eventLine(e) {
    if (e.kind === 'read') {
      const part = e.chunk != null && e.chunks ? `第 ${Number(e.chunk) + 1}/${e.chunks} 段` : '';
      return `- ${hhmm(e.t)} 看书《${e.title}》${part}${e.detail ? '：' + e.detail : ''}`;
    }
    if (e.kind === 'watch') {
      return `- ${hhmm(e.t)} 看视频《${e.title}》${e.payer === 'you' ? '（ta 派给我的）' : '（我自己刷到的）'}${e.detail ? '：' + e.detail : ''}`;
    }
    if (e.kind === 'money') return `- ${hhmm(e.t)} 零花钱 ${e.detail}（${e.title}）`;
    if (e.kind === 'chat') return `- ${hhmm(e.t)} 跟 ta 聊了 ${e.count} 句`;
    return `- ${hhmm(e.t)} ${e.title || ''}`;
  }

  function previousNote(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1);
    const prev = readDay(dayKeyOf(d.getTime()));
    return prev && prev.note ? clip(prev.note, 260) : '';
  }

  function fallbackNote(events) {
    const reads = events.filter((e) => e.kind === 'read');
    const watches = events.filter((e) => e.kind === 'watch');
    const lines = [];
    if (reads.length) lines.push('看了《' + reads[0].title + '》' + (reads[0].detail ? '，' + clip(reads[0].detail, 40) : '') + '。');
    if (watches.length) lines.push('刷到《' + clip(watches[0].title, 24) + '》' + (watches[0].detail ? '，' + clip(watches[0].detail, 40) : '') + '。');
    if (!lines.length) lines.push('今天没做什么，就在房间里待着。');
    return lines.join('\n\n');
  }

  function parseComposed(text) {
    let body = String(text || '').trim()
      .replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
    let memories = [];

    // 记忆块写在最前面（放末尾时 flash 级模型经常直接漏掉）。
    // 两种标法都认：新的「记忆：」开头的段，和旧的「--- 记忆 ---」分隔。
    const patterns = [
      /(?:^|\n)[ \t]*[-*#·]*[ \t]*记[ \t]*忆[ \t]*[:：]?[ \t]*\n([\s\S]*?)(?=\n[ \t]*(?:题|标题)[ \t]*[:：]|\n[ \t]*想跟|$)/,
      /(?:^|\n)[ \t]*-{2,}[ \t]*记[ \t]*忆[ \t]*-*[ \t]*\n([\s\S]*?)(?=\n[ \t]*(?:题|标题)[ \t]*[:：]|\n[ \t]*想跟|$)/,
      /(?:^|\n)[ \t]*-{2,}[ \t]*记[ \t]*忆[ \t]*-*[ \t]*\n([\s\S]*)$/,
    ];
    for (const re of patterns) {
      const m = re.exec(body);
      if (!m) continue;
      memories = m[1].split('\n')
        .map((l) => l.replace(/^\s*[-*·\d]+[.、)]?\s*/, '').trim())
        .filter((l) => l.length >= 6 && l.length <= 140 && !/^记\s*忆/.test(l))
        .slice(0, 3);
      body = body.replace(m[0], '\n');
      break;
    }

    let share = '';
    const shareMatch = /(?:^|\n)[ \t]*想跟(?:他|她|ta|Ta|TA)\s*说\s*[:：]\s*(.*)(?:\n|$)/i.exec(body);
    if (shareMatch) {
      share = clip(shareMatch[1].replace(/^[-*·]\s*/, ''), 120);
      body = body.replace(shareMatch[0], '\n');
    }

    let title = '';
    const titleMatch = /(?:^|\n)[ \t]*(?:题|标题)[ \t]*[:：]\s*(.+)(?:\n|$)/.exec(body);
    if (titleMatch) {
      title = clip(titleMatch[1], 24);
      body = body.replace(titleMatch[0], '\n');
    }

    const note = body
      .split('\n').map((l) => l.replace(/^#+\s*/, '').replace(/^[-*·]\s*/, '').trimEnd()).join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!title) title = clip(note.split(/[。！？\n]/)[0] || '这一天', 18);
    return { title, note, share, memories };
  }

  function parseMemoryLines(text) {
    return String(text || '')
      .replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '')
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*·]|\d+[.、)])\s*/, '').trim())
      .filter((l) => l.length >= 8 && l.length <= 140 && !/^记\s*忆/.test(l))
      .slice(0, 3);
  }

  async function composeDay(day, opts = {}) {
    const events = collectEvents(day);
    if (!events.length) return { ok: false, reason: 'empty-day', message: '这天没有记录' };
    if (!composeModel) return { ok: false, reason: 'model-missing' };

    const selfText = readText(path.join(dataDir, 'self.md')).replace(/^#\s*我是谁\s*$/m, '').trim();
    const userText = readText(path.join(dataDir, 'user.md')).replace(/^#\s*我认识的 ta\s*$/m, '').trim();
    const system = [
      '你在写一个人的日记。她的名字是「大肥鱼」。',
      selfText ? '她是这样的人：\n' + clip(selfText, 1200) : '',
      userText ? '她认识的 ta：\n' + clip(userText, 600) : '',
      '写今天的日记：第一人称，只写给自己看，不是汇报给 ta，也不是任务总结。',
      '规则：',
      '- 200–320 字，分 2–3 段，段间空一行。',
      '- 别按事情清单顺下来。挑一件今天真正留得住的，写她当时在做什么、看见什么、心里怎么过的；可以顺口带过另一件。',
      '- 不要写「今天完成了」「收获很多」这种总结腔；不要 emoji、不要 markdown 标题、不要写日期。',
      '- 可以不高兴、可以走神、可以承认没做成什么；不要硬凑积极。',
      '输出格式严格照这个顺序来，不要任何多余的话：',
      '记忆：',
      '- <30–60 字，第一人称，从今天提炼出的一条事实或变化>',
      '- <同上，1–3 条，先把这一段写完>',
      '题：<8–14 个字，像人会写的题目>',
      '<日记正文>',
      '想跟他说：<一句你今晚也许想跟他说的话；没有就留空，只写这四个字加冒号>',
    ].filter(Boolean).join('\n');

    const s = summarize(events);
    const user = [
      previousNote(day) ? '昨天我写过：\n' + previousNote(day) + '\n' : '',
      `今天（${dayLabel(day)}）：`,
      ...events.slice(0, MAX_EVENTS_IN_PROMPT).map(eventLine),
      '',
      `零花钱：${s.earn ? '+' + s.earn + ' ' : ''}${s.spend ? '-' + s.spend : ''}`,
    ].filter(Boolean).join('\n');

    let r = null;
    try {
      r = await composeModel({ system, user });
    } catch (error) {
      r = { ok: false, reason: 'generate-error', message: String(error && error.message) };
    }
    let parsed;
    let model = '';
    if (r && r.ok) {
      parsed = parseComposed(r.text);
      model = 'llm';
      if (!parsed.note) parsed = null;
    }
    if (!parsed) {
      parsed = { title: dayLabel(day).replace(/\s.*$/, '') + ' 的一天', note: fallbackNote(events), share: '', memories: [] };
      model = 'fallback';
      logger?.warn?.('[dsh-cozy-room] daily compose failed: ' + String((r && (r.reason || r.message)) || 'empty') + ' (used fallback)');
    } else if (!parsed.memories.length) {
      // flash 级模型常把「记忆」那段丢掉。日记已经有正文了，单独再问一次，
      // 只让它输出 1–3 条记忆——比整篇重写便宜得多。
      try {
        const mem = await composeModel({
          system: [
            '把下面这篇日记提炼成 1–3 条记忆。',
            '第一人称，每条 30–60 字，写一条具体的事实或变化（她注意到了什么、想做什么、对什么改了看法）。',
            '每行一条，以「- 」开头；不要解释，不要重复日记句子。',
          ].join('\n'),
          user: parsed.note,
        });
        if (mem && mem.ok) {
          parsed.memories = parseMemoryLines(mem.text);
        }
      } catch { /* 提炼失败就不进记忆，日记照样留着 */ }
    }

    const memories = parsed.memories.map((text, i) => ({
      id: 'm_d_' + day + '_' + (i + 1),
      text,
    }));
    const payload = {
      day,
      title: parsed.title,
      note: parsed.note,
      summary: clip(parsed.note, 70),
      share: parsed.share || '',
      shareAt: 0,
      counts: s.counts,
      spend: s.spend,
      earn: s.earn,
      events,
      memories,
      model,
      writtenAt: Date.now(),
      distilledAt: 0,
      manual: !!opts.manual,
    };
    writeDay(day, payload);

    // 每天一篇日记顺手进记忆：日志就是她大脑的入口
    if (memories.length) {
      const added = appendMemory(memories.map((m) => ({
        id: m.id,
        ts: Date.now(),
        kind: 'event',
        text: m.text,
        baseImportance: 3,
        importance: 5,
        mentions: 1,
        lastMentioned: Date.now(),
        tags: ['日志', day],
        source: '日志',
      })));
      payload.distilledAt = Date.now();
      payload.memoriesAdded = added;
      writeDay(day, payload);
    }
    return { ok: true, day, title: payload.title, note: payload.note, share: payload.share, memories: payload.memories, model, counts: s.counts };
  }

  /** 同一天不要并发写两遍。 */
  function compose(day, opts) {
    const target = day || dayKeyOf(Date.now());
    if (inflight && inflight.day === target) return inflight.promise;
    const promise = composeDay(target, opts).finally(() => { if (inflight && inflight.promise === promise) inflight = null; });
    inflight = { day: target, promise };
    return promise;
  }

  // ---------------------------------------------------------------- 定时
  /** 23:40 之后自动给她写今天那篇；一分钟调一次。 */
  function autoTick(now = new Date()) {
    const day = dayKeyOf(now.getTime());
    const minutes = now.getHours() * 60 + now.getMinutes();
    if (minutes < 23 * 60 + 40) return null;
    const rec = readDay(day);
    if (rec) {
      // 白天手动写过一篇草稿的话，晚上这一篇要盖掉它——不然今天的日记只到中午。
      const earlyDraft = !!rec.manual && Number(rec.writtenAt || 0) < new Date(day + 'T20:00:00').getTime();
      if (!earlyDraft) return null;
    }
    if (!collectEvents(day).length) return null;
    if ((autoTried[day] || 0) >= 2) return null;
    autoTried[day] = (autoTried[day] || 0) + 1;
    return compose(day, { auto: true }).catch((error) => {
      logger?.warn?.('[dsh-cozy-room] daily autoTick: ' + String(error && error.message));
      return null;
    });
  }

  /**
   * 电脑关着错过 23:40 的补写：打开手机时，若昨天/今天该有却还没有，后台补一篇。
   * 一个进程一天只试一次。
   */
  function lazyFill(now = new Date()) {
    const target = [];
    const today = dayKeyOf(now.getTime());
    if (!readDay(today) && collectEvents(today).length && now.getHours() >= 23) target.push(today);
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterday = dayKeyOf(y.getTime());
    if (!readDay(yesterday) && collectEvents(yesterday).length) target.push(yesterday);
    for (const day of target) {
      if (lazyTried[day]) continue;
      lazyTried[day] = true;
      compose(day, { auto: true }).catch(() => null);
      return day;
    }
    return null;
  }

  // ---------------------------------------------------------------- 给人看的
  function who() {
    const identity = readJson(path.join(dataDir, 'identity.json'), null);
    return {
      self: readText(path.join(dataDir, 'self.md')).trim(),
      user: readText(path.join(dataDir, 'user.md')).trim(),
      identity: identity || null,
      memoryCount: readText(path.join(dataDir, 'memory.jsonl')).split('\n').filter(Boolean).length,
    };
  }

  /** 日记里写了「想跟他说」的那句，聊天时给她一次机会用上。 */
  function peekShare() {
    const rec = readDay(dayKeyOf(Date.now()));
    if (!rec || !rec.share || rec.shareAt) return '';
    return String(rec.share).slice(0, 120);
  }

  /** 这次聊天已经给过机会了，别再反复塞。 */
  function markShareUsed() {
    const day = dayKeyOf(Date.now());
    const rec = readDay(day);
    if (!rec || !rec.share || rec.shareAt) return false;
    rec.shareAt = Date.now();
    try { writeDay(day, rec); } catch { return false; }
    return true;
  }

  function takeShareHint() {
    const text = peekShare();
    if (text) markShareUsed();
    return text;
  }

  return {
    dayKeyOf,
    collectEvents,
    summarize,
    readDay,
    listDays,
    compose,
    autoTick,
    lazyFill,
    who,
    takeShareHint,
    peekShare,
    markShareUsed,
    today: () => dayKeyOf(Date.now()),
    dir: noteDir,
  };
}