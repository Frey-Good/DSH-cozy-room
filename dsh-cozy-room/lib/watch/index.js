// 看视频子系统：一条视频从"她去看了"到"两份产物"的全流程。
//
//   她自己想看 ──→ 花自己的零花钱（WATCH_COST/条）
//   你派任务  ──→ 你出钱（她不掏），办完给工钱（wage）→ 出一份「要点 + 推荐」
//
// 链路：搜索（匿名 WBI）→ 取元信息 → 取字幕（小号）→ 存原文
//       → 智谱免费模型整理（给你）→ 她自己的模型写一句（给她）→ 打题材标签
//
// 边界：本模块只管数据、模型和钱；房间动画/手机 UI 在 video-pet.js 和 client.js。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fetchVideo, parseBv, searchVideos, whoami as biliWhoami } from './bili.js';
import { createDigest } from './digest.js';
import { createStore } from './store.js';

/** 她自己看一条要掏多少钱。 */
export const WATCH_COST = 2;
/** 她一天最多自己看几条（钱够也不无限看）。 */
export const MAX_PER_DAY = 25;
/** 她自己「想起来刷一会儿」一天最多刷几条：跟派活分开算，别把零花钱刷空。 */
export const SELF_AUTO_PER_DAY = 3;
/** 你派任务默认给多少工钱。 */
export const DEFAULT_WAGE = 15;
/** 她自己刷的时候没题材可挑，就从这几个里随机。 */
const SELF_TOPIC_POOL = ['AI 做视频', '房间布置', '收纳', '下厨房', '猫', '摄影'];

