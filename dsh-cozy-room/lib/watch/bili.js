// B站 取数层：只用原生 fetch，不引依赖。
//
// 三条实测过的结论（2026-11-20 在本机验证）：
//   ① /x/web-interface/view 匿名可用 → 标题/简介/分区/时长/cid
//   ② 字幕**必须登录**：排行榜前 6 个热门视频匿名全部 subs=0
//   ③ 小号 SESSDATA 存在本地文件里，只在请求头里出现，不落日志

import crypto from 'node:crypto';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const ORIGIN = 'https://www.bilibili.com';

export const BV_RE = /BV[0-9A-Za-z]{10}/;

export function parseBv(input) {
  const m = BV_RE.exec(String(input || ''));
  return m ? m[0] : '';
}

function headers(cookie) {
  const h = {
    'User-Agent': UA,
    Referer: ORIGIN + '/',
    Origin: ORIGIN,
    Accept: 'application/json, text/plain, */*',
  };
  if (cookie) h.Cookie = 'SESSDATA=' + cookie;
  return h;
}

async function getJson(url, cookie, timeoutMs = 15000) {
  const res = await fetch(url, { headers: headers(cookie), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { return { ok: false, reason: 'not-json', status: res.status, body: text.slice(0, 200) }; }
  return { ok: true, status: res.status, json };
}

/** 登录态探测：确认这个 cookie 是谁的（用来确认是小号，也用来发现过期）。 */
export async function whoami(cookie) {
  if (!cookie) return { ok: false, reason: 'no-cookie', isLogin: false };
  const r = await getJson('https://api.bilibili.com/x/web-interface/nav', cookie);
  if (!r.ok) return { ok: false, reason: r.reason, isLogin: false };
  const d = r.json.data || {};
  if (r.json.code !== 0 || !d.isLogin) {
    return { ok: true, isLogin: false, code: r.json.code, message: r.json.message || '未登录/已过期' };
  }
  return { ok: true, isLogin: true, uname: d.uname || '', mid: d.mid || 0, vip: !!(d.vipStatus) };
}

/** 视频元信息：不需要登录。 */
export async function videoInfo(bv, cookie) {
  const r = await getJson('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bv), cookie);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.json.code !== 0) return { ok: false, reason: 'view-' + r.json.code, message: r.json.message || '' };
  const d = r.json.data || {};
  return {
    ok: true,
    bv: d.bvid || bv,
    title: String(d.title || ''),
    desc: String(d.desc || d.desc_v2?.[0]?.raw_text || '').slice(0, 2000),
    duration: Number(d.duration) || 0,
    cid: d.cid,
    pubdate: d.pubdate || 0,
    owner: d.owner?.name || '',
    tname: d.tname || '',
    cover: d.pic || '',
  };
}

/**
 * 字幕清单：需要登录，否则一定空。
 *
 * 2026-11-20 实测：`x/player/v2` 登录后虽然返回 8 条字幕，但 subtitle_url 全是空串；
 * 带 wbi 签名的 `x/player/wbi/v2` 才给真地址（auth_key 只有几十秒有效期，取到就得马上拿正文）。
 * 而字幕文件本身（aisubtitle.hdslb.com）不用 cookie——auth_key 就是凭证。
 */
export async function subtitleList(bv, cid, cookie) {
  const mixin = await wbiKeys(false);
  let url = 'https://api.bilibili.com/x/player/wbi/v2?bvid=' + encodeURIComponent(bv) + '&cid=' + encodeURIComponent(cid);
  if (mixin) url += '&' + signQuery({ bvid: bv, cid }, mixin);
  let r = await getJson(url, cookie);
  // 签名过期 → 重取 key 再来一次
  if (r.ok && (r.json.code === -403 || r.json.code === -352)) {
    const fresh = await wbiKeys(true);
    if (fresh) {
      r = await getJson('https://api.bilibili.com/x/player/wbi/v2?bvid=' + encodeURIComponent(bv) + '&cid=' + encodeURIComponent(cid) + '&' + signQuery({ bvid: bv, cid }, fresh), cookie);
    }
  }
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.json.code !== 0) return { ok: false, reason: 'player-' + r.json.code, message: r.json.message || '' };
  const subs = r.json.data?.subtitle?.subtitles || [];
  const withUrl = subs.filter((s) => s.subtitle_url);
  return {
    ok: true,
    loggedIn: !!cookie,
    subtitles: subs.map((s) => ({
      lan: s.lan || '',
      lanDoc: s.lan_doc || '',
      url: s.subtitle_url ? (s.subtitle_url.startsWith('//') ? 'https:' + s.subtitle_url : s.subtitle_url) : '',
    })),
    usable: withUrl.length,
    // 登录了但一个地址都没有 = 这期视频没开 AI 字幕
    reason: withUrl.length ? '' : (cookie ? 'no-subtitle-on-video' : 'no-cookie'),
  };
}

/** 字幕正文：B站给的是 {body:[{from,to,content}]}。 */
export async function subtitleText(subUrl, cookie) {
  const r = await getJson(subUrl, cookie, 20000);
  if (!r.ok) return { ok: false, reason: r.reason };
  const body = r.json?.body;
  if (!Array.isArray(body) || !body.length) return { ok: false, reason: 'empty-body' };
  const lines = [];
  for (const item of body) {
    const t = String(item?.content || '').trim();
    if (t) lines.push(t);
  }
  return { ok: true, text: lines.join('\n'), lines: lines.length };
}

// ── 搜索（WBI 签名）────────────────────────────────────────────
// 实测 2026-11-20：nav 匿名也返回 wbi_img 两把 key，签名后的
// /x/web-interface/wbi/search/type 匿名可搜。所以"她自己去挑片子"不需要登录，
// 只有拿字幕才需要。
const MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];

let wbiCache = { key: '', at: 0 };

function keyFromUrl(url) {
  return String(url || '').split('/').pop().split('.')[0];
}

async function wbiKeys(force) {
  if (!force && wbiCache.key && Date.now() - wbiCache.at < 6 * 3600 * 1000) return wbiCache.key;
  const r = await getJson('https://api.bilibili.com/x/web-interface/nav', '');
  const img = r?.json?.data?.wbi_img?.img_url;
  const sub = r?.json?.data?.wbi_img?.sub_url;
  if (!img || !sub) return '';
  const raw = keyFromUrl(img) + keyFromUrl(sub);
  let mixed = '';
  for (const i of MIXIN) mixed += raw[i] || '';
  wbiCache = { key: mixed.slice(0, 32), at: Date.now() };
  return wbiCache.key;
}

function signQuery(params, mixin) {
  const all = { ...params, wts: Math.floor(Date.now() / 1000) };
  const query = Object.keys(all)
    .sort()
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(all[k]).replace(/[!'()*]/g, '')))
    .join('&');
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex');
  return query + '&w_rid=' + w_rid;
}

/** 搜视频。返回按相关性（B站给的顺序）排好的列表。 */
export async function searchVideos(keyword, opts = {}) {
  const word = String(keyword || '').trim();
  if (!word) return { ok: false, reason: 'no-keyword' };
  const page = Math.max(1, Number(opts.page) || 1);
  const size = Math.min(50, Math.max(1, Number(opts.count) || 20));

  const attempt = async (force) => {
    const mixin = await wbiKeys(force);
    if (!mixin) return null;
    const q = signQuery({ search_type: 'video', keyword: word, page, page_size: size }, mixin);
    const r = await getJson('https://api.bilibili.com/x/web-interface/wbi/search/type?' + q, '');
    if (!r.ok) return null;
    if (r.json.code === -352 || r.json.code === -403) return null; // 风控/签名过期
    return r.json;
  };

  let json = await attempt(false);
  if (!json) json = await attempt(true);
  if (!json) return { ok: false, reason: 'search-blocked', message: 'B站搜索被限或签名失效' };
  if (json.code !== 0) return { ok: false, reason: 'search-' + json.code, message: json.message || '' };

  const list = Array.isArray(json.data?.result) ? json.data.result : [];
  const items = list
    .map((v) => {
      const dur = String(v.duration || '');
      const parts = dur.split(':').map((x) => Number(x) || 0);
      const seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0] || 0;
      return {
        bv: v.bvid || '',
        title: String(v.title || '').replace(/<[^>]+>/g, ''),
        up: v.author || '',
        duration: seconds,
        play: Number(v.play) || 0,
        danmaku: Number(v.video_review) || 0,
        pubdate: Number(v.pubdate) || 0,
        desc: String(v.description || '').replace(/<[^>]+>/g, '').slice(0, 200),
      };
    })
    .filter((v) => v.bv);

  return { ok: true, total: Number(json.data?.numResults) || items.length, items };
}

/** 一步到位：元信息 + 字幕正文（字幕抓不到时 ok 仍为 true，hasSub=false）。 */
export async function fetchVideo(bv, cookie) {
  const info = await videoInfo(bv, cookie);
  if (!info.ok) return info;
  if (!cookie) {
    return { ...info, ok: true, hasSub: false, subReason: 'no-cookie', subtitles: [], text: '' };
  }
  const list = await subtitleList(bv, info.cid, cookie);
  if (!list.ok) return { ...info, ok: true, hasSub: false, subReason: list.reason, subtitles: [], text: '' };
  if (!list.subtitles.length || !list.usable) {
    return { ...info, ok: true, hasSub: false, subReason: list.reason || 'no-subtitle', subtitles: list.subtitles, text: '' };
  }
  // 优先中文 AI 字幕，其次任意一条
  const pick =
    list.subtitles.find((s) => /^ai-zh$|^zh-CN$|^zh-Hans$/i.test(s.lan)) ||
    list.subtitles.find((s) => /^zh/i.test(s.lan)) ||
    list.subtitles[0];
  if (!pick || !pick.url) return { ...info, ok: true, hasSub: false, subReason: 'no-url', subtitles: list.subtitles, text: '' };
  const sub = await subtitleText(pick.url, cookie);
  if (!sub.ok) return { ...info, ok: true, hasSub: false, subReason: sub.reason, subtitles: list.subtitles, text: '' };
  return { ...info, ok: true, hasSub: true, lan: pick.lan, subtitles: list.subtitles, text: sub.text };
}