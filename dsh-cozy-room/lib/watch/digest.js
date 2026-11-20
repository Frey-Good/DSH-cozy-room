// 把字幕做成两份东西：
//   ① 给你的结构化整理（题材/概述/关键点/适合谁/值不值得）—— 便宜模型干，免费额度
//   ② 给她的一句心得 —— 走她自己的模型，保持人格（由调用方传进来）
//
// 分工来自实测（2026-11-20）：
//   glm-4-flash-250414  3.6s / 7000字  → 分块摘要、批量活
//   glm-4.7-flash      19.3s / 7000字，带 1200 推理 token，关键点抓得更具体 → 最后的定稿
// 7000 字中文 ≈ 4217 prompt tokens，128k 上下文能一次吃下 20 分钟视频，所以只有
// 长视频（>1 小时 / >12000 字）才需要分块。

const FAST = 'glm-4-flash-250414';
const SMART = 'glm-4.7-flash';
const CHUNK = 6000;

const DIGEST_SYSTEM = [
  '你是内容整理助手。只输出一个 JSON 对象，不要任何额外文字。',
  '格式：{"topic":"题材标签，2–8个字","topic_key":"归到下面已有类目里的一个，或起一个新类目（2–6个字）","summary":"3句话概述这个视频讲了什么","points":["关键点1","关键点2","关键点3","关键点4"],"audience":"适合谁看，20字内","verdict":"值不值得看，20字内"}',
  '要求：',
  '- 只根据给你的字幕/简介写，不要补充你没看到的内容，不要抬举也不要贬低。',
  '- 关键点要带具体的东西（数字、结论、方法名），不要写“讲解了某某”这种空话。',
  '- 字幕可能有语音识别错误，遇到明显错字按上下文理解，不要指出来。',
  '- topic 是这一条的具体说法，topic_key 是它所在的**大类**：宁可粗不要细。',
  '  比如「AI动画制作教程」「AI视频制作流程」都归到「AI做视频」；',
  '  「小房间布置」「宿舍收纳整理」都归到「房间布置」。',
  '- 如果下面给了已有类目表，优先复用表里的一个（一字不改），实在没有合适的才起新的。',
].join('\n');

const BRIEF_SYSTEM = [
  '你在给一段长视频的字幕做分段摘要，供后面汇总用。',
  '输出 3–5 行要点，每行一句话，必须含具体信息（数字、结论、方法名）。',
  '不要写“本段讲了…”这种过场话，直接写内容。',
].join('\n');

