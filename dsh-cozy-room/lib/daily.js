// 她的日志（daily log）—— 短期记忆
//
// 分层（和 memory.jsonl 的长期记忆分开）：
//   1. 日志：一天里她做过什么 —— 看书 / 看视频 / 零花钱 / 跟你聊天。
//      事件从已有数据里「取」，不另存一份流水，避免和 books、watch/videos.json、purse.json 对不上。
//   2. 那篇日记：她自己用第一人称写的一篇（短期记忆，只有翻手机才看到）。
//   3. 长期记忆：**她睡着的时候**才把这一天提炼成 1–3 条写进 memory.jsonl；
//      记忆里带 logDay 指回那一天，真要回溯时按关键词找回原文。
//
// 落盘：
//   <dataDir>/daily/<day>.json   结构化（手机读这个）
//   <dataDir>/daily/<day>.md     人能直接打开看的那一篇
//
// 没有任何定时器藏在这里；index.js 每分钟调一次 autoTick()，她睡着时客户端报 /daily/sleep。
import fs from 'node:fs';
import path from 'node:path';

const MAX_EVENTS_IN_PROMPT = 40;
const NOTE_DIR_NAME = 'daily';
// 一天写几遍、炼几遍都不设上限：ta 想让她写就再写一遍（覆盖同一篇），
// 醒来又睡就再炼一次。去重靠记忆正文，不靠次数。
const REDISTILL_MIN_NEW = 3;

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
  const searchMemories = typeof deps.searchMemories === 'function' ? deps.searchMemories : null;
  // 带「这条让你想起…」的检索：写日记 / 睡着提炼时，新事能接上旧事
  const memoryTraces = typeof deps.memoryTraces === 'function' ? deps.memoryTraces : null;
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
        // 三段式：讲了什么（内容）→ 我怎么想 → 落回我自己。
        // 老笔记没有 what/self，就退回 summary/thought，日志照样写得出来。
        const what = String(n.what || n.summary || '').trim();
        const feel = String(n.feel || n.thought || '').trim();
        const self = String(n.self || '').trim();
        out.push({
          t: n.ts,
          kind: 'read',
          icon: '📖',
          title: String(book.title || '一本书').trim(),
          detail: clip(feel || n.thought || n.quote || what, 200),
          what: clip(what, 220),
          feel: clip(feel, 220),
          self: clip(self, 160),
          quote: clip(String(n.quote || ''), 160),
          ref: String(book.id || ''),
          auto: !!n.auto,
          chunk: n.chunk,
          chunks: book.chunks,
        });
      }
    }

    for (const v of readVideos()) {
      if (!inDay(v.watchedAt)) continue;
      const note = (v.notes && typeof v.notes === 'object') ? v.notes : {};
      const what = String(note.content || (v.digest && v.digest.summary) || '').trim();
      const feel = String(note.feel || note.thought || v.herLine || '').trim();
      const self = String(note.self || '').trim();
      out.push({
        t: v.watchedAt,
        kind: 'watch',
        icon: '🎬',
        title: String(v.title || ''),
        detail: clip(feel || v.desc || '', 200),
        what: clip(what, 220),
        feel: clip(feel, 220),
        self: clip(self, 160),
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
      md.push('', '## 进了长期记忆（睡觉时提炼）', '');
      for (const m of payload.memories) md.push('- ' + (m.text || ''));
    } else {
      md.push('', '## 还没进长期记忆', '', '等 ta 睡着的时候，这一天会提炼成一两条长期记忆。');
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
        distilled: !!rec.distilledAt,
        distilledAt: rec.distilledAt || 0,
        share: rec.share || '',
      });
    }
    rows.sort((a, b) => (a.day < b.day ? 1 : -1));
    return rows.slice(0, Math.max(1, Math.min(200, limit)));
  }

  // ---------------------------------------------------------------- 写日记
  // 写日记用的一行：看书 / 看视频都按「内容 → 我的感想 → 落回我自己」三段给，
  // 让她写的时候能顺着这三格往下想，也让 later 整理时有结构可依。
  function eventLine(e) {
    const parts = [];
    if (e.what) parts.push('内容：' + e.what);
    if (e.feel) parts.push('我的感想：' + e.feel);
    if (e.self) parts.push('落回我自己：' + e.self);
    const tail = parts.length ? '：' + parts.join('｜') : (e.detail ? '：' + e.detail : '');
    if (e.kind === 'read') {
      const part = e.chunk != null && e.chunks ? `第 ${Number(e.chunk) + 1}/${e.chunks} 段` : '';
      return `- ${hhmm(e.t)} 看书《${e.title}》${part}${tail}`;
    }
    if (e.kind === 'watch') {
      return `- ${hhmm(e.t)} 看视频《${e.title}》${e.payer === 'you' ? '（ta 派给我的）' : '（我自己刷到的）'}${tail}`;
    }
    if (e.kind === 'money') return `- ${hhmm(e.t)} 零花钱 ${e.detail}（${e.title}）`;
    if (e.kind === 'chat') return `- ${hhmm(e.t)} 跟 ta 聊了 ${e.count} 句`;
    return `- ${hhmm(e.t)} ${e.title || ''}`;
  }

  /** 今天这些事，让她想起哪些旧事（检索层会写成「A　←　让你想起：B」）。 */
  function relatedMemories(events, limit) {
    const hay = events.map((e) => [e.title, e.what, e.detail, e.self].filter(Boolean).join(' ')).join(' ');
    if (typeof memoryTraces === 'function') {
      try { return memoryTraces(hay, limit) || []; } catch { /* 退到旧接口 */ }
    }
    if (typeof searchMemories === 'function') {
      try { return searchMemories(hay, limit) || []; } catch { /* ignore */ }
    }
    return [];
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

  const DISTILL_SYSTEM = [
    '你在帮一个人把「这一天的日志」沉淀成长期记忆。',
    '输出 1–3 条记忆：第一人称，每条 30–60 字。',
    '每条只讲一件留得住的事：她注意到了什么、想做什么、对什么改了看法、跟 ta 之间发生了什么。',
    '看书 / 看视频那几条，先记住「内容」一句，再记住「她怎么想」，最后记住「所以她想要什么 / 她该怎么样」——三段压成一句，别只抄内容。',
    '如果今天的某件事跟旧记忆是一回事（下面会给出「让你想起…」的旧事），就写成「这跟我以前…是一回事 / 不是一回事」，别当成全新的一件孤立的事。',
    '不要总结腔（如「今天很充实」），不要重复原句，不要写日期，不要解释，每行以「- 」开头。',
  ].join('\n');

  async function composeDay(day, opts = {}) {
    const events = collectEvents(day);
    if (!events.length) return { ok: false, reason: 'empty-day', message: '这天没有记录' };
    if (!composeModel) return { ok: false, reason: 'model-missing' };
    // 手动写（ta 在手机里点「让她写」）只写短期记忆；
    // 夜里睡着那一次才顺带把长期记忆一起炼出来。
    const askMemories = !opts.manual;

    const selfText = readText(path.join(dataDir, 'self.md')).replace(/^#\s*我是谁\s*$/m, '').trim();
    const userText = readText(path.join(dataDir, 'user.md')).replace(/^#\s*我认识的 ta\s*$/m, '').trim();
    // 感想必须长在她现在的大脑上：把和今天这些事有关的记忆捞几条进来
    const related = relatedMemories(events, 6);
    const system = [
      '你在写一个人的日记。她的名字是「大肥鱼」。',
      selfText ? '她是这样的人：\n' + clip(selfText, 1200) : '',
      userText ? '她认识的 ta：\n' + clip(userText, 600) : '',
      related.length ? '她脑子里现在还记着这些事（箭头后面是这条让她想起来的旧事）：\n- ' + related.join('\n- ') : '',
      '写今天的日记：第一人称，只写给自己看，不是汇报给 ta，也不是任务总结。',
      '规则：',
      '- 200–320 字，分 2–3 段，段间空一行。',
      '- 别按事情清单顺下来。挑一件今天真正留得住的，写她当时在做什么、看见什么、心里怎么过的；可以顺口带过另一件。',
      '- 接着她自己记得的那些事往下想（跟以前比、跟她想做的事比），别装作今天第一次有想法；但别把记忆原句抄进来。',
      '- 不要写「今天完成了」「收获很多」这种总结腔；不要 emoji、不要 markdown 标题、不要写日期。',
      '- 可以不高兴、可以走神、可以承认没做成什么；不要硬凑积极。',
      '输出格式严格照这个顺序来，不要任何多余的话：',
      askMemories ? '记忆：' : '',
      askMemories ? '- <30–60 字，第一人称，从今天提炼出的一条事实或变化>' : '',
      askMemories ? '- <同上，1–3 条，先把这一段写完>' : '',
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
    } else if (askMemories && !parsed.memories.length) {
      // flash 级模型常把「记忆」那段丢掉。日记已经有正文了，单独再问一次，
      // 只让它输出 1–3 条记忆——比整篇重写便宜得多。
      try {
        const mem = await composeModel({
          system: DISTILL_SYSTEM,
          user: [parsed.note, '', '这天做过的事：', ...events.slice(0, MAX_EVENTS_IN_PROMPT).map(eventLine)].join('\n'),
        });
        if (mem && mem.ok) {
          parsed.memories = parseMemoryLines(mem.text);
        }
      } catch { /* 提炼失败就不进记忆，日记照样留着 */ }
    }

    const memories = askMemories ? parsed.memories.map((text, i) => ({
      id: 'm_d_' + day + '_' + (i + 1),
      text,
    })) : [];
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
      distillPasses: 0,
      manual: !!opts.manual,
    };
    writeDay(day, payload);

    // 睡着那一次写出来的日记，顺手就进长期记忆（一次调用解决两件事）
    if (memories.length) {
      const added = appendLogMemories(day, memories);
      payload.distilledAt = Date.now();
      payload.distillPasses = 1;
      payload.memoriesAdded = added;
      writeDay(day, payload);
    }
    return { ok: true, day, title: payload.title, note: payload.note, share: payload.share, memories: payload.memories, model, counts: s.counts, distilled: !!payload.distilledAt };
  }

  /** 日志提炼出来的记忆，带 logDay 指回那一天（回溯时靠它找原文）。 */
  function appendLogMemories(day, memories) {
    // 一天可以写很多遍、炼很多遍：同样意思的一句就别再存一次了
    const seen = new Set();
    for (const line of readText(path.join(dataDir, 'memory.jsonl')).split('\n')) {
      if (!line) continue;
      try {
        const t = String(JSON.parse(line).text || '').replace(/[\s，。、！？,.;:：；]/g, '');
        if (t) seen.add(t);
      } catch { /* ignore */ }
    }
    const fresh = memories.filter((m) => {
      const key = String(m.text || '').replace(/[\s，。、！？,.;:：；]/g, '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!fresh.length) return 0;
    return appendMemory(fresh.map((m) => ({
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
      logDay: day,
    })));
  }

  /**
   * 睡着的时候，把这一天沉淀成长期记忆。
   * 已经写过日记 → 只提炼；还没写 → 一次调用把日记和记忆一起写出来。
   */
  async function distillDay(day) {
    const rec = readDay(day);
    if (!rec) return { ok: false, reason: 'no-note', day };
    if (rec.distilledAt) return { ok: true, day, skipped: 'already', memories: rec.memories || [] };
    if (!composeModel) return { ok: false, reason: 'model-missing', day };

    const events = collectEvents(day);
    const related = relatedMemories(events, 6);
    const user = [
      `这天是 ${dayLabel(day)}。`,
      rec.note ? '我那天写过：\n' + rec.note : '',
      '',
      '那天做过的事：',
      ...events.slice(0, MAX_EVENTS_IN_PROMPT).map(eventLine),
      related.length ? '\n这些旧事跟今天有关（箭头后面是这条让她想起来的更早的事）：\n- ' + related.join('\n- ') : '',
    ].filter(Boolean).join('\n');

    let r = null;
    try {
      r = await composeModel({ system: DISTILL_SYSTEM, user });
    } catch (error) {
      r = { ok: false, message: String(error && error.message) };
    }
    const lines = r && r.ok ? parseMemoryLines(r.text) : [];
    if (!lines.length) {
      logger?.warn?.('[dsh-cozy-room] daily distill failed: ' + String((r && (r.message || r.reason)) || 'empty'));
      return { ok: false, reason: 'distill-failed', day, message: String((r && (r.message || r.reason)) || 'empty') };
    }
    const memories = lines.map((text, i) => ({
      id: 'm_d_' + day + '_p' + (Number(rec.distillPasses || 0) + 1) + '_' + (i + 1),
      text,
    }));
    const added = appendLogMemories(day, memories);
    rec.memories = memories;
    rec.distilledAt = Date.now();
    rec.distillPasses = Number(rec.distillPasses || 0) + 1;
    rec.memoriesAdded = added;
    writeDay(day, rec);
    return { ok: true, day, memories, added, distilledAt: rec.distilledAt };
  }

  /** 她睡前那一段算「今天」，凌晨/清早补的是「昨天」。 */
  function nightTarget(now = new Date()) {
    if (now.getHours() < 7) {
      return dayKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime());
    }
    return dayKeyOf(now.getTime());
  }

  /** 她睡着了：把这一天存进长期记忆。客户端在检测到入睡时调这个。 */
  async function sleepPass(day, opts = {}) {
    const target = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : nightTarget();
    const rec = readDay(target);
    if (!rec) {
      if (!collectEvents(target).length) return { ok: false, reason: 'empty-day', day: target };
      return compose(target, { sleep: true });
    }
    if (rec.distilledAt) return { ok: true, day: target, skipped: 'already', memories: rec.memories || [] };
    return distillDay(target);
  }

  /** 回溯：按关键词把某几天的日志原文找回来（聊天里想起、手机里搜）。 */
  function recall(query, opts = {}) {
    const q = String(query || '').trim();
    const terms = queryTerms(q);
    if (!terms.length) return [];
    const days = Math.max(1, Math.min(60, Number(opts.days) || 21));
    const limit = Math.max(1, Math.min(5, Number(opts.limit) || 2));
    const hits = [];
    for (const row of listDays(Math.max(days, 1)).slice(0, days)) {
      const rec = readDay(row.day);
      if (!rec) continue;
      const title = String(rec.title || '');
      const note = String(rec.note || '');
      const events = (rec.events || []).filter((e) => !e.muted);
      const evTitle = events.map((e) => String(e.title || '')).join(' ');
      const evDetail = events.map((e) => String(e.detail || '')).join(' ');
      let score = 0;
      for (const t of terms) {
        if (title.indexOf(t) >= 0) score += 3;
        if (note.indexOf(t) >= 0) score += 2;
        if (evTitle.indexOf(t) >= 0) score += 2;
        if (evDetail.indexOf(t) >= 0) score += 2;
      }
      if (score < 2) continue;
      hits.push({
        day: row.day,
        label: dayLabel(row.day),
        title,
        note: clip(note, 200),
        events: events.slice(0, 4).map((e) => ({ t: e.t, icon: e.icon || '', title: String(e.title || '') })),
        score,
      });
    }
    hits.sort((a, b) => (b.score - a.score) || (a.day < b.day ? 1 : -1));
    return hits.slice(0, limit);
  }

  /** 中文按二元组切、英文按词；去掉几个到处都有的词，免得「今天」把十天全捞上来。 */
  function queryTerms(q) {
    const STOP = new Set(['今天', '昨天', '前天', '什么', '怎么', '我们', '你们', '他们', '那个', '这个',
      '一下', '还是', '就是', '不是', '可以', '现在', '时候', '觉得', '知道', '然后', '因为', '所以',
      'the', 'and', 'you', 'are', 'was', 'for', 'that', 'this', 'with']);
    const out = new Set();
    for (const w of (q.match(/[a-zA-Z0-9_]{2,}/g) || [])) out.add(w.toLowerCase());
    const cjk = q.replace(/[^\u4e00-\u9fa5]+/g, ' ').split(/\s+/).filter((s) => s.length >= 1);
    // 「花」这种一个字也让人搜得动：整个查询就一两个字时，单字也算关键词。
    const allowSingle = cjk.join('').length <= 2;
    for (const s of cjk) {
      if (s.length === 1) { if (allowSingle) out.add(s); continue; }
      if (s.length <= 3) out.add(s);
      else for (let i = 0; i + 2 <= s.length; i += 1) out.add(s.slice(i, i + 2));
    }
    for (const s of STOP) out.delete(s);
    return [...out].slice(0, 24);
  }

  /** 给聊天用的一段话：她想起前几天写过什么。 */
  function recallForChat(query, opts = {}) {
    const rows = recall(query, Object.assign({ days: 21, limit: 2 }, opts));
    if (!rows.length) return '';
    return rows.map((r) => {
      const line = `- ${r.label}《${r.title}》：${clip(r.note, 130)}`;
      const ev = r.events.length
        ? `\n  那天：${r.events.map((e) => hhmm(e.t) + ' ' + clip(e.title, 18)).join('；')}`
        : '';
      return line + ev;
    }).join('\n');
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
  /**
   * 一分钟调一次。睡眠窗口（23:40–04:59）里做两件事：
   *   - 该沉的那天还没沉 → 沉淀；
   *   - 已经沉过、但之后又攒了 ≥3 件事（她睡醒又睡、半夜又刷了）→ 再炼一次（一天最多 2 次）。
   * 白天什么都不做：白天是短期记忆，不该往长期记忆里塞。
   */
  function autoTick(now = new Date()) {
    const minutes = now.getHours() * 60 + now.getMinutes();
    const inWindow = minutes >= 23 * 60 + 40 || minutes < 7 * 60;
    if (!inWindow) return null;
    const day = nightTarget(now);
    const rec = readDay(day);
    const events = collectEvents(day);
    if (!events.length) return null;
    if (rec && rec.distilledAt) {
      const fresh = events.filter((e) => Number(e.t) > Number(rec.distilledAt || 0)).length;
      if (fresh < REDISTILL_MIN_NEW) return null;
    }
    if ((autoTried[day] || 0) >= 3) return null;
    autoTried[day] = (autoTried[day] || 0) + 1;
    return sleepPass(day).catch((error) => {
      logger?.warn?.('[dsh-cozy-room] daily autoTick: ' + String(error && error.message));
      return null;
    });
  }

  /**
   * 电脑关着错过睡眠窗口的补写：打开手机时，把最近几天该沉没沉的补上。
   * 一个进程每天只试一次。
   */
  function lazyFill(now = new Date()) {
    const days = [];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      days.push(dayKeyOf(d.getTime()));
    }
    for (const day of days) {
      if (lazyTried[day]) continue;
      const rec = readDay(day);
      if (rec && rec.distilledAt) continue;
      if (!rec && !collectEvents(day).length) continue;
      // 今天的时间还没过完，别在白天就把今天封进长期记忆
      if (day === dayKeyOf(now.getTime()) && now.getHours() < 23) continue;
      lazyTried[day] = true;
      sleepPass(day).catch(() => null);
      return day;
    }
    return null;
  }

  // ---------------------------------------------------------------- 给人看的
  function who() {
    const identity = readJson(path.join(dataDir, 'identity.json'), null);
    const memories = readText(path.join(dataDir, 'memory.jsonl')).split('\n').filter(Boolean);
    return {
      self: readText(path.join(dataDir, 'self.md')).trim(),
      user: readText(path.join(dataDir, 'user.md')).trim(),
      identity: identity || null,
      memoryCount: memories.length,
      logCount: (() => {
        try { return fs.readdirSync(noteDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).length; } catch { return 0; }
      })(),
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
    sleepPass,
    distillDay,
    recall,
    recallForChat,
    who,
    takeShareHint,
    peekShare,
    markShareUsed,
    today: () => dayKeyOf(Date.now()),
    dir: noteDir,
  };
}