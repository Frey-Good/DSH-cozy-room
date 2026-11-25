/* Purple Room — renderer, isometric camera, room shell, lighting, dust. */
(function () {
  'use strict';
  var T = THREE;
  var PR = window.PR;
  var R = PR.ROOM;
  var WIN = PR.WIN;
  var C = PR.C;

  var canvas = document.getElementById('scene');
  var stage = document.getElementById('stage');

  var renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setClearAlpha(0);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;

  var scene = new T.Scene();

  var camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 160);
  var target = new T.Vector3(R.w * 0.5, 1.5, R.d * 0.5);
  camera.position.set(target.x + 22, target.y + 21, target.z + 22);
  camera.lookAt(target);

  var wallMeshes = [];

  function addWall(w, h, d, x, y, z, tag, mat) {
    var m = new T.Mesh(new T.BoxGeometry(w, h, d), mat || PR.wallMat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.wall = tag;
    scene.add(m);
    wallMeshes.push(m);
    return m;
  }

  // ---------------------------------------------------------------- room shell
  var slab = new T.Mesh(
    new T.BoxGeometry(R.w + 0.5, R.floorT, R.d + 0.5),
    PR.mat(C.slab, { rough: 0.95 })
  );
  slab.position.set(R.w / 2, -R.floorT / 2, R.d / 2);
  slab.receiveShadow = true;
  slab.castShadow = true;
  scene.add(slab);

  var floor = new T.Mesh(new T.PlaneGeometry(R.w, R.d), PR.floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(R.w / 2, 0.002, R.d / 2);
  floor.receiveShadow = true;
  scene.add(floor);

  // north wall (z = 0), with a window opening
  addWall(WIN.x1 + 0.26, R.wallH, R.wallT, (WIN.x1 - 0.26) / 2, R.wallH / 2, -R.wallT / 2, 'north');
  addWall(R.w + 0.26 - WIN.x2, R.wallH, R.wallT, (WIN.x2 + R.w + 0.26) / 2, R.wallH / 2, -R.wallT / 2, 'north');
  addWall(WIN.x2 - WIN.x1, WIN.y1, R.wallT, (WIN.x1 + WIN.x2) / 2, WIN.y1 / 2, -R.wallT / 2, 'north');
  addWall(WIN.x2 - WIN.x1, R.wallH - WIN.y2, R.wallT, (WIN.x1 + WIN.x2) / 2, (R.wallH + WIN.y2) / 2, -R.wallT / 2, 'north');
  // mullions
  addWall(0.06, WIN.y2 - WIN.y1, R.wallT, (WIN.x1 + WIN.x2) / 2, (WIN.y1 + WIN.y2) / 2, -R.wallT / 2, 'north');
  addWall(WIN.x2 - WIN.x1, 0.06, R.wallT, (WIN.x1 + WIN.x2) / 2, (WIN.y1 + WIN.y2) / 2, -R.wallT / 2, 'north');

  // west wall (x = 0)
  addWall(R.wallT, R.wallH, R.d + 0.26, -R.wallT / 2, R.wallH / 2, R.d / 2, 'west');

  // wall caps + baseboards
  function capAlongX(z) {
    var m = PR.box(R.w + 0.52, 0.055, R.wallT + 0.02, C.trim, { rough: 1 });
    m.position.set(R.w / 2, R.wallH + 0.0275, z);
    m.castShadow = false;
    scene.add(m);
  }
  function capAlongZ(x) {
    var m = PR.box(R.wallT + 0.02, 0.055, R.d + 0.52, C.trim, { rough: 1 });
    m.position.set(x, R.wallH + 0.0275, R.d / 2);
    m.castShadow = false;
    scene.add(m);
  }
  capAlongX(-R.wallT / 2);
  capAlongZ(-R.wallT / 2);

  var baseN = PR.box(R.w, 0.17, 0.05, C.trim);
  baseN.position.set(R.w / 2, 0.085, 0.026);
  baseN.castShadow = false;
  scene.add(baseN);
  var baseW = PR.box(0.05, 0.17, R.d, C.trim);
  baseW.position.set(0.026, 0.085, R.d / 2);
  baseW.castShadow = false;
  scene.add(baseW);

  // window trim + sill
  function trimBox(w, h, d, x, y, z) {
    var m = PR.box(w, h, d, C.trim, { rough: 0.95 });
    m.position.set(x, y, z);
    m.castShadow = false;
    scene.add(m);
    return m;
  }
  trimBox(0.09, WIN.y2 - WIN.y1 + 0.2, 0.07, WIN.x1 - 0.04, (WIN.y1 + WIN.y2) / 2, 0.028);
  trimBox(0.09, WIN.y2 - WIN.y1 + 0.2, 0.07, WIN.x2 + 0.04, (WIN.y1 + WIN.y2) / 2, 0.028);
  trimBox(WIN.x2 - WIN.x1 + 0.18, 0.09, 0.07, (WIN.x1 + WIN.x2) / 2, WIN.y2 + 0.04, 0.028);
  trimBox(WIN.x2 - WIN.x1 + 0.34, 0.09, 0.2, (WIN.x1 + WIN.x2) / 2, WIN.y1 - 0.045, 0.075);

  // ------------------------------------------------------------ 窗外风景
  // 一块 canvas 天空，按当前时辰重画：深夜 / 黎明 / 上午 / 正午 / 下午 / 黄昏 / 蓝调 / 夜里。
  // 全部用 canvas 画，不加载任何素材（ta 说过不再调用生图接口）。
  var SKY_W = 384;
  var SKY_H = 300;
  var viewCanvas = document.createElement('canvas');
  viewCanvas.width = SKY_W;
  viewCanvas.height = SKY_H;
  var viewCtx = viewCanvas.getContext('2d');
  var viewTex = new T.CanvasTexture(viewCanvas);
  viewTex.colorSpace = T.SRGBColorSpace;
  var skyKey = '';
  var skyClock = 0;
  var skyHourOverride = -1;

  // 关键帧：hour → 那一刻的天色。除 h 外每一项都在相邻两帧之间插值，
  // 所以天是一点点变的，不是啪一下换张图。
  var SKY_KEYS = [
    { h: 0,    top: '#0b1430', mid: '#14234a', low: '#273a63', far: '#0a1424', near: '#070f1a', cloudC: '#43506e', sun: 0,    moon: 1,    star: 0.95, cloud: 0.10, town: 0.9 },
    { h: 4.6,  top: '#122048', mid: '#22335f', low: '#4a4a6f', far: '#111c2c', near: '#0b1522', cloudC: '#5a5d7d', sun: 0,    moon: 0.55, star: 0.6,  cloud: 0.16, town: 0.55 },
    { h: 5.6,  top: '#6b6aa0', mid: '#b57a92', low: '#f0a179', far: '#3c4152', near: '#2a3038', cloudC: '#ffc2a8', sun: 0.55, moon: 0,    star: 0.12, cloud: 0.4,  town: 0.18 },
    { h: 6.6,  top: '#8fbde8', mid: '#d8c3c6', low: '#ffd9ae', far: '#5f7268', near: '#48584f', cloudC: '#fff0e2', sun: 1,    moon: 0,    star: 0,    cloud: 0.55, town: 0 },
    { h: 9,    top: '#7fc4f2', mid: '#b6e1fa', low: '#e8f5ff', far: '#93b79a', near: '#7aa587', cloudC: '#ffffff', sun: 1,    moon: 0,    star: 0,    cloud: 0.75, town: 0 },
    { h: 12,   top: '#6fbdf0', mid: '#a9dcfa', low: '#eaf7ff', far: '#9cc0a4', near: '#7ea98b', cloudC: '#ffffff', sun: 1,    moon: 0,    star: 0,    cloud: 0.8,  town: 0 },
    { h: 15.5, top: '#7cbcee', mid: '#bcdff5', low: '#f2f2e6', far: '#95b292', near: '#7a9c80', cloudC: '#fffdf4', sun: 0.95, moon: 0,    star: 0,    cloud: 0.7,  town: 0 },
    { h: 17.4, top: '#8fa9d8', mid: '#e0a48a', low: '#ffcf9a', far: '#6d6a6a', near: '#544f4a', cloudC: '#ffd0b0', sun: 1,    moon: 0,    star: 0,    cloud: 0.6,  town: 0 },
    { h: 18.6, top: '#5b5f96', mid: '#b96f8b', low: '#f3966c', far: '#3e3a4a', near: '#2c2833', cloudC: '#ffb9a0', sun: 0.85, moon: 0.15, star: 0.12, cloud: 0.45, town: 0.35 },
    { h: 19.8, top: '#2a3468', mid: '#4d4a7e', low: '#9c5f74', far: '#1d2334', near: '#141926', cloudC: '#7d6a86', sun: 0.12, moon: 0.7,  star: 0.4,  cloud: 0.25, town: 0.75 },
    { h: 21.2, top: '#141f42', mid: '#1e2b52', low: '#333f68', far: '#101a2a', near: '#0a121e', cloudC: '#485472', sun: 0,    moon: 1,    star: 0.75, cloud: 0.14, town: 0.85 },
    { h: 24,   top: '#0b1430', mid: '#14234a', low: '#273a63', far: '#0a1424', near: '#070f1a', cloudC: '#43506e', sun: 0,    moon: 1,    star: 0.95, cloud: 0.10, town: 0.9 },
  ];

  function hexToRgb(hex) {
    var v = parseInt(String(hex).slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function mixC(a, b, t) {
    var A = hexToRgb(a);
    var B = hexToRgb(b);
    return 'rgb(' + Math.round(lerp(A[0], B[0], t)) + ',' + Math.round(lerp(A[1], B[1], t)) + ',' + Math.round(lerp(A[2], B[2], t)) + ')';
  }

  // 星星 / 灯火的位置固定（用固定种子），否则每十分钟重画一次会重新抖一遍
  var SKY_STARS = (function () {
    var out = [];
    var seed = 20261123;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
    for (var i = 0; i < 46; i++) {
      out.push({ x: rnd() * SKY_W, y: rnd() * SKY_H * 0.6, r: 0.5 + rnd() * 1.0, a: 0.3 + rnd() * 0.7 });
    }
    return out;
  })();
  var SKY_LIGHTS = (function () {
    var out = [];
    var seed = 777001;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
    for (var i = 0; i < 18; i++) {
      out.push({ x: 10 + rnd() * (SKY_W - 20), y: SKY_H * (0.735 + rnd() * 0.03), r: 0.9 + rnd() * 1.2 });
    }
    return out;
  })();

  function skyAt(hour) {
    for (var i = 0; i < SKY_KEYS.length - 1; i++) {
      var a = SKY_KEYS[i];
      var b = SKY_KEYS[i + 1];
      if (hour >= a.h && hour <= b.h) {
        var t = (hour - a.h) / ((b.h - a.h) || 1);
        return {
          top: mixC(a.top, b.top, t), mid: mixC(a.mid, b.mid, t), low: mixC(a.low, b.low, t),
          far: mixC(a.far, b.far, t), near: mixC(a.near, b.near, t), cloudC: mixC(a.cloudC, b.cloudC, t),
          sun: lerp(a.sun, b.sun, t), moon: lerp(a.moon, b.moon, t),
          star: lerp(a.star, b.star, t), cloud: lerp(a.cloud, b.cloud, t), town: lerp(a.town, b.town, t),
        };
      }
    }
    var k = SKY_KEYS[SKY_KEYS.length - 1];
    return { top: k.top, mid: k.mid, low: k.low, far: k.far, near: k.near, cloudC: k.cloudC, sun: k.sun, moon: k.moon, star: k.star, cloud: k.cloud, town: k.town };
  }

  function sunPos(hour) {
    var f = Math.max(0, Math.min(1, (hour - 5.4) / (19.4 - 5.4)));
    return { x: SKY_W * (0.12 + 0.76 * f), y: SKY_H * (0.63 - Math.sin(Math.PI * f) * 0.43) };
  }
  function moonPos(hour) {
    var f = Math.max(0, Math.min(1, ((hour + 24 - 19) % 24) / 10));
    return { x: SKY_W * (0.18 + 0.64 * f), y: SKY_H * (0.57 - Math.sin(Math.PI * f) * 0.36) };
  }

  function drawSky(hour) {
    var k = skyAt(hour);
    var ctx = viewCtx;
    ctx.clearRect(0, 0, SKY_W, SKY_H);
    var g = ctx.createLinearGradient(0, 0, 0, SKY_H);
    g.addColorStop(0, k.top);
    g.addColorStop(0.55, k.mid);
    g.addColorStop(1, k.low);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, SKY_W, SKY_H);

    // 星星
    if (k.star > 0.02) {
      for (var i = 0; i < SKY_STARS.length; i++) {
        var s = SKY_STARS[i];
        ctx.globalAlpha = Math.max(0, Math.min(1, k.star * s.a));
        ctx.fillStyle = '#fdfdff';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 太阳
    if (k.sun > 0.02) {
      var sp = sunPos(hour);
      ctx.globalAlpha = k.sun;
      var sg = ctx.createRadialGradient(sp.x, sp.y, 4, sp.x, sp.y, 78);
      sg.addColorStop(0, 'rgba(255,244,206,0.95)');
      sg.addColorStop(0.35, 'rgba(255,222,160,0.42)');
      sg.addColorStop(1, 'rgba(255,210,150,0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 78, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff6d2';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 月亮（带一点环形山的斑点）
    if (k.moon > 0.02) {
      var mp = moonPos(hour);
      ctx.globalAlpha = k.moon;
      var mg = ctx.createRadialGradient(mp.x, mp.y, 3, mp.x, mp.y, 62);
      mg.addColorStop(0, 'rgba(226,234,255,0.55)');
      mg.addColorStop(1, 'rgba(226,234,255,0)');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f2f5ff';
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(206,214,238,0.75)';
      [[-4, -3, 3.2], [3, 2, 2.4], [-1, 5, 1.8]].forEach(function (c) {
        ctx.beginPath();
        ctx.arc(mp.x + c[0], mp.y + c[1], c[2], 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    }

    // 云：白天白、黄昏粉、夜里是暗灰蓝
    if (k.cloud > 0.02) {
      ctx.globalAlpha = Math.max(0, Math.min(1, k.cloud));
      ctx.fillStyle = k.cloudC;
      [[0.16, 0.26, 34], [0.34, 0.2, 22], [0.52, 0.33, 26], [0.78, 0.36, 30]].forEach(function (c) {
        var cx = c[0] * SKY_W;
        var cy = c[1] * SKY_H;
        var r = c[2];
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.55, 0, Math.PI * 2);
        ctx.arc(cx + r * 0.55, cy + 4, r * 0.45, 0, Math.PI * 2);
        ctx.arc(cx - r * 0.55, cy + 5, r * 0.4, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    }

    // 远处山脊上的灯火（入夜才亮）
    if (k.town > 0.02) {
      ctx.globalAlpha = Math.max(0, Math.min(1, k.town * 0.9));
      ctx.fillStyle = '#ffd79a';
      for (var L = 0; L < SKY_LIGHTS.length; L++) {
        var lt = SKY_LIGHTS[L];
        ctx.beginPath();
        ctx.arc(lt.x, lt.y, lt.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 两层山：远山沉默一些，近山压在最下面
    ctx.fillStyle = k.far;
    ctx.beginPath();
    ctx.moveTo(0, SKY_H);
    ctx.lineTo(0, SKY_H * 0.8);
    ctx.lineTo(SKY_W * 0.2, SKY_H * 0.69);
    ctx.lineTo(SKY_W * 0.4, SKY_H * 0.81);
    ctx.lineTo(SKY_W * 0.58, SKY_H * 0.71);
    ctx.lineTo(SKY_W * 0.78, SKY_H * 0.83);
    ctx.lineTo(SKY_W, SKY_H * 0.75);
    ctx.lineTo(SKY_W, SKY_H);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = k.near;
    ctx.beginPath();
    ctx.moveTo(0, SKY_H);
    ctx.lineTo(0, SKY_H * 0.93);
    ctx.lineTo(SKY_W * 0.22, SKY_H * 0.86);
    ctx.lineTo(SKY_W * 0.48, SKY_H * 0.94);
    ctx.lineTo(SKY_W * 0.7, SKY_H * 0.87);
    ctx.lineTo(SKY_W, SKY_H * 0.92);
    ctx.lineTo(SKY_W, SKY_H);
    ctx.closePath();
    ctx.fill();

    viewTex.needsUpdate = true;
  }

  function skyHourNow() {
    if (skyHourOverride >= 0) return skyHourOverride;
    // 和房间其它地方共用一个「假装现在几点」的测试开关
    if (typeof window.__COZY_HOUR === 'number') return window.__COZY_HOUR;
    var d = new Date();
    return d.getHours() + d.getMinutes() / 60;
  }

  // 每十分钟一档；手动点了「夜晚 / 白天」按钮时窗外也跟着切，
  // 不然下午三点点夜晚，屋里黑了窗外还是大太阳。
  function updateSky(force) {
    var explicit = skyHourOverride >= 0 || typeof window.__COZY_HOUR === 'number';
    var h = skyHourNow();
    var dark = nightTarget > 0.5;
    if (!explicit) {
      if (dark && !(h >= 19.4 || h < 5.6)) h = 22;
      else if (!dark && (h >= 19.4 || h < 5.6)) h = 12;
    }
    var key = Math.round(h * 6) + '|' + (dark ? 1 : 0);
    if (!force && key === skyKey) return false;
    skyKey = key;
    drawSky(h);
    return true;
  }

  var viewMat = new T.MeshBasicMaterial({ map: viewTex });
  var viewPlane = new T.Mesh(new T.PlaneGeometry(3.0, 2.4), viewMat);
  viewPlane.position.set((WIN.x1 + WIN.x2) / 2, (WIN.y1 + WIN.y2) / 2, -0.4);
  scene.add(viewPlane);
  updateSky(true);

  // curtains
  function curtain(x, flip) {
    var g = new T.Group();
    var wide = 0.42;
    PR.put(g, PR.box(wide, 3.5, 0.1, C.plum), 0, 1.75, 0);
    for (var i = 0; i < 3; i++) {
      PR.put(g, PR.box(0.06, 3.44, 0.03, i % 2 ? C.plumLight : 0x4a2f40), -wide / 2 + 0.09 + i * 0.12, 1.75, 0.06);
    }
    g.position.set(x, 0.3, 0.15);
    g.rotation.y = flip ? -0.06 : 0.06;
    g.traverse(function (o) {
      if (o.isMesh) o.castShadow = true;
    });
    scene.add(g);
  }
  curtain(WIN.x1 - 0.18, false);
  curtain(WIN.x2 + 0.18, true);

  var rod = PR.cyl(0.03, 0.03, WIN.x2 - WIN.x1 + 1.0, 8, 0x3d2c3b);
  rod.rotation.z = Math.PI / 2;
  rod.position.set((WIN.x1 + WIN.x2) / 2, 3.95, 0.15);
  rod.castShadow = false;
  scene.add(rod);

  // ------------------------------------------------------------------ lights
  var hemi = new T.HemisphereLight(0xfff4e4, 0xc0b6d8, 0.42);
  scene.add(hemi);

  var key = new T.DirectionalLight(0xffd9a0, 1.5);
  key.position.set(3.4, 7.2, -7.5);
  key.target.position.set(5.6, 0, 2.8);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -9;
  key.shadow.camera.right = 9;
  key.shadow.camera.top = 9;
  key.shadow.camera.bottom = -9;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 45;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  scene.add(key.target);

  var fill = new T.DirectionalLight(0xb6d0ff, 0.32);
  fill.position.set(-8, 5, 12);
  scene.add(fill);

  var front = new T.DirectionalLight(0xfff0e0, 0.18);
  front.position.set(26, 18, 30);
  front.target.position.set(R.w / 2, 1.1, R.d / 2);
  scene.add(front);
  scene.add(front.target);

  var windowLight = new T.PointLight(0xffd9a8, 2.2, 9, 2);
  windowLight.position.set((WIN.x1 + WIN.x2) / 2, 2.2, 0.5);
  scene.add(windowLight);

  // ------------------------------------------------------------------- dust
  var DUST = 55;
  var dustPos = new Float32Array(DUST * 3);
  var dustSpeed = new Float32Array(DUST);
  for (var i = 0; i < DUST; i++) {
    dustPos[i * 3] = 0.4 + Math.random() * (R.w - 0.8);
    dustPos[i * 3 + 1] = 0.2 + Math.random() * 3.6;
    dustPos[i * 3 + 2] = 0.4 + Math.random() * (R.d - 0.8);
    dustSpeed[i] = 0.05 + Math.random() * 0.12;
  }
  var dustGeo = new T.BufferGeometry();
  dustGeo.setAttribute('position', new T.BufferAttribute(dustPos, 3));
  var dustMat = new T.PointsMaterial({
    color: 0xfff4dc,
    size: 0.042,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    blending: T.AdditiveBlending,
    sizeAttenuation: true,
  });
  var dust = new T.Points(dustGeo, dustMat);
  scene.add(dust);

  var winGlow = new T.Sprite(new T.SpriteMaterial({
    map: PR.tex.glow,
    color: 0xffb877,
    transparent: true,
    opacity: 0.3,
    blending: T.AdditiveBlending,
    depthWrite: false,
  }));
  winGlow.scale.set(3.8, 3.2, 1);
  winGlow.position.set((WIN.x1 + WIN.x2) / 2, 2.1, -0.6);
  scene.add(winGlow);

  // ------------------------------------------------------------ day / night
  var MODES = {
    day: {
      hemiSky: 0xfff4e4,
      hemiGround: 0xc0b6d8,
      hemiI: 0.42,
      keyColor: 0xffe2b0,
      keyI: 1.5,
      fillI: 0.32,
      bg: 0xfff4ec,
      viewTint: 0xffffff,
      windowLight: 2.2,
      windowColor: 0xffd9a8,
      glowColor: 0xffb877,
      dust: 0.38,
      glow: 0.3,
    },
    night: {
      hemiSky: 0x5b4d80,
      hemiGround: 0x120e18,
      hemiI: 0.22,
      keyColor: 0x8fa8ff,
      keyI: 0.5,
      fillI: 0.14,
      bg: 0x5a4666,
      // 窗外风景现在由 canvas 自己画昼夜，这层只留一点点冷色，不要把它压暗
      viewTint: 0xeef2ff,
      windowLight: 1.1,
      windowColor: 0x9db4ff,
      glowColor: 0xa8bcff,
      dust: 0.24,
      glow: 0.5,
    },
  };

  var nightT = 0; // 0 = day, 1 = night
  var nightTarget = 0;
  var lamps = [];
  var dayColor = new T.Color(MODES.day.keyColor);
  var nightColor = new T.Color(MODES.night.keyColor);
  var dayHemi = new T.Color(MODES.day.hemiSky);
  var nightHemi = new T.Color(MODES.night.hemiSky);
  var dayBg = new T.Color(MODES.day.bg);
  var nightBg = new T.Color(MODES.night.bg);
  var dayTint = new T.Color(MODES.day.viewTint);
  var nightTint = new T.Color(MODES.night.viewTint);
  var dayWinC = new T.Color(MODES.day.windowColor);
  var nightWinC = new T.Color(MODES.night.windowColor);
  var dayGlowC = new T.Color(MODES.day.glowColor);
  var nightGlowC = new T.Color(MODES.night.glowColor);

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function updateModes(dt) {
    if (nightT !== nightTarget) {
      var step = dt * 1.6;
      nightT = nightT < nightTarget ? Math.min(nightTarget, nightT + step) : Math.max(nightTarget, nightT - step);
    }
    var t = nightT;
    key.color.copy(dayColor).lerp(nightColor, t);
    key.intensity = lerp(MODES.day.keyI, MODES.night.keyI, t) * weatherLight;
    hemi.color.copy(dayHemi).lerp(nightHemi, t);
    hemi.intensity = lerp(MODES.day.hemiI, MODES.night.hemiI, t) * weatherLight;
    fill.intensity = lerp(MODES.day.fillI, MODES.night.fillI, t) * (0.7 + weatherLight * 0.3);
    viewMat.color.copy(dayTint).lerp(nightTint, t).multiply(weatherTint);
    windowLight.intensity = lerp(MODES.day.windowLight, MODES.night.windowLight, t) * (0.6 + weatherLight * 0.4);
    windowLight.color.copy(dayWinC).lerp(nightWinC, t);
    dustMat.opacity = lerp(MODES.day.dust, MODES.night.dust, t) * weatherLight;
    winGlow.material.opacity = lerp(MODES.day.glow, MODES.night.glow, t);
    winGlow.material.color.copy(dayGlowC).lerp(nightGlowC, t);

    for (var i = 0; i < lamps.length; i++) {
      var L = lamps[i];
      L.light.intensity = lerp(1.0, 5.5, t);
      if (L.sprite) L.sprite.material.opacity = lerp(0.16, 0.6, t);
      for (var m = 0; m < L.materials.length; m++) L.materials[m].emissiveIntensity = lerp(0.25, 1.0, t);
    }
  }

  // ---------------------------------------------------------------- resizing
  function updateCamera(aspect) {
    var h = 13.6;
    var wv = h * aspect;
    var needW = 15;
    if (wv < needW) {
      wv = needW;
      h = wv / aspect;
    }
    camera.left = -wv / 2;
    camera.right = wv / 2;
    camera.top = h / 2;
    camera.bottom = -h / 2;
    camera.updateProjectionMatrix();
  }

  var bufW = 0;
  var bufH = 0;
  function resize() {
    var rect = stage.getBoundingClientRect();
    var cw = Math.max(320, Math.floor(rect.width));
    var ch = Math.max(260, Math.floor(rect.height));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var bw = Math.round(cw * dpr);
    var bh = Math.round(ch * dpr);
    if (bw === bufW && bh === bufH) return;
    bufW = bw;
    bufH = bh;
    renderer.setSize(bw, bh, false);
    updateCamera(cw / ch);
  }

  function updateDust(dt) {
    for (var i = 0; i < DUST; i++) {
      dustPos[i * 3 + 1] += dustSpeed[i] * dt;
      dustPos[i * 3] += Math.sin(i * 1.7 + performance.now() * 0.0002) * dt * 0.02;
      if (dustPos[i * 3 + 1] > 4.0) {
        dustPos[i * 3 + 1] = 0.2;
        dustPos[i * 3] = 0.4 + Math.random() * (R.w - 0.8);
        dustPos[i * 3 + 2] = 0.4 + Math.random() * (R.d - 0.8);
      }
    }
    dustGeo.attributes.position.needsUpdate = true;
  }

  var camBase = camera.position.clone();
  var camTarget = target.clone();
  var par = { x: 0, y: 0, tx: 0, ty: 0 };
  var camRight = new T.Vector3();
  var camUp = new T.Vector3();

  function updateParallax(dt) {
    var k = Math.min(1, dt * 5);
    par.x += (par.tx - par.x) * k;
    par.y += (par.ty - par.y) * k;
    if (Math.abs(par.x) < 0.0005 && Math.abs(par.y) < 0.0005) {
      camera.position.copy(camBase);
      camera.lookAt(camTarget);
      return;
    }
    camRight.setFromMatrixColumn(camera.matrix, 0);
    camUp.setFromMatrixColumn(camera.matrix, 1);
    camera.position
      .copy(camBase)
      .addScaledVector(camRight, par.x * 0.55)
      .addScaledVector(camUp, par.y * 0.42);
    camera.lookAt(camTarget);
  }

  function setParallax(nx, ny) {
    par.tx = Math.max(-1, Math.min(1, nx || 0));
    par.ty = Math.max(-1, Math.min(1, ny || 0));
  }

  function update(dt) {
    updateModes(dt);
    updateDust(dt);
    updateParallax(dt);
    // 窗外天色：5 秒看一次，真正重画只在十分钟一档时发生，几乎不花性能
    skyClock += dt;
    if (skyClock >= 5) {
      skyClock = 0;
      updateSky();
    }
  }

  // ------------------------------------------------------------------ weather
  // Weather only modulates light + window tint here; rain/snow particles live in
  // js/weather.js so they can be added/removed without touching the room build.
  var weatherKind = 'clear';
  var weatherLight = 1;
  var weatherTint = new T.Color(0xffffff);
  var weatherFog = 0;

  var WEATHER_PRESET = {
    clear: { light: 1.0, tint: 0xffffff, fog: 0 },
    cloudy: { light: 0.9, tint: 0xf0f2f6, fog: 0 },
    overcast: { light: 0.74, tint: 0xe2e6ee, fog: 0.08 },
    fog: { light: 0.66, tint: 0xe9e7e3, fog: 0.4 },
    rain: { light: 0.62, tint: 0xcfd9e4, fog: 0.22 },
    snow: { light: 0.86, tint: 0xf3f5f9, fog: 0.16 },
    thunder: { light: 0.55, tint: 0xc8d0dc, fog: 0.3 },
  };

  function setWeather(kind) {
    weatherKind = WEATHER_PRESET[kind] ? kind : 'clear';
    var p = WEATHER_PRESET[weatherKind];
    weatherLight = p.light;
    weatherTint.set(p.tint);
    weatherFog = p.fog;
  }

  PR.world = {
    renderer: renderer,
    scene: scene,
    camera: camera,
    wallMeshes: wallMeshes,
    lamps: lamps,
    resize: resize,
    update: update,
    setParallax: setParallax,
    setNight: function (on) {
      nightTarget = on ? 1 : 0;
      updateSky(true);
    },
    getNight: function () {
      return nightT;
    },
    isNight: function () {
      return nightTarget > 0.5;
    },
    // 窗外风景：按真实时钟重画；传小时数就强制画那一刻（调试/截图用）
    updateSky: updateSky,
    setSkyHour: function (hour) {
      skyHourOverride = (hour === null || hour === undefined || hour < 0) ? -1 : (Number(hour) % 24);
      return updateSky(true);
    },
    getSkyHour: function () { return skyHourNow(); },
    setWeather: setWeather,
    getWeather: function () {
      return weatherKind;
    },
  };

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);
  if (window.ResizeObserver) {
    try { new ResizeObserver(function () { resize(); }).observe(stage); } catch (e) {}
  }
  window.addEventListener('load', function () {
    resize();
    setTimeout(resize, 300);
    setTimeout(resize, 1200);
  });
  // Cheap safety net: DSH may resize its iframe without a window resize event,
  // and the first paint can happen before the shell settles.
  setInterval(resize, 1000);
  resize();
})();