function stripFence(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function parseJson(text) {
  const s = stripFence(text);
  try { return JSON.parse(s); } catch {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

function splitChunks(text, size) {
  const s = String(text || '');
  if (s.length <= size) return [s];
  const parts = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    // 尽量在换行处断开
    const nl = s.lastIndexOf('\n', end);
    if (end < s.length && nl > i + size * 0.5) end = nl;
    parts.push(s.slice(i, end));
    i = end;
  }
  return parts;
}

function validDigest(v, fallbackKey) {
  if (!v || typeof v !== 'object') return null;
  const topic = String(v.topic || '').trim().slice(0, 12);
  const topicKey = (String(v.topic_key || '').trim().slice(0, 10) || String(fallbackKey || topic).slice(0, 10));
  const summary = String(v.summary || '').trim().slice(0, 500);
  const points = Array.isArray(v.points) ? v.points.map((p) => String(p).trim()).filter(Boolean).slice(0, 6) : [];
  const audience = String(v.audience || '').trim().slice(0, 40);
  const verdict = String(v.verdict || '').trim().slice(0, 40);
  if (!topic || !summary || points.length < 2) return null;
  return { topic, topicKey, summary, points, audience, verdict };
}

/**
 * @param {object} deps
 * @param {(system:string,user:string,model:string,timeoutMs?:number)=>Promise<{ok:boolean,text?:string,message?:string,model?:string}>} deps.zhipuChat
 */
export function createDigest(deps) {
  const { zhipuChat } = deps;

  async function call(system, user, model, timeoutMs) {
    const r = await zhipuChat(system, user, model, timeoutMs);
    if (!r || !r.ok) return { ok: false, message: (r && (r.message || r.reason)) || 'model-failed' };
    return { ok: true, text: String(r.text || ''), model };
  }

  /** 长视频：先分段出要点，再用聪明模型汇总。短字幕直接一次成稿。 */
  async function digest({ title, up, desc, text, tname, existingKeys }) {
    const body = String(text || '').trim();
    const hasText = body.length >= 80;
    if (!hasText && !desc) {
      return { ok: false, reason: 'no-content', message: '既没有字幕也没有简介，写不出东西（不编）' };
    }

    let material = '';
    let chunked = 0;
    if (hasText && body.length > CHUNK * 2) {
      const parts = splitChunks(body, CHUNK);
      chunked = parts.length;
      const briefs = [];
      for (let i = 0; i < parts.length; i += 1) {
        const r = await call(BRIEF_SYSTEM, `第 ${i + 1}/${parts.length} 段：\n${parts[i]}`, FAST, 90000);
        if (r.ok && r.text.trim()) briefs.push(`【第 ${i + 1} 段】\n${r.text.trim().slice(0, 800)}`);
        if (briefs.length >= 12) break; // 再长也不追了
      }
      if (!briefs.length) return { ok: false, reason: 'brief-failed', message: '分段摘要全部失败' };
      material = '（这是一段长视频的分段要点，请据此汇总）\n' + briefs.join('\n\n');
    } else if (hasText) {
      material = '（字幕原文）\n' + body.slice(0, 14000);
    } else {
      material = '（没有字幕，只有标题/简介，所有结论都只能是保守推测，verdict 里要写明“没字幕” ）\n简介：' + String(desc || '').slice(0, 3000);
    }

    const head = [
      '视频标题：' + String(title || ''),
      up ? 'UP主：' + String(up) : '',
      tname ? '分区：' + String(tname) : '',
    ].filter(Boolean).join('\n');
    const keys = Array.isArray(existingKeys) ? existingKeys.filter(Boolean).slice(0, 40) : [];
    const keyLine = keys.length ? '\n已有类目表（优先复用）：' + keys.join('、') + '\n' : '';
    const user = head + keyLine + '\n' + material;

    // 定稿先用聪明模型；它 429 就退到快模型
    for (const model of [SMART, FAST]) {
      const r = await call(DIGEST_SYSTEM, user, model, 180000);
      if (!r.ok) continue;
      const parsed = validDigest(parseJson(r.text));
      if (parsed) {
        return {
          ok: true,
          digest: { ...parsed, hasTranscript: hasText, chunks: chunked || 1 },
          model,
        };
      }
    }
    return { ok: false, reason: 'bad-output', message: '模型输出不是有效的整理 JSON（已拒绝写入假内容）' };
  }

  // 汇总成一份"我看完了，这是要点和推荐"的报告
  const REPORT_SYSTEM = [
    '你在帮人筛视频。给你一组已经看过的视频（每条有标题、UP、时长、题材、概述、关键点）。',
    '只输出一个 JSON 对象，不要额外文字。格式：',
    '{"overview":"这一批的共同结论 + 彼此的分歧，3–4 句","plan":["第一步先看哪条、为什么","第二步再看哪条、为什么"],',
    ' "picks":[{"title":"视频标题","why":"一句话：这条具体给了什么（点名工具/方法/数字），或者为什么可以不看","level":"必看|可选|可以不看"}],"caveat":""}',
    '',
    '硬性要求，违反任何一条都算不合格：',
    '1. overview 不许写"涵盖了…多个方面""适合不同层次的观众"这类概括。要写出这一批的共同结论是什么、哪条跟哪条冲突。',
    '2. 每条 why 必须至少出现一个**只可能来自字幕的具体东西**：工具名、方法名、参数、帧率、时长数字、具体的失败案例。',
    '   反例（不合格）："全面介绍了原理和技巧，适合想要系统学习的观众"。',
    '   正例（合格）："把 Clip 格式的 style log 怎么写讲到了字段级，还给了 J-cut 的对齐点"。',
    '3. level 必须拉开：除非确实并列，否则不要全部给"必看"。三条都好就必须说清"新手只看第一条就够，后两条是进阶"。',
    '4. plan 写看片顺序（最多 3 步），每步一句话说清为什么是这个顺序，要能直接照做。',
    '5. 若某条只有标题和简介、没有字幕，它的 level 不许是"必看"，并在 caveat 里说明哪些结论没验证过。',
    '6. 不许编不在材料里的内容。材料没有的就说没有。',
  ].join('\n');

  // why 里必须带上来自字幕的具体物，否则重试一次
  // 注意：数字太容易撞（"8种方案" 里就有 8），不能当具体性证据；
  // 而且如果 why 引用了材料里根本没有的英文术语，那就是幻觉，直接判不合格。
  function whyIsSpecific(why, item) {
    const w = String(why || '');
    if (w.length < 16) return false;
    const d = item.digest || {};
    const hay = [d.summary || '', (d.points || []).join(' '), d.topic || ''].join(' ');
    const hayLower = hay.toLowerCase();
    // 英文/型号类术语（≥3 字符，如 Clip、J-cut、CDAS、Seedance）
    const latin = w.match(/[A-Za-z][A-Za-z0-9+.\-]{2,}/g) || [];
    const latinHits = latin.filter((t) => hayLower.includes(t.toLowerCase()));
    if (latin.length && !latinHits.length) return false; // 引用了材料里没有的术语 = 编
    if (latinHits.length) return true;
    // 中文：要求 4 字以上的连续片段在材料里出现（3 字太容易凑）
    for (let i = 0; i + 4 <= w.length; i += 1) {
      const seg = w.slice(i, i + 4);
      if (/^[\u4e00-\u9fa5]{4}$/.test(seg) && hay.includes(seg)) return true;
    }
    return false;
  }

  /** plan 里不许出现不存在的第 N 条（3 条材料却写"第 5 条"）。 */
  function planIsSound(plan, count) {
    const bad = (plan || []).some((s) => {
      const refs = String(s).match(/第\s*([0-9一二三四五六七八九十]+)\s*条/g) || [];
      return refs.some((r) => {
        const n = r.replace(/[^0-9一二三四五六七八九十]/g, '');
        const num = /^[0-9]+$/.test(n) ? Number(n) : '一二三四五六七八九十'.indexOf(n.slice(-1)) + 1;
        return num > count;
      });
    });
    return !bad;
  }

  async function report(topic, items) {
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!list.length) return { ok: false, reason: 'no-items' };
    const body = list
      .map((v, i) => {
        const d = v.digest || {};
        return [
          `${i + 1}. 《${v.title}》`,
          `   UP：${v.up || '未知'}｜时长：${Math.round((v.duration || 0) / 60)} 分钟｜字幕：${v.hasSub ? '有' : '无（只看得到标题简介）'}`,
          d.topic ? `   题材：${d.topic}` : '',
          d.summary ? `   讲了：${d.summary}` : '',
          d.points?.length ? `   关键点：${d.points.join('；')}` : '',
          d.verdict ? `   单条判断：${d.verdict}` : '',
        ].filter(Boolean).join('\n');
      })
      .join('\n\n');

    const user = `这次要找的题材：${topic}\n\n看过的视频：\n${body}`;
    let lastReject = '';
    for (const model of [SMART, FAST]) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const prompt = attempt === 0 ? user : `${user}\n\n上一次你不合格：${lastReject}\n重新写，why 里必须有材料中的工具名/方法名/数字。`;
        const r = await call(REPORT_SYSTEM, prompt, model, 180000);
        if (!r.ok) break;
        const v = parseJson(r.text);
        if (!v || typeof v !== 'object' || !v.overview || !Array.isArray(v.picks) || !v.picks.length) {
          lastReject = '输出不是约定的 JSON 结构。';
          continue;
        }
        // 把 picks 的标题对回原视频，才能验证"具体"
        const byTitle = new Map(list.map((x) => [String(x.title).slice(0, 40), x]));
        const picks = v.picks.slice(0, 12).map((p) => {
          const t = String(p.title || '').slice(0, 200);
          const src = byTitle.get(t.slice(0, 40)) || list.find((x) => t.includes(String(x.title).slice(0, 20))) || null;
          return {
            title: t,
            why: String(p.why || '').slice(0, 300),
            level: ['必看', '可选', '可以不看'].includes(p.level) ? p.level : '可选',
            // 带上 BV 号，前端才能给每条推荐一个「打开源视频」的入口
            bv: src ? String(src.bv || '') : '',
            specific: src ? whyIsSpecific(p.why, src) : false,
          };
        });
        const vague = picks.filter((p) => !p.specific && String(p.why || '').length > 0);
        const plan = Array.isArray(v.plan) ? v.plan.slice(0, 4).map((s) => String(s).slice(0, 200)) : [];
        if (vague.length) {
          lastReject = `这几条的 why 太笼统或引用了材料里没有的东西：${vague.map((p) => `${p.title}（${p.why.slice(0, 30)}）`).slice(0, 2).join('、')}`;
          continue; // 再试一次
        }
        if (!planIsSound(plan, list.length)) {
          lastReject = `plan 里提到了不存在的条目（材料只有 ${list.length} 条）。`;
          continue;
        }
        return {
          ok: true,
          report: {
            topic: String(topic || ''),
            overview: String(v.overview).slice(0, 1200),
            plan,
            picks: picks.map(({ specific, ...p }) => p),
            caveat: String(v.caveat || '').slice(0, 400),
            anyNoSub: list.some((x) => !x.hasSub),
          },
          model,
        };
      }
      // 换快模型前，SMART 已经试过两遍
    }
    return { ok: false, reason: 'bad-report', message: '汇总两次都不够具体（已拒绝写入空话报告）' };
  }

  return { digest, report, FAST, SMART };
}