function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function createWatch(deps) {
  const { dir, zhipuChat, herLine, purse } = deps;
  const store = createStore(dir);
  const digest = createDigest({ zhipuChat });
  // 测试用的注入点（生产不传就用真网络）
  const fetchOne = deps.fetchVideoImpl || fetchVideo;
  const searchImpl = deps.searchImpl || searchVideos;

  function cookie() {
    const c = store.readCookie();
    return c ? c.sessdata : '';
  }

  function balance() {
    try { return purse && typeof purse.balance === 'function' ? Number(purse.balance()) || 0 : null; } catch { return null; }
  }

  async function status() {
    const c = store.readCookie();
    let who = { isLogin: false };
    if (c) {
      try { who = await biliWhoami(c.sessdata); } catch (e) { who = { ok: false, isLogin: false, reason: String(e && e.message) }; }
    }
    const today = dayKey();
    const todayItems = store.readVideos().filter((v) => v.watchedAt && dayKey(v.watchedAt) === today);
    const selfToday = todayItems.filter((v) => v.payer !== 'you').length;
    return {
      ok: true,
      cookie: c
        ? { configured: true, source: c.source || 'file', uname: who.uname || c.uname || '', mid: who.mid || c.mid || 0, valid: !!who.isLogin, message: who.isLogin ? '' : (who.message || who.reason || '已失效') }
        : { configured: false },
      total: store.readVideos().length,
      today: todayItems.length,
      selfToday,
      selfCap: SELF_AUTO_PER_DAY,
      maxPerDay: MAX_PER_DAY,
      balance: balance(),
      costPerVideo: WATCH_COST,
      tasks: store.readTasks().length,
    };
  }

  async function setCookie(sessdata) {
    const raw = String(sessdata || '').trim();
    if (!raw) return { ok: false, reason: 'empty' };
    const who = await biliWhoami(raw);
    if (!who.isLogin) {
      return { ok: false, reason: 'not-logged-in', message: who.message || who.reason || '这个 cookie 没登录成功（可能过期或复制不全）' };
    }
    store.writeCookie(raw, who);
    return { ok: true, uname: who.uname, mid: who.mid };
  }

  function clearCookie() {
    return { ok: store.clearCookie() };
  }

  async function probe(bvInput) {
    const bv = parseBv(bvInput);
    if (!bv) return { ok: false, reason: 'bad-bv', message: '没有识别到 BV 号' };
    const info = await fetchOne(bv, cookie());
    if (!info.ok) return info;
    return {
      ok: true,
      bv: info.bv,
      title: info.title,
      up: info.owner,
      duration: info.duration,
      tname: info.tname,
      desc: info.desc,
      hasSub: !!info.hasSub,
      lan: info.lan || '',
      subReason: info.subReason || '',
      subChars: (info.text || '').length,
    };
  }

  async function search(topic, opts = {}) {
    const r = await searchVideos(topic, { count: opts.count || 12 });
    if (!r.ok) return r;
    const seen = new Set(store.readVideos().map((v) => v.bv));
    return {
      ok: true,
      total: r.total,
      items: r.items.map((v) => ({ ...v, watched: seen.has(v.bv) })),
    };
  }

  /**
   * 完整看一条。
   * @param {string} bvInput
   * @param {{force?:boolean, payer?:'self'|'you', skipHerLine?:boolean, taskId?:string}} opts
   *   force      不吃"每天几条"的自助额度（你说要看时用）
   *   payer      self=她掏钱（自己看）；you=你出（派任务）
   */
  async function watchInner(bvInput, opts = {}) {
    const bv = parseBv(bvInput);
    if (!bv) return { ok: false, reason: 'bad-bv', message: '没有识别到 BV 号' };

    const payer = opts.payer === 'you' ? 'you' : 'self';

    if (payer === 'self' && !opts.force) {
      const today = dayKey();
      const used = store.readVideos().filter((v) => v.watchedAt && dayKey(v.watchedAt) === today && v.payer !== 'you').length;
      if (used >= MAX_PER_DAY) {
        return { ok: false, reason: 'daily-budget', message: `今天已经自己看了 ${used} 条，看够了` };
      }
    }

    // 先看钱够不够（但**不先扣**：取不到视频就不该花她的钱）
    if (payer === 'self' && purse && typeof purse.balance === 'function') {
      const bal = balance();
      if (bal != null && bal < WATCH_COST) {
        return { ok: false, reason: 'no-money', message: '零花钱不够了，看不成了', balance: bal };
      }
    }

    const info = await fetchOne(bv, cookie());
    if (!info.ok) return info;

    // 真的看上了才扣钱
    let charged = null;
    if (payer === 'self' && purse && typeof purse.spend === 'function') {
      const spend = purse.spend(WATCH_COST, {
        reason: '自己看视频',
        refType: 'video',
        refId: info.bv,
        refTitle: String(info.title || '').slice(0, 60),
      });
      if (spend && spend.ok === false) {
        return { ok: false, reason: 'no-money', message: '零花钱不够了，看不成了', balance: spend.balance };
      }
      charged = WATCH_COST;
    }

    const rec = store.add({
      bv: info.bv,
      title: info.title,
      up: info.owner,
      duration: info.duration,
      tname: info.tname,
      desc: info.desc,
      cover: info.cover,
      pubdate: info.pubdate,
      hasSub: !!info.hasSub,
      lan: info.lan || '',
      subReason: info.subReason || '',
      watchedAt: Date.now(),
      payer,
      taskId: opts.taskId || '',
      charged: charged || 0,
    });
    if (info.text) store.writeTranscript(rec.id, info.text);

    // 整理这一步经常是最不牢的一环（模型/网络），它挂了不能把整条视频丢掉：
    // 钱已经扣了、元信息已经存了，这里只把 digestError 记下来。
    let d;
    try {
      d = await digest.digest({
        title: info.title,
        up: info.owner,
        desc: info.desc,
        text: info.text || '',
        tname: info.tname,
        // 已有的题材大类，让她尽量归类而不是每条起一个新名字
        existingKeys: store.topics().map((t) => t.topic),
      });
    } catch (e) {
      d = { ok: false, reason: 'digest-threw', message: String(e && e.message) };
    }

    const patch = { digestAt: Date.now() };
    if (d && d.ok) {
      patch.digest = d.digest;
      patch.digestModel = d.model;
      patch.topic = d.digest.topic;
      patch.topicKey = d.digest.topicKey || d.digest.topic;
    } else {
      patch.digestError = d.message || d.reason;
    }

    if (herLine && !opts.skipHerLine) {
      try {
        const line = await herLine({
          title: info.title,
          up: info.owner,
          duration: info.duration,
          hasSub: !!info.hasSub,
          digest: d.ok ? d.digest : null,
        });
        if (line && line.ok && line.text) {
          patch.herLine = line.text;
          patch.herLineAt = Date.now();
          if (line.stance) patch.herStance = line.stance;
        }
      } catch (e) {
        patch.herLineError = String(e && e.message);
      }
    }

    const saved = store.patch(rec.id, patch);
    return {
      ok: true,
      video: saved,
      digest: d.ok ? d.digest : null,
      digestError: d.ok ? null : (d.message || d.reason),
      herLine: saved.herLine || '',
      herStance: saved.herStance || '',
      hasSub: !!info.hasSub,
      subReason: info.subReason || '',
      charged: charged || 0,
      balance: balance(),
    };
  }

  /**
   * 她自己想起来刷一条。
   *
   * 房间那头（video-pet.js）随机触发了「她自己去刷会儿手机」，覆盖层收到后打这里，
   * 宿主才真的去 B 站挑一条没看过的、走完整的"看"流程（花她自己的零花钱）。
   * 这样「她自己在看视频」不是空转的动作，而是真的会有片子进视频页。
   *
   * @param {{topic?:string, cap?:number}} opts
   */
  async function selfWatch(opts = {}) {
    if (isBusy()) return { ok: false, reason: 'busy', message: '手上还在看别的' };
    const used = store.readVideos().filter((v) => v.watchedAt && dayKey(v.watchedAt) === dayKey() && v.payer !== 'you').length;
    const cap = Math.max(1, Math.min(MAX_PER_DAY, Number(opts.cap) || SELF_AUTO_PER_DAY));
    if (used >= cap) return { ok: false, reason: 'auto-budget', used, cap, message: '今天自己刷够了' };
    const bal = balance();
    if (bal != null && bal < WATCH_COST) return { ok: false, reason: 'no-money', balance: bal, message: '零花钱不够看一条了' };

    // 挑题材：她看过的题材按条数加权（看过的方向更爱看），一条都没有就从默认池随机
    let topic = String(opts.topic || '').trim();
    if (!topic) {
      const topics = store.topics().filter((t) => t.topic && t.topic !== '未整理');
      if (topics.length) {
        const pool = [];
        topics.forEach((t) => { for (let i = 0; i < Math.min(6, t.count); i += 1) pool.push(t.topic); });
        topic = pool[Math.floor(Math.random() * pool.length)] || topics[0].topic;
      } else {
        topic = SELF_TOPIC_POOL[Math.floor(Math.random() * SELF_TOPIC_POOL.length)];
      }
    }

    let s;
    try {
      s = await searchImpl(topic, { count: 16 });
    } catch (e) {
      return { ok: false, reason: 'search-error', message: String(e && e.message), topic };
    }
    if (!s.ok) return { ...s, topic };

    const seen = new Set(store.readVideos().map((v) => v.bv));
    // 随便刷一条：太短的像广告，太长的看不完
    const cand = s.items.filter((v) => !seen.has(v.bv) && v.duration >= 60 && v.duration <= 1200);
    if (!cand.length) return { ok: false, reason: 'no-candidate', topic, message: '这个题材搜到的都看过了' };
    const pick = cand[Math.floor(Math.random() * Math.min(6, cand.length))];

    // 直接走内层：不走 busy 计数，房间那头已经在演刷视频了，再通知一次会把它打断
    const r = await watchInner(pick.bv, { payer: 'self' });
    if (!r.ok) return { ...r, topic };
    return {
      ok: true,
      topic,
      video: r.video,
      digest: r.digest,
      herLine: r.herLine,
      herStance: r.herStance,
      charged: r.charged,
      balance: r.balance,
      selfToday: used + 1,
      selfCap: cap,
    };
  }

  async function redigest(id) {
    const v = store.get(id);
    if (!v) return { ok: false, reason: 'not-found' };
    const text = store.readTranscript(id);
    const d = await digest.digest({ title: v.title, up: v.up, desc: v.desc, text, tname: v.tname });
    if (!d.ok) return d;
    const saved = store.patch(id, { digest: d.digest, digestModel: d.model, topic: d.digest.topic, topicKey: d.digest.topicKey || d.digest.topic, digestAt: Date.now(), digestError: null });
    return { ok: true, video: saved, digest: d.digest };
  }

  // ── 任务 ────────────────────────────────────────────────────
  /**
   * 你派活：帮我看看「AI做视频」相关的，看 N 条，给我要点 + 推荐，事成给工钱。
   * 看视频的钱你出，不扣她的零花钱；完成后 wage 进她钱包。
   */
  async function runTask(req = {}) {
    const topic = String(req.topic || '').trim();
    if (!topic) return { ok: false, reason: 'no-topic', message: '没说要查什么题材' };
    const count = Math.min(6, Math.max(1, Number(req.count) || 3));
    const wage = Math.max(0, Math.min(200, Number(req.wage) == null ? DEFAULT_WAGE : Number(req.wage)));

    const task = {
      id: req.id || newId('t'),
      topic,
      count,
      wage,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: 0,
      videos: [],
      report: null,
      error: null,
      paid: 0,
    };
    const all = store.readTasks();
    all.unshift(task);
    store.writeTasks(all);

    const finish = (patch) => {
      const cur = store.readTasks();
      const i = cur.findIndex((t) => t.id === task.id);
      if (i >= 0) { cur[i] = { ...cur[i], ...patch }; store.writeTasks(cur); }
      return cur[i] || task;
    };

    try {
      // 1) 搜一批候选：排除看过的、太短的、太长的
      const s = await searchImpl(topic, { count: Math.max(count * 4, 12) });
      if (!s.ok) {
        finish({ status: 'failed', error: s.message || s.reason, finishedAt: Date.now() });
        return { ok: false, reason: s.reason, message: s.message, task: finish({}) };
      }
      const seen = new Set(store.readVideos().map((v) => v.bv));
      const picked = s.items
        .filter((v) => !seen.has(v.bv) && v.duration >= 120 && v.duration <= 5400)
        .slice(0, count);
      if (!picked.length) {
        finish({ status: 'failed', error: '搜到的都被排除（太短/太长/已经看过）', finishedAt: Date.now() });
        return { ok: false, reason: 'no-candidate', task: finish({}) };
      }
      finish({ candidates: picked.map((v) => ({ bv: v.bv, title: v.title, duration: v.duration })) });

      // 2) 一条条看（钱你出）
      const collected = [];
      for (const it of picked) {
        const r = await watch(it.bv, { force: true, payer: 'you', skipHerLine: true, taskId: task.id });
        if (r.ok && r.video) {
          collected.push({
            bv: r.video.bv,
            title: r.video.title,
            up: r.video.up,
            duration: r.video.duration,
            hasSub: r.video.hasSub,
            digest: r.digest,
          });
          finish({ videos: collected.map((c) => c.bv) });
        }
      }
      if (!collected.length) {
        finish({ status: 'failed', error: '一条都没取到内容', finishedAt: Date.now() });
        return { ok: false, reason: 'nothing-collected', task: finish({}) };
      }

      // 3) 汇总报告
      const rep = await digest.report(topic, collected);
      if (!rep.ok) {
        finish({ status: 'failed', error: rep.message || rep.reason, finishedAt: Date.now() });
        return { ok: false, reason: rep.reason, message: rep.message, task: finish({}) };
      }

      // 4) 发工钱（只有真出了报告才给）
      let paid = 0;
      if (wage > 0 && purse && typeof purse.earn === 'function') {
        const r = purse.earn(wage, { reason: '接活：帮 ta 看「' + topic + '」', refType: 'task', refId: task.id, refTitle: topic });
        if (r && r.ok) paid = wage;
      }

      const done = finish({
        status: 'done',
        report: rep.report,
        reportModel: rep.model,
        watched: collected.length,
        paid,
        finishedAt: Date.now(),
      });
      return { ok: true, task: done, report: rep.report, watched: collected.length, paid, balance: balance() };
    } catch (e) {
      finish({ status: 'failed', error: String(e && e.message), finishedAt: Date.now() });
      return { ok: false, reason: 'task-error', message: String(e && e.message) };
    }
  }

  // 「她现在正在看视频」这个事实要能传给房间，房间里好切到刷视频的动作。
  // 用计数而不是布尔，因为自己看和替他办事可能同时进行。
  let busyCount = 0;
  let lastBusy = false;
  function notifyBusy(kind) {
    const now = busyCount > 0;
    if (now === lastBusy) return;
    lastBusy = now;
    if (typeof deps.onBusy === 'function') {
      try { deps.onBusy(now, { kind: kind || '', count: busyCount }); } catch (e) { /* 房间那头出问题不影响看视频 */ }
    }
  }
  async function watch(bvInput, opts = {}) {
    busyCount += 1;
    notifyBusy(opts && opts.taskId ? 'task' : 'watch');
    try {
      return await watchInner(bvInput, opts);
    } finally {
      busyCount -= 1;
      notifyBusy();
    }
  }
  function isBusy() { return busyCount > 0; }

  // ── 封面 ──────────────────────────────────────────────────────
  // 房间/手机那边是深色主题 + 可能有 CSP，直接引 i0.hdslb.com 常常是破图。
  // 所以封面由宿主取一次、存在本地，再以 data URI 交给前端（离线也能显示）。
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const coverMiss = new Set();

  // ── 打开源视频 ────────────────────────────────────────────────
  // GUI 里是 Electron，<a target="_blank"> 不一定能出去；所以让宿主用系统默认浏览器打开。
  // 只放行 B 站域名，别的一律拒。
  const OPEN_HOST_RE = /^(?:[\w-]+\.)?bilibili\.com$/i;

  function openSource(idOrUrl) {
    let url = String(idOrUrl || '').trim();
    if (url && !/^https?:\/\//i.test(url)) {
      const v = store.get(url);
      if (!v) return Promise.resolve({ ok: false, reason: 'not-found', id: url });
      url = String(v.url || ('https://www.bilibili.com/video/' + v.bv));
    }
    let u;
    try { u = new URL(url); } catch (e) { return Promise.resolve({ ok: false, reason: 'bad-url' }); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return Promise.resolve({ ok: false, reason: 'bad-protocol' });
    if (!OPEN_HOST_RE.test(u.hostname)) return Promise.resolve({ ok: false, reason: 'host-not-allowed', host: u.hostname });
    return new Promise((resolve) => {
      try {
        const p = spawn(process.env.COMSPEC || 'cmd.exe', ['/c', 'start', '""', u.href], {
          detached: true, stdio: 'ignore', windowsHide: true,
        });
        p.on('error', (e) => resolve({ ok: false, reason: 'spawn-failed', message: String(e && e.message) }));
        p.on('spawn', () => { p.unref(); resolve({ ok: true, url: u.href }); });
      } catch (e) {
        resolve({ ok: false, reason: 'spawn-failed', message: String(e && e.message) });
      }
    });
  }

  async function coverData(id) {
    const v = store.get(String(id || ''));
    if (!v) return { ok: false, reason: 'not-found' };
    const url = String(v.cover || '');
    if (!url) return { ok: false, reason: 'no-cover' };
    if (coverMiss.has(v.id)) return { ok: false, reason: 'no-cover' };
    const dirC = path.join(dir, 'covers');
    const file = path.join(dirC, String(v.id).replace(/[^A-Za-z0-9_-]/g, '') + '.jpg');
    let buf = null;
    try { buf = fs.readFileSync(file); } catch (e) { /* 第一次：本地还没有 */ }
    if (!buf) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' } });
        if (!r.ok) { coverMiss.add(v.id); return { ok: false, reason: 'fetch-' + r.status }; }
        const ab = Buffer.from(await r.arrayBuffer());
        if (!ab.length) { coverMiss.add(v.id); return { ok: false, reason: 'empty' }; }
        if (ab.length > 900 * 1024) return { ok: false, reason: 'too-big', bytes: ab.length };
        buf = ab;
        try {
          fs.mkdirSync(dirC, { recursive: true });
          fs.writeFileSync(file, buf);
        } catch (e) { /* 存不下就只走内存，下次重取 */ }
      } catch (e) {
        coverMiss.add(v.id);
        return { ok: false, reason: 'fetch-error', message: String(e && e.message) };
      }
    }
    return { ok: true, id: v.id, data: 'data:image/jpeg;base64,' + buf.toString('base64'), bytes: buf.length };
  }

  // ── 聊天里直接派活 ────────────────────────────────────────────
  // 「看个 AI做视频 题材的」「帮我看看房间布置相关的」「去看3条 收纳」
  // 一律先回一句确认（说清几条、多少工钱），ta 说「去吧」才真跑，避免一句闲聊就扣钱。
  const CONFIRM_RE = /^(行|好的?|去吧?|去|可以|嗯+|对|没问题|开始吧?|就这么办|gogogo?|好呀|走走走)[。！!~～.…]*$/;
  let pendingAsk = null; // {topic,count,wage,at}

  function parseAsk(text) {
    const raw = String(text || '').trim();
    if (!raw || raw.length > 60) return null;
    if (!/看|刷/.test(raw)) return null;
    // 必须像"派活"：带 个/点/些/几条 这类量词，或"相关/题材"这种指向
    const isAsk = /看(个|点|些|一下)|看\s*\d+\s*条|刷(一|个|点|些|下)|帮我看看|帮忙看看|看.{0,8}相关|看.{0,8}题材/.test(raw);
    if (!isAsk) return null;
    if (/看(书|小说|漫画|电影)|看书/.test(raw)) return null;
    let s = raw.replace(/^(那|就)?(你)?(帮我|帮忙)?(去|来)?/, '');
    s = s.replace(/^(看看|看个|看点|看些|看|刷刷|刷个|刷一下|刷|找点|找些)/, '');
    const countM = s.match(/(\d+)\s*条/);
    const count = countM ? Math.min(6, Math.max(1, Number(countM[1]))) : 3;
    const wageM = s.match(/(?:工钱|给|掏|花)\s*(\d+)\s*(?:块|元|块钱)?/);
    const wage = wageM ? Math.min(200, Math.max(0, Number(wageM[1]))) : DEFAULT_WAGE;
    let topic = s
      .replace(/(\d+)\s*条/g, '')
      .replace(/(?:工钱|给|掏|花)\s*\d+\s*(?:块|元|块钱)?/g, '')
      .replace(/(这个)?(题材|类型|方向|领域|相关|方面)的?(视频)?/g, '')
      // 只有「X的视频」这种泛指的尾巴才剪掉；「AI做视频」里的视频是题材本身，不能动
      .replace(/(?:的|\s)+(视频|片子|内容)$/g, '')
      .replace(/[，,。！!？?~～、\s]+$/g, '')
      .replace(/^(的|看看|一下)+/, '')
      .trim();
    if (topic.length < 2 || topic.length > 20) return null;
    // "这个/那个/东西" 这类指代不是题材，宁可交回闲聊让她反问
    if (/^(这个|那个|这|那|一下|点|些|视频|片子|东西|啥|什么|几个)$/.test(topic)) return null;
    return { topic, count, wage };
  }

  /**
   * 聊天钩子。返回 {handled:true,...} 表示这句话我已经处理了，不用再走闲聊模型。
   * - 说"看个X的" → 回确认（不扣钱）
   * - 上一句在等确认，这句是"去吧/行" → 真去跑，跑完给报告
   * - 其他 → 交回正常聊天
   */
  function chatHook(text) {
    const t = String(text || '').trim();
    const now = Date.now();
    if (pendingAsk && now - pendingAsk.at > 3 * 60 * 1000) pendingAsk = null;

    if (pendingAsk && CONFIRM_RE.test(t)) {
      const ask = pendingAsk;
      pendingAsk = null;
      if (isBusy()) return { handled: true, text: '我手上还在看，等这一批看完就去。' };
      runTask({ topic: ask.topic, count: ask.count, wage: ask.wage })
        .catch((e) => deps.logger?.warn?.(String(e && e.message)));
      return {
        handled: true,
        started: true,
        ask,
        text: '好，我去看「' + ask.topic + '」，看 ' + ask.count + ' 条，看完给你要点和推荐。',
      };
    }

    const parsed = parseAsk(t);
    if (!parsed) return { handled: false };
    pendingAsk = { ...parsed, at: now };
    const wageBit = parsed.wage > 0 ? '、工钱 ' + parsed.wage : '、不给工钱';
    return {
      handled: true,
      ask: parsed,
      text: '要我去看「' + parsed.topic + '」呀？看 ' + parsed.count + ' 条' + wageBit + '（看片的花销你出）。'
        + '说「去吧」我就去。',
    };
  }

  return {
    store,
    status,
    setCookie,
    clearCookie,
    probe,
    search,
    watch,
    selfWatch,
    isBusy,
    openSource,
    coverData,
    parseAsk,
    chatHook,
    redigest,
    runTask,
    tasks: () => ({ ok: true, tasks: store.readTasks() }),
    task: (id) => {
      const t = store.readTasks().find((x) => x.id === id);
      return t ? { ok: true, task: t } : { ok: false, reason: 'not-found' };
    },
    list: () => ({ ok: true, videos: store.list() }),
    topics: () => ({ ok: true, topics: store.topics() }),
    get: (id) => {
      const v = store.get(id);
      if (!v) return { ok: false, reason: 'not-found' };
      return { ok: true, video: v, transcript: store.readTranscript(id) };
    },
    remove: (id) => ({ ok: store.remove(id) }),
  };
}