/* Purple room — the resident, played straight from dsh-pet's transparent webm clips.
   Home spots are random; work happens at the desk and sleep on the bed. While the
   agent is working (DSH status), she works too. */
(function () {
  'use strict';
  var T = THREE;
  var PR = window.PR;

  var SRC_W = 640;
  var SRC_H = 360;
  var CROP = { x: 180, y: 28, w: 280, h: 312 };
  var FEET_Y = 330;
  var PLANE_H = 2.1;
  var PLANE_W = PLANE_H * CROP.w / CROP.h;
  var FOOT_OFFSET = ((CROP.y + CROP.h - FEET_Y) / CROP.h) * PLANE_H;

  PR.makeVideoPet = function (opts) {
    opts = opts || {};
    var data = PR.petVideos || {};
    var home = opts.home || { x: 3.9, z: 4.0, y: 0 };
    var bed = opts.bed || { x: 1.9, z: 1.05, y: 0.86 };
    var desk = opts.desk || { x: 6.8, z: 1.47, y: 0 };
    var nextHome = typeof opts.nextHome === 'function' ? opts.nextHome : null;

    var group = new T.Group();

    var blob = new T.Mesh(new T.PlaneGeometry(0.8, 0.8), PR.shadowMat);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.02;
    group.add(blob);

    var plane = new T.Mesh(
      new T.PlaneGeometry(PLANE_W, PLANE_H),
      new T.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        alphaTest: 0.01,
      })
    );
    group.add(plane);

    var clips = {};
    var current = null;
    var pos = 'home';
    var fade = 1;
    var fadeDir = 0;
    var pending = null;
    var ambientWait = 8 + Math.random() * 8;
    var actionsAtSpot = 0;
    var moveAfter = 1 + Math.floor(Math.random() * 8);
    var moveAfterClip = false;
    var ambientClock = 0;
    var sleeping = false;
    var sleepAt = 0;
    var reading = false;
    var readUntil = 0;
    var sleepClock = 0;
    function isNightHour() {
      var h = typeof window.__forceHour === 'number' ? window.__forceHour : new Date().getHours();
      return h >= 23 || h < 8;
    }
    var manualUntil = 0;
    var energy = 0.7;
    var paceScale = 1;
    var phase = 'day';
    var lastPhase = '';

    function phaseOf(h) {
      if (h >= 23 || h < 7) return 'night';
      if (h < 9) return 'morning';
      if (h < 12) return 'work';
      if (h < 14) return 'lunch';
      if (h < 18) return 'work';
      if (h < 22) return 'evening';
      return 'night';
    }

    function ambientPool() {
      if (phase === 'night') return ['yawn', 'look', 'stretch'];
      if (phase === 'morning') return ['stretch', 'look', 'yawn', 'icecream', 'mirror'];
      if (phase === 'lunch') return ['eat', 'icecream', 'bubbles', 'look'];
      if (phase === 'evening') return ['cat', 'bubbles', 'mirror', 'scared', 'balloon', 'stretch'];
      return ['code', 'busy', 'look', 'cat', 'mirror', 'stretch'];
    }
    var working = false;
    var workState = 'idle';
    var WORK_CLIPS = {
      thinking: 'think',
      working: 'code',
      result: 'busy',
      waiting: 'think',
      success: 'cheer',
      error: 'scared',
    };

    function saveSleepState() {
      try {
        localStorage.setItem('cozy-room-sleep', JSON.stringify({ sleeping: sleeping, at: sleepAt || Date.now() }));
      } catch (e) {}
    }

    function workClip() {
      return WORK_CLIPS[workState] || 'think';
    }

    // Work is a slow cycle of poses; it ends with cheer on success.
    var WORK_LOOP = ['code', 'busy', 'think', 'busy'];
    var workTimer = null;
    var workLoopIdx = 0;

    function stopWorkCycle() {
      if (workTimer) {
        clearInterval(workTimer);
        workTimer = null;
      }
    }

    function startWorkCycle() {
      stopWorkCycle();
      workLoopIdx = 0;
      goto(WORK_LOOP[0]);
      workTimer = setInterval(function () {
        if (!working || sleeping) return;
        if (Date.now() < manualUntil) return;
        if (pending || fadeDir !== 0) return;
        if (!isWork(current)) return;
        workLoopIdx = (workLoopIdx + 1) % WORK_LOOP.length;
        goto(WORK_LOOP[workLoopIdx]);
      }, 9000);
    }
    var queue = [];
    var lastAmbient = null;
    var windTimer = null;
    var resleepTimer = null;
    var extAmbient = [];

    // ---------------------------------------------------------------- 刷视频
    // 刷视频不是「站着不动看手机」：躺着刷、坐起来刷、换个地方刷，才是刷视频的样子。
    // 所以这里是一条**路线**，每一站是（位置 + 姿势 + 待多久），到点就换下一站。
    //
    // 换位置靠场景里已有的淡出淡入（0.22 秒）——不会瞬移闪一下。
    // `bridge` 是过渡动作（比如「躺到坐」），放得下就播，放不下就跳过。
    // 素材缺了就自动跳过那一站，不会卡死，所以可以先把新动作陆续加进来。
    var WATCH_ROUTE = [
      { file: '自制-看手机-A.webm', where: 'home', move: true, dwell: [80, 140], label: '地上蹲着刷' },
      { file: '自制-看手机-D.webm', where: 'desk', dwell: [70, 120], label: '桌前趴着刷' },
      { file: '自制-看手机-B.webm', where: 'home', move: true, dwell: [60, 110], label: '换个角落刷' },
      { file: '自制-看手机-C.webm', where: 'desk', dwell: [60, 110], label: '靠桌子刷' },
      // 床上那两版（躺着刷 / 坐床刷）已经撤掉：640×360 的躺姿贴到床垫上像一张贴纸。
      // 要让她在床上刷，得重新做「侧面躺」的素材，不是现在这种俯视角。
    ];
    var watchOn = false;
    var watchRoute = [];
    var watchStep = -1;
    var watchTimer = null;
    var watchUntil = 0;
    var watchBroken = {};       // 404 过的素材，别再试
    var watchMeta = {};         // 片段 key → 路线下标，用来定位坏掉的素材
    var lastWatchEnd = 0;
    var lastReadEnd = 0;        // 上次看书结束，用来做「自己想起来翻两页」的冷却
    var watchStopWhy = '';
    var autoWatch = true;       // 她自己也会想起来刷一会儿
    // 她自己想起来刷的「触发率」是随机的：每 15 分钟重掷一次，落在 12%–45%。
    // 固定一个数会显得像定时器，随机一点才像真的想起来。
    var autoWatchRate = 0.22;
    var autoWatchRateAt = 0;
    function rollAutoWatchRate() {
      autoWatchRate = 0.12 + Math.random() * 0.33;
      autoWatchRateAt = Date.now();
    }
    // 一天大概想起几次刷手机：4–8 次，每天重掷。别让她看着像个手机成瘾的。
    var autoWatchQuota = { day: '', left: 0 };
    function autoWatchQuotaLeft() {
      var day = new Date().toDateString();
      if (autoWatchQuota.day !== day) {
        autoWatchQuota.day = day;
        autoWatchQuota.left = 4 + Math.floor(Math.random() * 5);
      }
      return autoWatchQuota.left;
    }
    // 房间 → 覆盖层：她真的开始自己刷了（覆盖层拿着这个去宿主那边拉一条真视频）
    function notifySelfWatch(phase, info) {
      try {
        if (!window.parent || window.parent === window) return;
        var payload = { type: 'cozy-room-self-watch', phase: phase, auto: !!(info && info.auto) };
        if (info && info.spot) payload.spot = String(info.spot);
        if (info && info.why) payload.why = String(info.why);
        window.parent.postMessage(payload, '*');
      } catch (e) { /* 覆盖层不在也不影响房间 */ }
    }

    function makeVideo(src) {
      var v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.src = src;
      v.style.position = 'fixed';
      v.style.left = '-9999px';
      v.style.width = '2px';
      v.style.height = '2px';
      v.style.opacity = '0';
      v.style.pointerEvents = 'none';
      document.body.appendChild(v);
      return v;
    }

    function makeTexture(v) {
      var tex = new T.VideoTexture(v);
      tex.colorSpace = T.SRGBColorSpace;
      tex.minFilter = T.LinearFilter;
      tex.magFilter = T.LinearFilter;
      tex.generateMipmaps = false;
      tex.repeat.set(CROP.w / SRC_W, CROP.h / SRC_H);
      tex.offset.set(CROP.x / SRC_W, 1 - (CROP.y + CROP.h) / SRC_H);
      return tex;
    }

    function registerClip(key, v, cfg) {
      v.loop = !!cfg.loop;
      var clip = {
        video: v,
        texture: makeTexture(v),
        loop: !!cfg.loop,
        next: cfg.next || null,
        where: cfg.where || 'home',
        lying: !!cfg.lying,
      };
      clips[key] = clip;
      v.addEventListener('ended', function () {
        if (current !== key) return;
        if (key === 'think') {
          if (workState !== 'idle') playClip(workClip());
          else finishAction();
          return;
        }
        if (key === 'cheer' || key === 'scared') {
          if (workState !== 'idle') goto(workClip());
          else finishAction();
          return;
        }
        if (isWork(key)) {
          if (workState !== 'idle') goto(workClip());
          else finishAction();
          return;
        }
        if (key === 'look') {
          finishAction();
          return;
        }
        if (clip.next === 'here') {
          playClip('idle');
          return;
        }
        if (clip.next === 'home') {
          sleeping = false;
          finishAction();
          return;
        }
        if (clip.next) goto(clip.next);
      });
    }

    function addClip(key, cfg) {
      var src = data[key];
      if (!src) return;
      registerClip(key, makeVideo(src), cfg);
    }

    function addUrlClip(key, file, cfg) {
      if (clips[key]) return;
      registerClip(key, makeVideo('assets/webm/' + encodeURIComponent(file)), cfg);
    }

    addClip('idle', { loop: true, where: 'home' });
    addClip('wave', { next: 'here', where: 'here' });
    addClip('cheer', { next: 'here', where: 'here' });
    addClip('sleepStart', { where: 'bed', next: 'sleepLoop' });
    addClip('sleepLoop', { loop: true, where: 'bed' });
    addClip('wake', { where: 'bed', next: 'home' });
    addClip('code', { where: 'desk', next: 'home' });
    addClip('think', { where: 'desk', next: 'home' });
    addClip('busy', { where: 'desk', next: 'home' });
    addClip('cat', { where: 'home', next: 'home' });
    addClip('eat', { where: 'home', next: 'home' });
    addClip('stretch', { where: 'home', next: 'home' });
    addClip('bubbles', { where: 'home', next: 'home' });
    addClip('look', { where: 'home', next: 'home' });
    addClip('yawn', { where: 'home', next: 'home' });
    addClip('icecream', { where: 'home', next: 'home' });
    addClip('mirror', { where: 'home', next: 'home' });
    addClip('scared', { where: 'here', next: 'home' });
    addClip('balloon', { where: 'home', next: 'home' });

    function isWork(key) {
      return key === 'code' || key === 'think' || key === 'busy';
    }

    function anchorFor(where) {
      if (where === 'bed') return bed;
      if (where === 'desk') return desk;
      return home;
    }

    function applyPose(where, isLying) {
      pos = where;
      var a = anchorFor(where);
      group.position.set(a.x, a.y || 0, a.z);
      if (isLying) {
        plane.rotation.set(-Math.PI / 2, 0, 0);
        plane.position.set(0, 0, 0);
        plane.scale.set(0.86, 0.86, 1);
        blob.position.set(0, 0.012, 0);
        blob.scale.set(1.15, 0.8, 1);
      } else {
        plane.rotation.set(0, Math.PI / 4, 0);
        plane.position.set(0, PLANE_H / 2 - FOOT_OFFSET, 0);
        plane.scale.set(1, 1, 1);
        blob.position.set(0, 0.02, 0);
        blob.scale.set(0.9, 0.9, 1);
      }
    }

    function playClip(key) {
      var c = clips[key];
      if (!c) return;
      if (key === 'think' || key === 'code' || key === 'busy') energy = Math.max(0, energy - 0.035);
      if (key === 'eat') energy = Math.min(1, energy + 0.2);
      if (key === 'icecream') energy = Math.min(1, energy + 0.12);
      if (key === 'sleepStart' || key === 'sleepLoop') energy = Math.min(1, energy + 0.15);
      current = key;
      var v = c.video;
      // A freshly-switched video draws a black frame until its first data arrives.
      // Keep the old frame (or hide the card) instead of flashing black.
      if (v.readyState < 2) {
        plane.visible = false;
        var applyFrame = function () {
          v.removeEventListener('loadeddata', applyFrame);
          if (current !== key) return;
          plane.material.map = c.texture;
          plane.material.needsUpdate = true;
          plane.visible = true;
        };
        v.addEventListener('loadeddata', applyFrame);
      } else {
        plane.material.map = c.texture;
        plane.material.needsUpdate = true;
        plane.visible = true;
      }
      v.onerror = function () {
        if (current !== key) return;
        // 刷视频路线上缺素材（还没做出来的动作）→ 跳过这一站，别把她甩回发呆
        if (watchOn && watchMeta[key] != null) { watchHandleBroken(key); return; }
        goto('idle');
      };
      v.loop = c.loop;
      try { v.currentTime = 0; } catch (e) { /* not seekable yet */ }
      var p = v.play();
      if (p && p.catch) p.catch(function () {});
    }

    function goto(key) {
      var c = clips[key];
      if (!c) return;
      ambientClock = 0;
      if (c.where === 'here') {
        if (pos === 'bed' && !sleeping) applyPose('home', false);
        playClip(key);
        return;
      }
      if (c.where === pos) {
        playClip(key);
        return;
      }
      pending = key;
      fadeDir = -1;
    }

    function shuffle(list) {
      for (var i = list.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = list[i];
        list[i] = list[j];
        list[j] = t;
      }
      return list;
    }

    function nextAmbientKey() {
      if (!queue.length) {
        queue = shuffle(ambientPool().slice());
        if (queue[0] === lastAmbient && queue.length > 1) {
          var t = queue[0];
          queue[0] = queue[1];
          queue[1] = t;
        }
      }
      lastAmbient = queue.shift();
      return lastAmbient;
    }

    function nextWorkKey() {
      var work = ['code', 'think', 'busy'];
      return work[Math.floor(Math.random() * work.length)];
    }

    // one clip from the whole action library, loaded on demand
    function playLibraryAmbient() {
      if (!extAmbient.length) return null;
      var e = extAmbient[Math.floor(Math.random() * extAmbient.length)];
      if (!e || !e.id || !e.file) return null;
      if (!clips[e.id]) addUrlClip(e.id, e.file, { where: 'here', next: 'home' });
      goto(e.id);
      return e.id;
    }

    function startAmbient() {
      if (extAmbient.length && Math.random() < 0.6) {
        var picked = playLibraryAmbient();
        if (picked) { actionsAtSpot += 1; return; }
      }
      var key = energy < 0.35 && Math.random() < 0.55 ? 'yawn' : nextAmbientKey();
      if (!isWork(key)) {
        actionsAtSpot += 1;
        if (actionsAtSpot >= moveAfter || key === 'look') moveAfterClip = true;
      }
      goto(key);
    }

    function finishAction() {
      if (workState !== 'idle') {
        goto(workClip());
        return;
      }
      if (moveAfterClip) {
        moveAfterClip = false;
        actionsAtSpot = 0;
        moveAfter = 1 + Math.floor(Math.random() * 8);
        moveToNewHome();
        return;
      }
      goto('idle');
    }

    function moveToNewHome() {
      if (nextHome) home = nextHome();
      pending = 'idle';
      fadeDir = -1;
    }

    // ------------------------------------------------------- 刷视频的循环
    function watchUrlOf(file) { return 'assets/webm/' + encodeURIComponent(file); }

    function watchRegister(step, i) {
      var key = 'watch' + i;
      if (clips[key]) return key;
      if (!step || !step.file || watchBroken[step.file]) return null;
      registerClip(key, makeVideo(watchUrlOf(step.file)), {
        where: step.where || 'home',
        lying: !!step.lying,
        loop: true,
      });
      watchMeta[key] = i;
      return key;
    }

    function watchRegisterBridge(step, i) {
      var key = 'watchbridge' + i;
      if (clips[key]) return key;
      if (!step.bridge || watchBroken[step.bridge]) return null;
      registerClip(key, makeVideo(watchUrlOf(step.bridge)), {
        where: step.where || 'home',
        lying: !!step.lying,
        next: 'watch' + i,
      });
      watchMeta[key] = i;
      return key;
    }

    function watchArm(step) {
      clearTimeout(watchTimer);
      var d = Array.isArray(step.dwell) ? step.dwell : [90, 150];
      var lo = Math.max(15, Number(d[0]) || 90);
      var hi = Math.max(lo, Number(d[1]) || lo + 40);
      var ms = (lo + Math.random() * (hi - lo)) * 1000;
      var left = watchUntil - Date.now();
      if (left > 0 && ms > left) ms = Math.max(12000, left);
      watchTimer = setTimeout(function () {
        watchTimer = null;
        if (!watchOn) return;
        watchStep = (watchStep + 1) % watchRoute.length;
        watchEnterStep(0);
      }, Math.max(12000, ms));
    }

    function watchEnterStep(skipped) {
      if (!watchOn) return;
      if (!watchRoute.length) { stopWatchCycle('no-route'); return; }
      if (skipped > watchRoute.length) { stopWatchCycle('all-broken'); return; } // 素材全缺
      var step = watchRoute[watchStep];
      if (!step) { stopWatchCycle('bad-step'); return; }

      // 换地方：地板位置重新挑一个，淡出淡入遮住这一跳
      if (step.where === 'home' && step.move && nextHome) home = nextHome();

      var bridge = watchRegisterBridge(step, watchStep);
      if (bridge) {
        goto(bridge);
        watchArm(step);
        return;
      }
      var key = watchRegister(step, watchStep);
      if (!key) {
        watchStep = (watchStep + 1) % watchRoute.length;
        watchEnterStep(skipped + 1);
        return;
      }
      goto(key);
      watchArm(step);
    }

    function watchHandleBroken(key) {
      var i = watchMeta[key];
      if (typeof i === 'number' && watchRoute[i]) watchBroken[watchRoute[i].file] = true;
      watchStep = (watchStep + 1) % Math.max(1, watchRoute.length);
      watchEnterStep(1);
    }

    function startWatchCycle(opts) {
      opts = opts || {};
      if (watchOn) return false;
      if (sleeping || reading) return false;
      cancelResleep();
      stopWorkCycle();
      watchOn = true;
      watchRoute = Array.isArray(opts.route) && opts.route.length ? opts.route : WATCH_ROUTE;
      watchStep = -1;
      var minMs = Math.max(60000, Number(opts.minMs) || 6 * 60 * 1000);
      var maxMs = Math.min(90 * 60 * 1000, Math.max(minMs, Number(opts.maxMs) || 22 * 60 * 1000));
      watchUntil = Date.now() + maxMs;
      manualUntil = Math.min(watchUntil, Date.now() + minMs);
      moveAfterClip = false;
      actionsAtSpot = 0;
      watchStep = 0;
      watchEnterStep(0);
      notifySelfWatch('start', { auto: !!opts.auto, spot: (watchRoute[0] || {}).label || '' });
      return true;
    }

    function stopWatchCycle(why) {
      if (!watchOn) return false;
      watchStopWhy = why || 'unknown';
      watchOn = false;
      watchStep = -1;
      lastWatchEnd = Date.now();
      notifySelfWatch('end', { why: watchStopWhy });
      clearTimeout(watchTimer);
      watchTimer = null;
      // 刷完了：该睡就睡，该干活就回去敲，别僵在最后一个刷手机姿势上
      if (sleeping || reading) return true;
      if (working) {
        goto(workClip());
        if (!workTimer) startWorkCycle();
        return true;
      }
      goto('idle');
      return true;
    }

    if (nextHome) home = nextHome();
    applyPose('home', false);
    // Resume the sleep that was interrupted by a page refresh (up to 9h).
    try {
      var savedSleep = JSON.parse(localStorage.getItem('cozy-room-sleep') || 'null');
      if (savedSleep && savedSleep.sleeping && Date.now() - (savedSleep.at || 0) < 9 * 60 * 60 * 1000) {
        sleeping = true;
        sleepAt = savedSleep.at || Date.now();
        if (clips.sleepLoop) goto('sleepLoop');
      }
    } catch (e) {}
    function cancelResleep() {
      if (resleepTimer) { clearTimeout(resleepTimer); resleepTimer = null; }
    }

    function scheduleResleep(delay) {
      cancelResleep();
      if (!isNightHour()) return;
      var wait = window.__resleepMs || delay || (120000 + Math.random() * 120000); // 2–4 minutes
      resleepTimer = setTimeout(function () {
        resleepTimer = null;
        if (!isNightHour()) return;
        if (sleeping) return;
        if (working || reading) { scheduleResleep(60000); return; }
        if (Date.now() < manualUntil) { scheduleResleep(30000); return; }
        goSleep(true);
      }, wait);
    }

    function goSleep(direct) {
      cancelResleep();
      stopWatchCycle('sleep');
      if (PR.roomlife && !PR.roomlife.canSleep()) {
        try { PR.roomlife.tidyBed(); } catch (e) {}
      }
      stopWorkCycle();
      sleeping = true;
      sleepAt = Date.now();
      saveSleepState();
      sleepClock = 0;
      // 躺姿素材撤掉了，睡觉就是「原地困 → 睡着循环」这一条链，不再往床垫上贴一张躺着的图。
      goto('sleepStart');
    }

    if (clips.idle && !sleeping) playClip('idle');

    function startReadCycle(ms, opts) {
      if (reading) return false;
      stopWatchCycle('read');
      sleeping = false;
      reading = true;
      readUntil = Date.now() + Math.max(60000, Number(ms) || 5 * 60 * 1000);
      cancelResleep();
      stopWorkCycle();
      goto('readStart');
      // 自己想起来看的：覆盖层拿着这个去宿主那边真读一段（跟刷视频一个套路）
      try {
        if (opts && opts.auto && window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'cozy-room-self-read', phase: 'start', auto: true }, '*');
        }
      } catch (e) { /* 覆盖层不在也不影响看书 */ }
      return true;
    }

    return {
      root: group,
      baseScale: 1,
      isVideo: true,
      play: function (name) {
        if (name === 'sleep') { goSleep(); return; }
        if (name === 'wake') {
          if (!sleeping) return;
          sleeping = false;
          sleepAt = 0;
          sleepClock = 0;
          saveSleepState();
          clearTimeout(windTimer);
          // Woken at night: stay up and play for a few minutes, then go back.
          manualUntil = Math.max(manualUntil, Date.now() + 2000);
          goto('wake');
          scheduleResleep();
          return;
        }
        if (name === 'work') {
          goto(nextWorkKey());
          return;
        }
        if (clips[name]) goto(name);
      },
      setWorkState: function (st) {
        if (Date.now() < manualUntil) return;
        if (reading) return;
        // 正在刷视频：状态记下来，但不打断她——看视频时显示器上的「干活」只是后台事实。
        // 刷完（stopWatchCycle）如果还在干活，自己会接着敲。
        if (watchOn) {
          workState = st || 'idle';
          working = workState !== 'idle';
          return;
        }
        cancelResleep();
        // A relaxed cycle of work poses instead of one frozen loop.
        if (st === 'success' || st === 'error') stopWorkCycle();
        if (!st || st === 'idle') stopWorkCycle();
        // Night window (23:00-08:00): asleep is sacred, work waits.
        // Daytime: work wakes her up and she goes to the desk.
        if (sleeping) {
          var h = isNightHour();
          if (h) return;
          // An idle status ping must never wake a nap; only real work does.
          if (!st || st === 'idle') return;
          workState = st || 'idle';
          working = workState !== 'idle';
          sleeping = false;
          sleepAt = 0;
          sleepClock = 0;
          saveSleepState();
          goto('wake');
          return;
        }
        st = st || 'idle';
        workState = st;
        working = st !== 'idle';
        if (!working) {
          stopWorkCycle();
          if (isWork(current) || current === 'cheer' || current === 'scared') finishAction();
          return;
        }
        if (st === 'success' || st === 'error') {
          stopWorkCycle();
          goto(workClip());
          return;
        }
        if (!workTimer) startWorkCycle();
      },
      setWorking: function (on) {
        this.setWorkState(on ? 'working' : 'idle');
      },
      // Layout changed (furniture placed / moved / removed): re-seat anchors.
      // If she is at the desk, move her to the new anchor immediately so that
      // "working" never keeps her standing on the old spot.
      setAnchors: function (opts) {
        opts = opts || {};
        if (opts.home) home = { x: opts.home.x, z: opts.home.z, y: opts.home.y || 0 };
        if (opts.bed) bed = { x: opts.bed.x, z: opts.bed.z, y: opts.bed.y || 0 };
        if (opts.desk) desk = { x: opts.desk.x, z: opts.desk.z, y: opts.desk.y || 0 };
        if (pos === 'desk') {
          pending = null;
          fadeDir = 0;
          fade = 1;
          plane.material.opacity = 1;
          applyPose('desk', false);
          if (workState !== 'idle') playClip(workClip());
          else goto('idle');
        } else if (pos === 'bed') {
          applyPose('bed', !!sleeping);
          if (sleeping && clips.sleepLoop) playClip('sleepLoop');
        }
        return true;
      },
      registerClip: function (key, file, opts) {
        addUrlClip(key, file, opts || {});
        return true;
      },
      startRead: function () {
        return startReadCycle(30 * 60 * 1000);
      },
      stopRead: function () {
        if (!reading) return false;
        reading = false;
        readUntil = 0;
        lastReadEnd = Date.now();
        goto('readEnd');
        return true;
      },
      isReading: function () { return !!reading; },
      isWorking: function () { return !!working; },
      stopWorkCycle: function () { stopWorkCycle(); working = false; workState = 'idle'; return true; },
      // 被叫醒（说话 / 点她）：连持久化的睡觉状态一起清掉，别过一会儿又倒回去
      wake: function () {
        cancelResleep();
        if (!sleeping) return false;
        sleeping = false;
        sleepAt = 0;
        sleepClock = 0;
        saveSleepState();
        clearTimeout(windTimer);
        goto('wake');
        return true;
      },
      // 有人跟她说话：先把手上/床上的事停下，别把人晾在那儿（ta 报过：一说话她就跑去看书）
      pauseAutonomy: function (ms) {
        var until = Date.now() + Math.max(0, Number(ms) || 60000);
        if (until > manualUntil) manualUntil = until;
        cancelResleep();
        return manualUntil;
      },
      // 刷视频：位置 + 姿势按路线轮播（躺在床上刷累了就坐起来，或者换个地方）
      startWatchCycle: function (opts) { return startWatchCycle(opts); },
      stopWatchCycle: function () { return stopWatchCycle(); },
      isWatching: function () { return !!watchOn; },
      getWatchSpot: function () {
        var s = watchRoute[watchStep];
        return watchOn && s ? (s.label || '') : '';
      },
      setWatchRoute: function (list) {
        if (!Array.isArray(list) || !list.length) return false;
        WATCH_ROUTE = list.slice();
        return true;
      },
      setAutoWatch: function (on) { autoWatch = !!on; return autoWatch; },
      getWatchDebug: function () {
        var c = clips[current];
        return {
          on: !!watchOn,
          why: watchStopWhy,
          step: watchStep,
          spot: (watchRoute[watchStep] || {}).label || '',
          route: watchRoute.length,
          until: watchUntil,
          autoRate: Math.round(autoWatchRate * 100),
          broken: Object.keys(watchBroken),
          // 排查用：淡入淡出停在哪儿、正在放的是哪一段、素材有没有读进来
          current: current,
          pos: pos,
          fade: fadeDir,
          pending: pending,
          ready: c && c.video ? c.video.readyState : -1,
          err: c && c.video ? !!c.video.error : false,
          // 场里到底画在哪儿（排查「状态说在床上、画面里人在书桌」这类错位）
          visible: plane.visible,
          groupPos: [Number(group.position.x.toFixed(2)), Number(group.position.y.toFixed(2)), Number(group.position.z.toFixed(2))],
          planeRotY: Number(plane.rotation.y.toFixed(3)),
          opacity: Number(plane.material.opacity.toFixed(2)),
          mapIsCurrent: !!(c && plane.material.map === c.texture),
        };
      },
      // Test hooks (E04): the 30-minute cap lives in a closure otherwise, so the
      // acceptance suite could not verify it without waiting half an hour.
      getReadUntil: function () { return readUntil || 0; },
      debugSetReadUntil: function (ms) {
        readUntil = Date.now() + Math.max(0, Number(ms) || 0);
        return readUntil;
      },
      // Brought back from the desktop: wake up, play a while, then sleep again.
      returnedToRoom: function () {
        cancelResleep();
        if (sleeping) {
          sleeping = false;
          sleepAt = 0;
          sleepClock = 0;
          saveSleepState();
          clearTimeout(windTimer);
          if (clips.wake) goto('wake');
        }
        if (isNightHour()) scheduleResleep();
      },
      setAmbientPool: function (list) {
        extAmbient = Array.isArray(list) ? list.slice() : [];
        return extAmbient.length;
      },
      playRandomLibrary: function () { return playLibraryAmbient(); },
      getClip: function () { return current; },
      isSleeping: function () { return !!sleeping; },
      getPos: function () { return pos; },
      playExtra: function (id) {
        var lib = PR.actionLibrary || [];
        var item = null;
        for (var i = 0; i < lib.length; i++) {
          if (lib[i].id === id) {
            item = lib[i];
            break;
          }
        }
        if (!item) return false;
        cancelResleep();
        manualUntil = Date.now() + 30000;
        sleeping = false;
        workState = 'idle';
        working = false;
        stopWorkCycle();
        // 站姿/坐姿素材不能摆在床垫上（会像贴纸浮在上面）：先回地面点位。
        if (pos === 'bed') applyPose('home', false);
        clearTimeout(windTimer);
        if (!clips[id]) addUrlClip(id, item.file, { where: 'here', next: 'home' });
        goto(id);
        return true;
      },
      nudge: function () {
        if (!sleeping) return false;
        if (!clips['点击回应-傲娇生气']) {
          addUrlClip('点击回应-傲娇生气', '点击回应-傲娇生气.webm', { where: 'bed', next: 'sleepLoop' });
        }
        goto('点击回应-傲娇生气');
        return true;
      },
      restartLife: function () {
        var prev = current;
        manualUntil = 0;
        pending = null;
        fadeDir = 0;
        sleeping = false;
        workState = 'idle';
        working = false;
        moveAfterClip = false;
        actionsAtSpot = 0;
        moveAfter = 1 + Math.floor(Math.random() * 8);
        if (nextHome) home = nextHome();
        applyPose('home', false);
        // Resume the sleep that was interrupted by a page refresh (up to 9h).
    try {
      var savedSleep = JSON.parse(localStorage.getItem('cozy-room-sleep') || 'null');
      if (savedSleep && savedSleep.sleeping && Date.now() - (savedSleep.at || 0) < 9 * 60 * 60 * 1000) {
        sleeping = true;
        sleepAt = savedSleep.at || Date.now();
        if (clips.sleepLoop) goto('sleepLoop');
      }
    } catch (e) {}
    if (clips.idle && !sleeping) playClip('idle');
        ambientClock = 0;
        startAmbient();
        var guard = 0;
        while (current === prev && guard < 4) {
          var alt = nextAmbientKey();
          goto(alt);
          guard += 1;
        }
      },
      setPace: function (p) {
        paceScale = p === 'quiet' ? 1.7 : p === 'lively' ? 0.55 : 1;
        ambientWait = (12 + Math.random() * 10) * paceScale;
      },
      getEnergy: function () { return energy; },
      getPhase: function () { return phase; },
      command: function (name, x, z) {
        manualUntil = Date.now() + 30000;
        if (name === 'go' && typeof x === 'number') {
          home = { x: x, z: z, y: 0 };
          sleeping = false;
          working = false;
          goto('idle');
          return true;
        }
        if (name === 'stop') {
          sleeping = false;
          working = false;
          goto('idle');
          return true;
        }
        if (name === 'sleep') {
          stopWorkCycle();
          sleeping = true;
          sleepClock = 0;
          goto('sleepStart');
          return true;
        }
        if (name === 'wake') {
          sleeping = false;
          goto('wake');
          return true;
        }
        if (clips[name]) {
          sleeping = false;
          goto(name);
          return true;
        }
        return false;
      },
      face: function () {},
      update: function (dt) {
        var ph = phaseOf(new Date().getHours());
        if (ph !== phase) {
          phase = ph;
          if (ph !== lastPhase) {
            lastPhase = ph;
            queue = [];
          }
        }
        if (fadeDir !== 0) {
          fade += fadeDir * (dt / 0.22);
          if (fade <= 0) {
            fade = 0;
            if (pending) {
              var c = clips[pending];
              applyPose(c.where, c.lying);
              playClip(pending);
              pending = null;
            }
            fadeDir = 1;
          } else if (fade >= 1) {
            fade = 1;
            fadeDir = 0;
          }
          plane.material.opacity = fade;
          blob.material.opacity = fade * 0.9;
        }

        // 她可以被点醒（点击 / 召回），但也得自己起床：
        // 夜里最多睡 9 小时；白天（08–23）只要睡了 75 分钟以上就一定醒。
        // 没有这条的话，凌晨三点睡着的人上午十点还趴在床上，
        // 一整天所有自主行为（看书 / 刷视频 / 家务）全被 sleeping 一票否决。
        if (sleeping && sleepAt) {
          var sleptMs = Date.now() - sleepAt;
          var sleepCap = isNightHour() ? 9 * 60 * 60 * 1000 : 75 * 60 * 1000;
          if (sleptMs > sleepCap) {
            sleeping = false;
            sleepAt = 0;
            sleepClock = 0;
            saveSleepState();
            goto('wake');
          }
        }

        if (reading && readUntil && Date.now() > readUntil) {
          reading = false;
          readUntil = 0;
          lastReadEnd = Date.now();
          if (clips.readEnd) goto('readEnd');
        }

        // 刷视频：到点收工；万一某站的片子把状态带回 idle，就接着下一站
        if (watchOn) {
          if (Date.now() > watchUntil) {
            stopWatchCycle('timeout');
          } else if (!pending && fadeDir === 0 && current === 'idle' && !sleeping) {
            watchStep = (watchStep + 1) % Math.max(1, watchRoute.length);
            watchEnterStep(1);
          }
        }

        if (!watchOn && !pending && fadeDir === 0 && current === 'idle' && !sleeping && !reading && !working && Date.now() > manualUntil) {
          ambientClock += dt;
          if (ambientClock > ambientWait) {
            ambientClock = 0;
            ambientWait = (8 + Math.random() * 8) * paceScale;
            // 她也需要自己想起来刷会儿视频 / 翻两页书，不是只有被派活时才看。
            if (Date.now() - autoWatchRateAt > 15 * 60 * 1000) rollAutoWatchRate();
            if (autoWatch && autoWatchQuotaLeft() > 0 && Date.now() - lastWatchEnd > 8 * 60 * 1000 && Math.random() < autoWatchRate) {
              if (startWatchCycle({ auto: true, minMs: 120000, maxMs: 300000 })) autoWatchQuota.left -= 1;
              else startAmbient();
            } else if (Date.now() - lastReadEnd > 10 * 60 * 1000 && Date.now() - lastWatchEnd > 3 * 60 * 1000 && Math.random() < 0.18) {
              // 看书 3–9 分钟，自己挑的时候比被安排的时候短
              startReadCycle((3 + Math.random() * 6) * 60 * 1000, { auto: true });
            } else {
              startAmbient();
            }
          }
        }
      },
    };
  };
})();








