// 视频库：一条视频 = 元信息 + 字幕原文 + 结构化整理 + 她那句心得 + 题材标签。
//
// 都是普通 JSON + 纯文本，方便你直接打开看、也方便以后换存储。
// 文件名：
//   <dir>/videos.json      索引
//   <dir>/<id>.txt         字幕原文（复核她有没有编）
//   <dir>/bili-cookie.json 小号 SESSDATA（权限 600）

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function nowId(bv) {
  return 'w_' + String(bv || '').slice(0, 12).toLowerCase() + '_' + crypto.randomBytes(2).toString('hex');
}

export function createStore(dir) {
  const videosFile = path.join(dir, 'videos.json');
  const tasksFile = path.join(dir, 'tasks.json');
  const cookieFile = path.join(dir, 'bili-cookie.json');

  fs.mkdirSync(dir, { recursive: true });

  function readVideos() {
    try {
      const v = JSON.parse(fs.readFileSync(videosFile, 'utf8'));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  function writeVideos(list) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = videosFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, videosFile);
  }

  function readTasks() {
    try {
      const v = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  function writeTasks(list) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = tasksFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 50), null, 2), 'utf8');
    fs.renameSync(tmp, tasksFile);
  }

  function transcriptPath(id) {
    return path.join(dir, String(id).replace(/[^a-zA-Z0-9_-]/g, '') + '.txt');
  }

  return {
    dir,
    readVideos,
    writeVideos,
    readTasks,
    writeTasks,
    transcriptPath,

    list() {
      return readVideos().sort((a, b) => (b.watchedAt || b.addedAt || 0) - (a.watchedAt || a.addedAt || 0));
    },

    get(id) {
      return readVideos().find((v) => v.id === id) || null;
    },

    add(rec) {
      const list = readVideos();
      const id = rec.id || nowId(rec.bv);
      const item = { ...rec, id, addedAt: rec.addedAt || Date.now() };
      const i = list.findIndex((v) => v.id === id);
      if (i >= 0) list[i] = { ...list[i], ...item };
      else list.push(item);
      writeVideos(list);
      return item;
    },

    patch(id, fields) {
      const list = readVideos();
      const i = list.findIndex((v) => v.id === id);
      if (i < 0) return null;
      list[i] = { ...list[i], ...fields };
      writeVideos(list);
      return list[i];
    },

    remove(id) {
      const list = readVideos();
      const next = list.filter((v) => v.id !== id);
      writeVideos(next);
      try { fs.rmSync(transcriptPath(id), { force: true }); } catch {}
      return next.length !== list.length;
    },

    readTranscript(id) {
      try { return fs.readFileSync(transcriptPath(id), 'utf8'); } catch { return ''; }
    },

    writeTranscript(id, text) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(transcriptPath(id), String(text || ''), 'utf8');
    },

    /** 按题材聚合：给手机里「按题材看」用。 */
    topics() {
      const map = new Map();
      for (const v of readVideos()) {
        const t = (v.topicKey || v.topic || (v.digest && (v.digest.topicKey || v.digest.topic)) || '未整理').trim() || '未整理';
        if (!map.has(t)) map.set(t, []);
        map.get(t).push({
          id: v.id,
          bv: v.bv,
          title: v.title,
          up: v.up,
          duration: v.duration,
          watchedAt: v.watchedAt || v.addedAt || 0,
          hasDigest: !!v.digest,
          verdict: v.digest?.verdict || '',
        });
      }
      return [...map.entries()]
        .map(([topic, items]) => ({ topic, count: items.length, latest: items[0]?.watchedAt || 0, items }))
        .sort((a, b) => b.latest - a.latest);
    },

    // ---- cookie（小号） ----
    readCookie() {
      const fromEnv = process.env.DSH_COZY_ROOM_BILI_SESSDATA;
      if (fromEnv) return { sessdata: fromEnv, uname: '', mid: 0, source: 'env' };
      try {
        const v = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
        if (v && v.sessdata) return { ...v, source: 'file' };
      } catch {}
      return null;
    },

    writeCookie(sessdata, who) {
      fs.mkdirSync(dir, { recursive: true });
      const payload = { sessdata: String(sessdata), uname: who?.uname || '', mid: who?.mid || 0, savedAt: Date.now() };
      fs.writeFileSync(cookieFile, JSON.stringify(payload), 'utf8');
      try { fs.chmodSync(cookieFile, 0o600); } catch {}
      return payload;
    },

    clearCookie() {
      try { fs.rmSync(cookieFile, { force: true }); return true; } catch { return false; }
    },
  };
}