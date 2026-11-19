#!/usr/bin/env node
/**
 * 把「绿幕视频/图片」变成房间能直接用的动作片段。
 *
 *   node tools/ingest-clip.mjs <输入: mp4|png> --name 自制-坐床刷手机 [选项]
 *
 * 做的事：去绿 (chromakey) → 按「角色高度」缩放到统一规格 → 底边对齐到基线 →
 * 可选乒乓循环（正放+倒放拼成 2 倍时长）→ VP9 + alpha WebM → 量一遍验收。
 *
 * 选项：
 *   --name <名>        输出文件名（不带扩展名），默认 ingest-<时间戳>
 *   --out <目录>       输出目录，默认 assets/webm
 *   --height <px>      角色目标高度，默认 230（站姿约 286、躺姿约 215，坐着 215~235）
 *   --bottom <px>      角色底边对齐到画布第几行，默认 337
 *   --size <WxH>       画布，默认 640x360
 *   --fps <n>          帧率，默认 24
 *   --key <hex>        绿幕色，默认 00FF00
 *   --similarity <f>   chromakey 容差，默认 0.10
 *   --blend <f>        chromakey 混合，默认 0.03
 *   --no-pingpong      不拼正放+倒放
 *   --loop <ms>        只截取前 N 毫秒（先于乒乓处理）
 *   --crf <n>          VP9 质量，默认 32
 *   --dry              只打印计划，不执行
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const TMP = path.join(ROOT, '..', '.tmp', 'ingest');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const has = (name) => process.argv.includes('--' + name);

const input = process.argv[2];
if (!input || input.startsWith('--')) {
  console.error('用法: node tools/ingest-clip.mjs <mp4|png> --name 名字 [选项]');
  process.exit(2);
}
const name = String(arg('name', 'ingest-' + Date.now()));
const outDir = path.resolve(ROOT, String(arg('out', 'assets/webm')));
const [W, H] = String(arg('size', '640x360')).split('x').map(Number);
const targetH = Number(arg('height', 230));
const bottom = Number(arg('bottom', 337));
const fps = Number(arg('fps', 24));
const key = String(arg('key', '00FF00'));
const similarity = String(arg('similarity', 0.10));
const blend = String(arg('blend', 0.08));
const despillMix = String(arg('despill-mix', 0.9));
const despillExpand = String(arg('despill-expand', 0.25));
const crf = String(arg('crf', 32));
const pingpong = !has('no-pingpong');
const clipMs = has('loop') ? Number(arg('loop', 5000)) : 0;
const dry = has('dry');

const FF = new RegExp(process.env.FFMPEG_EXE || 'ffmpeg', 'i');
function ffmpeg(args, label) {
  const r = spawnSync(arg('ffmpeg', 'ffmpeg'), args, { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error('[ffmpeg:' + label + '] 失败\n' + (r.stderr || '').split('\n').slice(-12).join('\n'));
    process.exit(1);
  }
  return r;
}
function ffprobe(args) {
  const r = spawnSync(arg('ffprobe', 'ffprobe'), args, { encoding: 'utf8' });
  return r.stdout || '';
}
function measure(png) {
  const r = spawnSync('python', [path.join(here, 'measure-alpha.py'), png], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('measure-alpha 失败: ' + (r.stderr || r.error));
  return JSON.parse(r.stdout.trim());
}

fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// ---- 1. 取一帧去绿后的样子，量角色有多大 ----
const probePng = path.join(TMP, 'probe.png');
const isVideo = /\.(mp4|mov|webm|mkv)$/i.test(input);
const keyFilter = 'chromakey=0x' + key + ':' + similarity + ':' + blend;
// 去绿之后边缘那圈半透明像素的 RGB 还是绿的，贴到深色木地板上就是一圈亮绿描边。
// despill 把绿通道压回 max(r,b)，这圈绿边就没了（纯本地处理，不花钱）。
const despillFilter = 'despill=type=green:mix=' + despillMix + ':expand=' + despillExpand;

if (isVideo) {
  ffmpeg(['-y', '-loglevel', 'error', '-ss', '0.4', '-i', input, '-vf', keyFilter,
    '-vframes', '1', '-pix_fmt', 'rgba', probePng], 'probe');
} else {
  ffmpeg(['-y', '-loglevel', 'error', '-i', input, '-vf', keyFilter,
    '-frames:v', '1', '-pix_fmt', 'rgba', probePng], 'probe');
}

const m = measure(probePng);
if (!m.bh) {
  console.error('去绿之后什么都没有了：绿幕色或 similarity 不对（' + JSON.stringify(m) + '）');
  process.exit(1);
}
// 房间只显示 640x360 里的一块竖窗口（js/video-pet.js 的 CROP），所以角色不能比窗口还宽
const WIN = { x: 180, y: 28, w: 280, h: 312 };
const maxW = Number(arg('max-width', 340));
const scaleH = targetH / m.bh;
const scaleW = maxW / m.bw;
const scale = Math.min(scaleH, scaleW);
const newW = Math.round(m.bw * scale);
const newH = Math.round(m.bh * scale);
// 去绿后角色在画面里的左上角位置（缩放后）
const padX = Math.round(W / 2 - newW / 2);
const padY = Math.round(bottom - newH);

// 先按整体缩放（以角色高度为准），再用 crop 把角色摆到画布指定位置
const vfScale = 'scale=iw*' + scale.toFixed(5) + ':ih*' + scale.toFixed(5) + ':flags=lanczos';
const cropX = Math.round(m.x0 * scale);
const cropY = Math.round(m.y0 * scale);
const cropW = newW;
const cropH = newH;
const vf = [keyFilter, despillFilter, vfScale, 'crop=' + cropW + ':' + cropH + ':' + cropX + ':' + cropY,
  'pad=' + W + ':' + H + ':' + padX + ':' + padY + ':color=#00000000', 'fps=' + fps, 'format=yuva420p'].join(',');

const inWindow = padX >= WIN.x && padX + newW <= WIN.x + WIN.w && padY >= WIN.y && padY + newH <= WIN.y + WIN.h;
const plan = {
  input, name, outDir, canvas: W + 'x' + H, fps,
  measured: { bw: m.bw, bh: m.bh, cx: m.cx, inFrame: W + 'x' + H + '@' + m.w + 'x' + m.h },
  scale: Number(scale.toFixed(4)),
  scaleLimitedBy: scaleW < scaleH ? 'width(' + maxW + ')' : 'height(' + targetH + ')',
  place: { x: padX, y: padY, w: newW, h: newH },
  roomWindow: WIN, fullyInsideWindow: inWindow,
  pingpong, clipMs, vf,
};
if (dry) { console.log(JSON.stringify(plan, null, 2)); process.exit(0); }

// ---- 2. 去绿 + 定位 + 乒乓 + VP9 alpha ----
// ⚠ 乒乓必须一次编码完成：用 -c copy 拼两个 webm 的话，第二段起 alpha 平面就丢了，
//   浏览器后半段会把绿幕画成实心（踩过一次坑）。single pass 用 reverse+concat 滤镜。
const out = path.join(outDir, name + '.webm');
const enc = ['-an', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '24', '-auto-alt-ref', '0'];

if (isVideo) {
  const trim = clipMs ? ['-t', String(clipMs / 1000)] : [];
  if (pingpong) {
    const graph = '[0:v]' + vf + '[f];[f]split[fwd][tmp];[tmp]reverse[rev];[fwd][rev]concat=n=2:v=1:a=0[v]';
    ffmpeg(['-y', '-loglevel', 'error', ...trim, '-i', input,
      '-filter_complex', graph, '-map', '[v]', ...enc, out], 'encode');
  } else {
    ffmpeg(['-y', '-loglevel', 'error', ...trim, '-i', input, '-vf', vf, ...enc, out], 'encode');
  }
} else {
  // 静态图：生成静止的 loop 片段（让人物有呼吸感这事交给动画模型，这里只保证能播）
  ffmpeg(['-y', '-loglevel', 'error', '-loop', '1', '-i', input, '-vf', vf,
    '-t', '2', ...enc, out], 'still');
}

// ---- 3. 验收：从成品里取帧，量位置/尺寸/时长 ----
const checkPng = path.join(TMP, name + '-check.png');
ffmpeg(['-y', '-loglevel', 'error', '-c:v', 'libvpx-vp9', '-i', out, '-vf', 'select=eq(n\\,2)',
  '-vframes', '1', '-pix_fmt', 'rgba', checkPng], 'check');
const chk = measure(checkPng);
const dur = (ffprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'format=duration,size', '-of', 'default=nw=1', out]) || '').trim();
const stream = (ffprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'stream=width,height,pix_fmt,r_frame_rate', '-of', 'default=nw=1', out]) || '').trim();

const tolBottom = 6;
const problems = [];
if (Math.abs(chk.y1 - bottom) > tolBottom) problems.push('底边 ' + chk.y1 + ' 离基线 ' + bottom + ' 差太多');
if (Math.abs(chk.bh - targetH) > 8 && Math.abs(chk.bh - newH) > 8) problems.push('高度 ' + chk.bh + ' 既不是 ' + targetH + '±8 也不是 ' + newH + '±8');
if (Math.abs(chk.cx - W / 2) > 10) problems.push('水平中心 ' + chk.cx.toFixed(0) + ' 不在 ' + W / 2 + '±10');
// 窗口外的部分在场内会被切掉：只提示不判 FAIL（老素材 躺刷手机 也超了 30px 左右）
const overflow = {
  left: Math.max(0, WIN.x - padX),
  right: Math.max(0, padX + newW - (WIN.x + WIN.w)),
  top: Math.max(0, WIN.y - padY),
  bottom: Math.max(0, padY + newH - (WIN.y + WIN.h)),
};

console.log(JSON.stringify({
  ok: problems.length === 0,
  file: out,
  sizeKB: Math.round(fs.statSync(out).size / 1024),
  stream, duration: dur,
  measured_out: { x0: chk.x0, y0: chk.y0, x1: chk.x1, y1: chk.y1, bw: chk.bw, bh: chk.bh, cx: Math.round(chk.cx) },
  inRoomWindow: inWindow,
  windowOverflowPx: overflow,
  problems,
}, null, 2));