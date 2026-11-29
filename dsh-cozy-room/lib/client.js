;(() => {
  window.__ModuleLoader__.load({
    id: 'dsh-cozy-room',
    factory: (require) => {
      const inject = [];
      const KEY = 'cozy-room-settings';
      const OUT_KEY = 'cozy-room-out';
      const EDGE_USED_KEY = 'cozy-room-edge-used';
      // Weather keys and timings are frozen by docs/weather-contract.md.
      const GEO_KEY = 'cozy-room-geo';
      const WEATHER_CACHE_KEY = 'cozy-room-weather-cache';
      const WEATHER_REFRESH_MS = 20 * 60 * 1000;
      const WEATHER_TIMEOUT_MS = 8000;
      let BASE = 'http://127.0.0.1:8140';
      const BUILD_ID = 'dsh-cozy-room:1.3.0';
      let roomOrigin = '';
      const DEFAULTS = {
        followWork: true,
        nightSleep: true,
        wander: true,
        catRoam: true,
        parallax: true,
        pace: 'normal',
        scale: 1,
        fx: 'stars',
        timeSync: true,
        weatherSync: false,
        city: '沈阳',
        aiChat: true,
        quips: true,
        randomActions: true,
        autoChores: true,
        roomLife: true,
        // TASKS/009 §1 — companion shape. auto = she decides; room = never leaves
        // the wallpaper; edge = pinned above the composer.
        companionMode: 'auto',
        hourlyReminder: true,
        canComeOut: true,
      };
      const CLIPS = {
        idle: '待机呼吸休闲.webm',
        wave: '点击回应-元气挥手.webm',
        cheer: '点击回应-开心跃动.webm',
        sleep: '睡觉-循环.webm',
        code: '写代码.webm',
        think: '工作状态-思考冒泡.webm',
        surprised: '点击回应-害羞惊讶.webm',
      };
      // TASKS/009 §7 — the only place edge clip names live. When the 边沿-*.webm
      // clips land, swap `file` here and nowhere else. Until then the two
      // long-lived states reuse the room clips and the one-shots degrade.
      // She comes out as the normal full-body desktop pet; the "lying on the
      // composer" presentation is parked until 3D assets exist.
      const EDGE_CLIPS = {
        idle: { file: '待机呼吸休闲.webm', loop: true },
        sleep: { file: '睡觉-循环.webm', loop: true },
        appear: { file: '待机呼吸休闲.webm', loop: true },
        leave: { file: '待机呼吸休闲.webm', loop: true },
        remind: { file: '点击回应-元气挥手.webm', loop: false },
      };
      // TASKS/009 §3 — weights are data on purpose so they can be tuned without
      // touching the state machine.
      const COMPANION_SCORE = {
        idle20m: 20,
        typing: 15,
        working: 10,
        out40m: 8,
        nearHour: 40,
        night: -60,
        sleeping: -80,
        reading: -70,
        justOut10m: -60,
        outPerHour: -100,
        mood: 6,
      };
      const COMPANION_TIMING = {
        tickMs: 60 * 1000,
        stayMinMs: 8 * 60 * 1000,
        stayMaxMs: 25 * 60 * 1000,
        sleepMaxMs: 30 * 60 * 1000,
        idleInteractMs: 60 * 60 * 1000,
        outGapMs: 120 * 60 * 1000,
        justOutMs: 10 * 60 * 1000,
        outWindowMs: 60 * 60 * 1000,
        outCapPerHour: 1,
        typingHoldMs: 45 * 1000,
        scoreFloor: 45,
      };
      // TASKS/009 §2.1 — composer selectors, most specific first. A DSH redesign
      // that changes the markup only needs this list updated (nothing throws if
      // none match: the card falls back to the bottom-right corner).
      const CHAT_INPUT_SELECTORS = [
        { sel: 'textarea', kind: 'textarea' },
        { sel: '[contenteditable="true"]', kind: 'contenteditable' },
        { sel: '[contenteditable=""]', kind: 'contenteditable' },
        { sel: '[role="textbox"]', kind: 'textbox' },
        { sel: '[data-lexical-editor="true"]', kind: 'lexical' },
        { sel: '.ProseMirror', kind: 'prosemirror' },
        { sel: '.cm-content', kind: 'codemirror' },
        { sel: '[class*="composer"] [contenteditable]', kind: 'composer' },
        { sel: '[class*="editor"] [contenteditable]', kind: 'editor' },
      ];
      // TASKS/009 §4.2 — idle variants while she waits on the composer. Only the
      // two current clips exist; add 'look' / 'yawn' here when 边沿-看你 /
      // 边沿-打哈欠 land.
      const EDGE_IDLE_CYCLE = ['idle', 'remind'];
      const EDGE_IDLE_MIN_MS = 4 * 60 * 1000;
      const EDGE_IDLE_MAX_MS = 7 * 60 * 1000;
      const COME_OUT_LINES = ['我出来啦。', '出来陪你一会儿。', '路过，看看你在干嘛。'];
      const GO_BACK_LINES = ['我回去啦。', '先回房间了。', '回去躺一会儿。'];
      const EDGE_SLEEP_LINES = ['那我趴一会儿…', '眯一下。'];
      // TASKS/009 §5 — offline fallback. 18 lines, 3-day no-repeat window.
      const REMINDER_POOL = [
        '一小时了，起来走两步？',
        '窗外的光不错，去看一眼。',
        '水杯空了吧，顺便接杯水。',
        '坐太久了，伸个懒腰。',
        '眼睛歇一会儿，看看远处。',
        '肩膀是不是又耸起来了？',
        '起来动动，别一直坐着。',
        '这一小时过得挺快。',
        '要不要去阳台透透气？',
        '记得喝水，别等渴了。',
        '脖子有点僵了吧，转一转。',
        '站起来走两圈再回来。',
        '手边有水吗？喝一口。',
        '窗边站一会儿，眼睛会舒服点。',
        '该歇一下了，别硬撑。',
        '一小时一次的提醒，来啦。',
        '慢慢呼吸一下，放松肩膀。',
        '起身接杯水，顺便看看外面。',
      ];
      const REMINDER_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

      function apply() {
        if (document.getElementById('dsh-cozy-room-bg')) return;

        let settings = Object.assign({}, DEFAULTS);
        try {
          Object.assign(settings, JSON.parse(localStorage.getItem(KEY) || '{}'));
        } catch (error) {}

        let out = false;
        try {
          out = localStorage.getItem(OUT_KEY) === '1';
        } catch (error) {}
        let roomSleeping = false;
        let roomClip = '';
        let wakeClicks = 0;
        let wakeNeed = 3 + Math.floor(Math.random() * 3);

        // ------------------------------------------------ companion (TASKS/009)
        // Test clock hook: `window.__COZY_CLOCK = ts` or a function returning ts.
        // Every deadline below goes through nowMs(), so a mocked clock drives the
        // whole state machine and the hourly reminder without touching real time.
        function nowMs() {
          const o = window.__COZY_CLOCK;
          if (typeof o === 'function') {
            try { const v = Number(o()); if (isFinite(v)) return v; } catch (error) {}
          }
          if (typeof o === 'number' && isFinite(o)) return o;
          return Date.now();
        }

        let companionState = 'room'; // room | out | edge | edgeSleep | back
        let cardPinnedByUser = false;
        let companionTimer = 0;
        let edgeTransitionTimer = 0;
        let playUntil = 0;
        let edgeSleepAt = 0;
        let idleSwapAt = 0;
        let lastInteractAt = nowMs();
        let lastOutAt = 0;
        let outTimes = [];
        let lastUserTypingAt = 0;
        let edgeBubbleEl = null;
        let edgeBubbleTimer = 0;
        let fallbackWarned = false;
        let reminderTickTimer = 0;
        let anchorTickTimer = 0;
        let reminderPlanKey = '';
        let reminderPlanMinute = -1;
        let lastRemindedHour = '';
        let hiddenAt = 0;

        // Weather data-layer state. This layer only fetches, caches and posts;
        // the room owns the HUD, sky, light and particles.
        let weatherCurrent = null;
        let weatherTimer = null;
        let weatherSeq = 0;
        let weatherKey = '';
        let weatherInFlight = false;
        let weatherNextAt = 0;
        let timeSyncBox = null;
        let cityRow = null;
        let cityInput = null;
        let cityDebounce = null;

        const frame = document.createElement('iframe');
        frame.id = 'dsh-cozy-room-bg';
        frame.setAttribute('allowtransparency', 'true');
        Object.assign(frame.style, {
          position: 'fixed',
          inset: '0',
          width: '100vw',
          height: '100vh',
          border: '0',
          zIndex: '-1',
          pointerEvents: 'none',
          background: 'transparent',
          transition: 'opacity .25s ease',
        });
        document.body.appendChild(frame);

        async function discoverBase() {
          const ports = [];
          for (let i = 0; i < 21; i += 1) ports.push(8139 + i);
          const checks = ports.map(async (port) => {
            try {
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 700);
              const res = await fetch('http://127.0.0.1:' + port + '/health.json', { signal: ctrl.signal, cache: 'no-store' });
              clearTimeout(timer);
              if (!res.ok) return null;
              const data = await res.json();
              return data && data.app === 'dsh-cozy-room' && data.build === BUILD_ID ? port : null;
            } catch (error) {
              return null;
            }
          });
          const found = (await Promise.all(checks)).filter(function (p) { return p !== null; });
          return found.length ? found[0] : 8140;
        }

        (async function () {
          try {
            const port = await discoverBase();
            BASE = 'http://127.0.0.1:' + port;
            roomOrigin = BASE;
            frame.src = BASE + '/?embed=1';
          } catch (error) {
            roomOrigin = BASE;
            frame.src = BASE + '/?embed=1';
          }
        })();

        window.addEventListener('pointermove', function (event) {
          try {
            frame.contentWindow.postMessage(
              {
                type: 'cozy-room-pointer',
                x: (event.clientX / window.innerWidth) * 2 - 1,
                y: -((event.clientY / window.innerHeight) * 2 - 1),
              },
              '*'
            );
          } catch (error) {}
        }, { passive: true });

        function postSettings() {
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-settings', settings }, '*');
          } catch (error) {}
        }
        function postPresence(present) {
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-presence', present }, roomOrigin || '*');
          } catch (error) {}
        }
        frame.addEventListener('load', function () {
          postSettings();
          postPresence(!out);
          if (watchingNow) postRoomWatching(watchingNow);
          postAnchor();
          [400, 1500].forEach(function (ms) { setTimeout(postAnchor, ms); });
          // The room may still be building its character when the first presence
          // arrives; re-send briefly so a recall during load cannot leave two of her.
          [400, 1200, 2500].forEach(function (ms) {
            setTimeout(function () { postPresence(!out); }, ms);
          });
          // Push the last known weather as soon as the room can listen. With the
          // feature off this is the single `{ weather: null }` that hides the HUD.
          const city = String(settings.city || '').trim();
          const enabled = !!settings.weatherSync && !!city;
          postWeather(enabled ? (cachedFor(city) || weatherCurrent) : null);
          if (enabled) {
            // Re-post once in case the room was still booting on the first message.
            setTimeout(function () { if (weatherCurrent) postWeather(weatherCurrent); }, 1200);
          }
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-library-request' }, '*');
          } catch (error) {}
        });

        function save() {
          try {
            localStorage.setItem(KEY, JSON.stringify(settings));
          } catch (error) {}
        }

        // ------------------------------------------------------------- weather data
        // Contract: docs/weather-contract.md. Only the city name (geocoding) and
        // its lat/lon (forecast) ever leave the machine. Every failure is silent.
        function readCache(key) {
          try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : null;
          } catch (error) { return null; }
        }
        function writeCache(key, value) {
          try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) {}
        }
        async function fetchJSON(url) {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), WEATHER_TIMEOUT_MS);
          try {
            const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
            if (!res.ok) return null;
            const data = await res.json();
            return data && typeof data === 'object' ? data : null;
          } catch (error) {
            return null;
          } finally {
            clearTimeout(timer);
          }
        }

        async function geocode(city) {
          const cache = readCache(GEO_KEY) || {};
          const hit = cache[city];
          if (hit && isFinite(hit.latitude) && isFinite(hit.longitude)) {
            return { latitude: Number(hit.latitude), longitude: Number(hit.longitude), cached: true };
          }
          const data = await fetchJSON(
            'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh'
          );
          const first = data && Array.isArray(data.results) ? data.results[0] : null;
          if (!first || !isFinite(first.latitude) || !isFinite(first.longitude)) return null;
          const geo = { latitude: Number(first.latitude), longitude: Number(first.longitude) };
          cache[city] = { latitude: geo.latitude, longitude: geo.longitude, ts: Date.now() };
          const keys = Object.keys(cache);
          if (keys.length > 24) delete cache[keys[0]];
          writeCache(GEO_KEY, cache);
          return { latitude: geo.latitude, longitude: geo.longitude, cached: false };
        }

        function hhmm(iso) {
          return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)
            ? iso.slice(11, 16)
            : undefined;
        }

        async function fetchWeather(city) {
          const geo = await geocode(city);
          if (!geo) return null;
          const qs = 'latitude=' + encodeURIComponent(geo.latitude)
            + '&longitude=' + encodeURIComponent(geo.longitude)
            + '&current=temperature_2m,weather_code,is_day'
            + '&daily=sunrise,sunset&timezone=auto';
          const data = await fetchJSON('https://api.open-meteo.com/v1/forecast?' + qs);
          const cur = data && data.current;
          if (!cur) return null;
          const code = Number(cur.weather_code);
          const temp = Number(cur.temperature_2m);
          if (!isFinite(code) || !isFinite(temp)) return null;
          const weather = { city: city, code: code, temp: temp, ts: Date.now() };
          const day = Number(cur.is_day);
          if (day === 0 || day === 1) weather.isDay = day;
          const sunrise = hhmm(data.daily && data.daily.sunrise && data.daily.sunrise[0]);
          const sunset = hhmm(data.daily && data.daily.sunset && data.daily.sunset[0]);
          if (sunrise) weather.sunrise = sunrise;
          if (sunset) weather.sunset = sunset;
          return weather;
        }

        function readWeatherCache() {
          const w = readCache(WEATHER_CACHE_KEY);
          if (!w || typeof w !== 'object' || typeof w.city !== 'string'
            || !isFinite(w.code) || !isFinite(w.temp)) return null;
          return w;
        }
        function cachedFor(city) {
          const w = readWeatherCache();
          return w && w.city === city ? w : null;
        }

        function postWeather(weather) {
          try {
            frame.contentWindow.postMessage(
              { type: 'cozy-room-weather', weather: weather || null },
              roomOrigin || '*'
            );
          } catch (error) {}
        }

        function scheduleWeather() {
          if (weatherTimer) { clearTimeout(weatherTimer); weatherTimer = null; }
          weatherNextAt = 0;
          if (!settings.weatherSync || !String(settings.city || '').trim()) return;
          weatherNextAt = Date.now() + WEATHER_REFRESH_MS;
          weatherTimer = setTimeout(function () { refreshWeather('timer'); }, WEATHER_REFRESH_MS);
        }

        async function refreshWeather(reason) {
          const city = String(settings.city || '').trim();
          const enabled = !!settings.weatherSync && !!city;
          weatherSeq += 1;
          const seq = weatherSeq;
          scheduleWeather();
          if (!enabled) {
            weatherInFlight = false;
            weatherCurrent = null;
            postWeather(null);
            return { ok: false, reason: 'off' };
          }
          weatherInFlight = true;
          const fresh = await fetchWeather(city);
          weatherInFlight = false;
          // A newer settings change invalidates this in-flight result.
          if (seq !== weatherSeq) return { ok: false, reason: 'stale' };
          if (fresh) {
            weatherCurrent = fresh;
            writeCache(WEATHER_CACHE_KEY, fresh);
          } else {
            // Offline / timeout / non-200: last result if any, otherwise null.
            weatherCurrent = readWeatherCache();
          }
          postWeather(weatherCurrent);
          return { ok: !!fresh, fromCache: !fresh, reason: reason };
        }

        function weatherSettingsKey() {
          return (settings.weatherSync ? '1' : '0') + '|' + String(settings.city || '').trim();
        }
        function onWeatherSettingsChange() {
          const key = weatherSettingsKey();
          if (key === weatherKey) return;
          weatherKey = key;
          refreshWeather('settings');
        }
        function commitCity(value) {
          const next = String(value || '').trim();
          if (next === String(settings.city || '')) return;
          settings.city = next;
          save();
          postSettings();
          onWeatherSettingsChange();
        }

        // --------------------------------------------------------- action library
        let library = [];
        let libModal = null;
        let libActive = '全部';
        let libVideo = null;
        let libGrid = null;
        let libCats = null;

        window.addEventListener('message', function (event) {
          if (!roomOrigin || event.origin !== roomOrigin) return;
          if (!event.data) return;
          if (event.data.type === 'cozy-room-settings') {
            // The room turns timeSync off when the user presses ☾/☀ manually.
            // Mirror that authoritative value back into the settings panel.
            const incoming = event.data.settings || {};
            if (typeof incoming.timeSync === 'boolean' && incoming.timeSync !== settings.timeSync) {
              settings.timeSync = incoming.timeSync;
              save();
              if (timeSyncBox) timeSyncBox.checked = settings.timeSync;
            }
            return;
          }
          if (event.data.type === 'cozy-room-achievements') {
            phoneData.achievements = Array.isArray(event.data.items) ? event.data.items : [];
            savePhoneData();
            if (phoneEl && phoneView === 'ach') renderAchievements();
            return;
          }
          if (event.data.type === 'cozy-room-got') {
            lastAck = Date.now();
            return;
          }
          if (event.data.type === 'cozy-room-typing') {
            if (!event.data.typing) { lastIgnored = Date.now(); stopTyping(); }
            return;
          }
          if (event.data.type === 'cozy-room-speech') {
            const line = String(event.data.text || '');
            // 宿主保底那条已经进过对话框了，房间再念一遍就别重复
            if (line && line === lastHerText && Date.now() - lastHerAt < 30000) return;
            lastHerText = line;
            lastHerAt = Date.now();
            addPhoneMessage(line, 'her');
            return;
          }
          // 她自己想起来刷视频了：房间报一声，覆盖层去宿主那边真拉一条
          if (event.data.type === 'cozy-room-self-watch') {
            if (event.data.phase === 'start') onRoomSelfWatch(event.data);
            return;
          }
          // 她自己想起来看书了：同样去宿主那边真读一段
          if (event.data.type === 'cozy-room-self-read') {
            if (event.data.phase === 'start') onRoomSelfRead(event.data);
            return;
          }
          if (event.data.type === 'cozy-room-pet-state') {
            const s = !!event.data.sleeping;
            if (s && !roomSleeping) {
              wakeClicks = 0;
              wakeNeed = 3 + Math.floor(Math.random() * 3);
              // 她睡着了：夜里这一觉要把今天的日志沉淀进长期记忆
              notifyDailySleep();
            }
            roomSleeping = s;
            if (event.data.clip) roomClip = event.data.clip;
            if (!out) {
              recall.textContent = roomSleeping ? '💤' : '🐾';
              recall.title = roomSleeping ? '她在睡觉，多点几下' : '把她召到桌面';
            }
            // TASKS/009 §6 + acceptance 3 — asleep or reading must never sit on
            // the composer; retract now instead of waiting for the next tick.
            if (out && (isRoomAsleep() || isRoomReading())) {
              autoRetract('room-state');
            } else if (settings.companionMode === 'edge' && !out
              && !isRoomAsleep() && !isRoomReading()) {
              // Pinned mode: come back once she is awake and not reading.
              outTimes.push(nowMs());
              setOut(true, { auto: true, greet: false });
              playUntil = 0;
            }
            return;
          }
          if (event.data.type !== 'cozy-room-library') return;
          library = Array.isArray(event.data.items) ? event.data.items : [];
          if (libModal && libModal.style.display !== 'none') renderLibrary();
        });

        // ------------------------------------------------------------- buttons
        const ui = document.createElement('div');
        ui.id = 'dsh-cozy-room-ui';
        Object.assign(ui.style, {
          position: 'fixed',
          right: '18px',
          bottom: '18px',
          zIndex: '2147483000',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: '8px',
        });
        document.body.appendChild(ui);

        const panel = document.createElement('div');
        panel.id = 'dsh-cozy-room-panel';
        Object.assign(panel.style, {
          display: 'none',
          position: 'fixed',
          right: '74px',
          bottom: '18px',
          zIndex: '2147482990',
          width: '262px',
          maxHeight: 'calc(100vh - 36px)',
          overflowY: 'auto',
          overflowX: 'hidden',
          overscrollBehavior: 'contain',
          scrollbarWidth: 'thin',
          padding: '12px 14px 10px',
          borderRadius: '16px',
          background: 'rgba(18,22,30,.86)',
          color: '#e9edf5',
          font: '12px/1.5 "PingFang SC","Microsoft YaHei",system-ui,sans-serif',
          boxShadow: '0 12px 34px rgba(0,0,0,.38)',
          border: '1px solid rgba(255,255,255,.12)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
        });
        ui.appendChild(panel);

        const head = document.createElement('div');
        Object.assign(head.style, {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '6px',
          position: 'sticky',
          top: '-12px',
          zIndex: '2',
          paddingTop: '4px',
          paddingBottom: '6px',
          background: 'rgba(18,22,30,.96)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
        });
        const title = document.createElement('span');
        title.textContent = '小蓝的设置';
        Object.assign(title.style, { fontSize: '13px', fontWeight: '600', letterSpacing: '.02em' });
        const close = document.createElement('span');
        close.textContent = '✕';
        Object.assign(close.style, { cursor: 'pointer', opacity: '.65', padding: '2px 4px' });
        close.addEventListener('click', () => { panel.style.display = 'none'; });
        head.appendChild(title);
        head.appendChild(close);
        panel.appendChild(head);

        function toggleRow(label, key, afterChange) {
          const row = document.createElement('label');
          Object.assign(row.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '5px 0',
            cursor: 'pointer',
            borderTop: '1px solid rgba(255,255,255,.07)',
          });
          const span = document.createElement('span');
          span.textContent = label;
          span.style.opacity = '.92';
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = !!settings[key];
          box.style.accentColor = '#7fb6e0';
          box.style.cursor = 'pointer';
          box.addEventListener('change', () => {
            settings[key] = box.checked;
            save();
            postSettings();
            if (afterChange) afterChange(box.checked);
          });
          row.appendChild(span);
          row.appendChild(box);
          panel.appendChild(row);
          return box;
        }

        function selectRow(label, options, value, onChange) {
          const row = document.createElement('label');
          Object.assign(row.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 0',
            borderTop: '1px solid rgba(255,255,255,.07)',
          });
          const span = document.createElement('span');
          span.textContent = label;
          span.style.opacity = '.92';
          const sel = document.createElement('select');
          options.forEach(function (pair) {
            const opt = document.createElement('option');
            opt.value = pair[0];
            opt.textContent = pair[1];
            if (value === pair[0]) opt.selected = true;
            sel.appendChild(opt);
          });
          Object.assign(sel.style, {
            background: 'rgba(255,255,255,.08)',
            color: '#e9edf5',
            border: '1px solid rgba(255,255,255,.14)',
            borderRadius: '8px',
            padding: '3px 6px',
            fontSize: '12px',
            cursor: 'pointer',
          });
          sel.addEventListener('change', function () { onChange(sel.value); });
          row.appendChild(span);
          row.appendChild(sel);
          panel.appendChild(row);
          return sel;
        }

        // --- time / weather settings (docs/weather-contract.md §2) ---
        timeSyncBox = toggleRow('时间同步', 'timeSync');
        const weatherSyncBox = toggleRow('天气同步', 'weatherSync', function (on) {
          if (cityRow) cityRow.style.display = on ? 'flex' : 'none';
          onWeatherSettingsChange();
        });

        cityRow = document.createElement('label');
        Object.assign(cityRow.style, {
          display: settings.weatherSync ? 'flex' : 'none',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          padding: '5px 0',
          borderTop: '1px solid rgba(255,255,255,.07)',
        });
        const cityText = document.createElement('span');
        cityText.textContent = '城市';
        cityText.style.opacity = '.92';
        cityInput = document.createElement('input');
        cityInput.type = 'text';
        cityInput.value = String(settings.city === undefined ? '沈阳' : settings.city);
        cityInput.placeholder = '例如：沈阳';
        cityInput.setAttribute('aria-label', '城市');
        Object.assign(cityInput.style, {
          width: '110px',
          background: 'rgba(255,255,255,.08)',
          color: '#e9edf5',
          border: '1px solid rgba(255,255,255,.14)',
          borderRadius: '8px',
          padding: '3px 7px',
          fontSize: '12px',
          outline: 'none',
        });
        cityInput.addEventListener('input', function () {
          if (cityDebounce) clearTimeout(cityDebounce);
          cityDebounce = setTimeout(function () { commitCity(cityInput.value); }, 700);
        });
        cityInput.addEventListener('change', function () {
          if (cityDebounce) clearTimeout(cityDebounce);
          commitCity(cityInput.value);
        });
        cityRow.appendChild(cityText);
        cityRow.appendChild(cityInput);
        panel.appendChild(cityRow);

        toggleRow('跟着我工作', 'followWork');
        toggleRow('夜里会睡觉', 'nightSleep');
        toggleRow('在房间里走动', 'wander');
        toggleRow('猫会走动', 'catRoam');
        toggleRow('鼠标带动房间', 'parallax');

        // TASKS/009 §8 — companion shape and reminder switches.
        selectRow(
          '陪伴方式',
          [['auto', '自主'], ['room', '只在房间'], ['edge', '只在框上']],
          settings.companionMode === 'room' || settings.companionMode === 'edge' ? settings.companionMode : 'auto',
          function (value) {
            settings.companionMode = value;
            save();
            postSettings();
            applyCompanionMode('settings');
          }
        );
        toggleRow('每小时提醒', 'hourlyReminder', function (on) {
          // Re-plan the current hour so the switch takes effect immediately.
          reminderPlanKey = '';
          if (on) checkHourly(false);
        });
        toggleRow('允许她出来', 'canComeOut', function (on) {
          if (!on) autoRetract('settings');
          else applyCompanionMode('settings');
        });

        const paceRow = document.createElement('label');
        Object.assign(paceRow.style, {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 0',
          borderTop: '1px solid rgba(255,255,255,.07)',
        });
        const paceText = document.createElement('span');
        paceText.textContent = '活动频率';
        paceText.style.opacity = '.92';
        const paceSel = document.createElement('select');
        ['quiet', 'normal', 'lively'].forEach((v) => {
          const opt = document.createElement('option');
          opt.value = v;
          opt.textContent = v === 'quiet' ? '安静' : v === 'normal' ? '正常' : '活泼';
          if (settings.pace === v) opt.selected = true;
          paceSel.appendChild(opt);
        });
        Object.assign(paceSel.style, {
          background: 'rgba(255,255,255,.08)',
          color: '#e9edf5',
          border: '1px solid rgba(255,255,255,.14)',
          borderRadius: '8px',
          padding: '3px 6px',
          fontSize: '12px',
          cursor: 'pointer',
        });
        paceSel.addEventListener('change', () => {
          settings.pace = paceSel.value;
          save();
          postSettings();
        });
        paceRow.appendChild(paceText);
        paceRow.appendChild(paceSel);
        panel.appendChild(paceRow);

        const sizeRow = document.createElement('label');
        Object.assign(sizeRow.style, {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          padding: '6px 0 2px',
          borderTop: '1px solid rgba(255,255,255,.07)',
        });
        const sizeText = document.createElement('span');
        sizeText.textContent = '大小';
        sizeText.style.opacity = '.92';
        const size = document.createElement('input');
        size.type = 'range';
        size.min = '0.75';
        size.max = '1.35';
        size.step = '0.05';
        size.value = String(settings.scale);
        size.style.flex = '1';
        size.style.accentColor = '#7fb6e0';
        size.addEventListener('input', () => {
          settings.scale = Number(size.value);
          save();
          postSettings();
        });
        sizeRow.appendChild(sizeText);
        sizeRow.appendChild(size);
        panel.appendChild(sizeRow);

        const fxRow = document.createElement('label');
        Object.assign(fxRow.style, {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 0',
          borderTop: '1px solid rgba(255,255,255,.07)',
        });
        const fxText = document.createElement('span');
        fxText.textContent = '召唤特效';
        fxText.style.opacity = '.92';
        const fxSel = document.createElement('select');
        [['stars', '星光'], ['hearts', '爱心'], ['bubbles', '泡泡'], ['ring', '光环'], ['none', '无']].forEach((pair) => {
          const opt = document.createElement('option');
          opt.value = pair[0];
          opt.textContent = pair[1];
          if ((settings.fx || 'stars') === pair[0]) opt.selected = true;
          fxSel.appendChild(opt);
        });
        Object.assign(fxSel.style, {
          background: 'rgba(255,255,255,.08)',
          color: '#e9edf5',
          border: '1px solid rgba(255,255,255,.14)',
          borderRadius: '8px',
          padding: '3px 6px',
          fontSize: '12px',
          cursor: 'pointer',
        });
        fxSel.addEventListener('change', () => {
          settings.fx = fxSel.value;
          save();
        });
        fxRow.appendChild(fxText);
        fxRow.appendChild(fxSel);
        panel.appendChild(fxRow);

        const moreTitle = document.createElement('div');
        moreTitle.textContent = '她';
        Object.assign(moreTitle.style, {
          marginTop: '10px', paddingTop: '8px', paddingBottom: '2px',
          fontSize: '11px', opacity: '.5', borderTop: '1px solid rgba(255,255,255,.07)',
        });
        panel.appendChild(moreTitle);
        toggleRow('接入大模型', 'aiChat');
        toggleRow('碎碎念', 'quips');
        toggleRow('随机动作库', 'randomActions');
        toggleRow('自己打扫', 'autoChores');
        toggleRow('房间会变旧', 'roomLife');

        const libBtn = document.createElement('div');
        libBtn.textContent = '🎬 打开动作库';
        Object.assign(libBtn.style, {
          marginTop: '8px',
          padding: '7px 10px',
          borderRadius: '10px',
          textAlign: 'center',
          fontSize: '12px',
          cursor: 'pointer',
          background: 'rgba(255,255,255,.08)',
          border: '1px solid rgba(255,255,255,.14)',
        });
        libBtn.addEventListener('click', function (event) {
          event.stopPropagation();
          openLibrary();
        });
        panel.appendChild(libBtn);

        const hint = document.createElement('div');
        hint.textContent = '改动会立刻生效，并记在这台机器上。';
        Object.assign(hint.style, { marginTop: '8px', opacity: '.5', fontSize: '11px' });
        panel.appendChild(hint);

        function roundButton(text, titleText) {
          const b = document.createElement('div');
          b.textContent = text;
          b.title = titleText;
          Object.assign(b.style, {
            width: '42px',
            height: '42px',
            borderRadius: '21px',
            display: 'grid',
            placeItems: 'center',
            fontSize: '19px',
            cursor: 'pointer',
            zIndex: '2147483000',
            background: 'rgba(20,24,32,.55)',
            border: '1px solid rgba(255,255,255,.18)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            userSelect: 'none',
            transition: 'background .2s ease, transform .15s ease',
          });
          return b;
        }

        // ------------------------------------------------------------- pet card
        let petWrap = null;
        let petVideo = null;
        let petState = 'idle';

        const PET_W = 160;
        const PET_H = 180;

        // ------------------------------------------------ companion core (009)
        // Room state helpers. The room already publishes {sleeping, clip}; we do
        // not read the composer, files or anything else from the frame.
        function isRoomAsleep() {
          return roomSleeping || /liePhone|lieSleep|sleepLoop|sleepStart/.test(roomClip || '');
        }
        function isRoomReading() {
          return /read/i.test(roomClip || '');
        }
        function isRoomWorking() {
          return /^(code|work)/i.test(roomClip || '');
        }

        function outTimesLastHour() {
          const now = nowMs();
          outTimes = outTimes.filter(function (t) { return t <= now && now - t < COMPANION_TIMING.outWindowMs; });
          return outTimes;
        }

        function noteInteract() {
          lastInteractAt = nowMs();
          if (out && settings.companionMode === 'auto') {
            // Petting extends the visit by at least another 10 minutes, never
            // past the stay ceiling.
            playUntil = Math.max(playUntil, nowMs() + COMPANION_TIMING.stayMinMs);
          }
        }

        // TASKS/009 §3 — additive score + a small random mood, not "pick the max".
        function scoreCompanion() {
          const now = nowMs();
          const d = new Date(now);
          const h = d.getHours();
          const m = d.getMinutes();
          const detail = {};
          let score = 0;
          const add = function (key, value) {
            score += value;
            detail[key] = value;
          };

          if (now - lastInteractAt > COMPANION_TIMING.idleInteractMs) add('idle20m', COMPANION_SCORE.idle20m);
          if (lastUserTypingAt && now - lastUserTypingAt < COMPANION_TIMING.typingHoldMs) add('typing', COMPANION_SCORE.typing);
          if (isRoomWorking()) add('working', COMPANION_SCORE.working);
          if (lastOutAt && now - lastOutAt > COMPANION_TIMING.outGapMs) add('out40m', COMPANION_SCORE.out40m);
          if (m >= 55) add('nearHour', COMPANION_SCORE.nearHour);
          if (h >= 23 || h < 8) add('night', COMPANION_SCORE.night);
          if (isRoomAsleep()) add('sleeping', COMPANION_SCORE.sleeping);
          if (isRoomReading()) add('reading', COMPANION_SCORE.reading);
          if (lastOutAt && now - lastOutAt < COMPANION_TIMING.justOutMs) add('justOut10m', COMPANION_SCORE.justOut10m);
          if (outTimesLastHour().length >= COMPANION_TIMING.outCapPerHour) add('outPerHour', COMPANION_SCORE.outPerHour);

          const mood = Math.round((Math.random() * 2 - 1) * COMPANION_SCORE.mood);
          detail.mood = mood;
          return { score: score + mood, detail: detail };
        }

        // ------------------------------------------------ edge card visuals
        function playEdgeClip(kind, loop) {
          const def = EDGE_CLIPS[kind] || EDGE_CLIPS.idle;
          if (!petVideo) return;
          petState = kind;
          petVideo.loop = loop === undefined ? !!def.loop : !!loop;
          petVideo.src = BASE + '/assets/webm/' + encodeURIComponent(def.file);
          const p = petVideo.play();
          if (p && p.catch) p.catch(function () {});
        }

        function ensureBubble() {
          if (edgeBubbleEl) return edgeBubbleEl;
          edgeBubbleEl = document.createElement('div');
          edgeBubbleEl.id = 'dsh-cozy-edge-bubble';
          Object.assign(edgeBubbleEl.style, {
            position: 'fixed',
            display: 'none',
            maxWidth: '240px',
            padding: '7px 11px',
            borderRadius: '12px',
            background: 'rgba(255,255,255,.97)',
            color: '#2b3340',
            font: '12px/1.5 "PingFang SC","Microsoft YaHei",system-ui,sans-serif',
            boxShadow: '0 6px 18px rgba(0,0,0,.2)',
            border: '1px solid rgba(0,0,0,.06)',
            cursor: 'pointer',
            zIndex: '2147482550',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
          });
          edgeBubbleEl.addEventListener('click', function (e) {
            e.stopPropagation();
            hideBubble();
          });
          document.body.appendChild(edgeBubbleEl);
          return edgeBubbleEl;
        }

        function edgeBubblePosition() {
          if (!edgeBubbleEl || !petWrap || edgeBubbleEl.style.display === 'none') return;
          const r = petWrap.getBoundingClientRect();
          const w = Math.min(240, Math.max(160, edgeBubbleEl.offsetWidth || 200));
          const hgt = edgeBubbleEl.offsetHeight || 42;
          let left = r.left + r.width / 2 - w / 2;
          left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
          let top = r.top - hgt - 8;
          if (top < 8) top = Math.min(window.innerHeight - hgt - 8, r.bottom + 6);
          edgeBubbleEl.style.left = Math.round(left) + 'px';
          edgeBubbleEl.style.top = Math.round(top) + 'px';
        }

        function hideBubble() {
          if (edgeBubbleTimer) { clearTimeout(edgeBubbleTimer); edgeBubbleTimer = 0; }
          if (edgeBubbleEl) edgeBubbleEl.style.display = 'none';
        }

        function edgeSay(text, ms) {
          const t = String(text || '').trim();
          if (!t) return;
          const el = ensureBubble();
          el.textContent = t;
          el.style.display = 'block';
          edgeBubblePosition();
          el.animate(
            [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
            { duration: 180, easing: 'ease-out', fill: 'both' }
          );
          if (edgeBubbleTimer) clearTimeout(edgeBubbleTimer);
          edgeBubbleTimer = setTimeout(function () { edgeBubbleTimer = 0; hideBubble(); }, ms || 6000);
        }

        // "Bubble only, stay in the room" (TASKS/009 §5) — no character card.
        function roomBubble(text, ms) {
          const t = String(text || '').trim();
          if (!t) return;
          const input = findChatInput();
          const w = 260;
          const el = document.createElement('div');
          Object.assign(el.style, {
            position: 'fixed',
            maxWidth: w + 'px',
            padding: '8px 12px',
            borderRadius: '12px',
            background: 'rgba(255,255,255,.97)',
            color: '#2b3340',
            font: '12px/1.5 "PingFang SC","Microsoft YaHei",system-ui,sans-serif',
            boxShadow: '0 8px 22px rgba(0,0,0,.22)',
            zIndex: '2147482400',
            pointerEvents: 'none',
          });
          let left;
          let top;
          if (input) {
            left = input.rect.right - w - 24;
            top = input.rect.top - 52;
          } else {
            left = window.innerWidth - w - 24;
            top = window.innerHeight - 140;
          }
          el.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, left)) + 'px';
          el.style.top = Math.max(8, top) + 'px';
          el.textContent = t;
          document.body.appendChild(el);
          el.animate(
            [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
            { duration: 200, easing: 'ease-out', fill: 'both' }
          );
          setTimeout(function () {
            const out2 = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' });
            out2.onfinish = function () { el.remove(); };
          }, ms || 8000);
        }

        // ------------------------------------------------ state machine
        function startEdgeStay() {
          const now = nowMs();
          const span = COMPANION_TIMING.stayMaxMs - COMPANION_TIMING.stayMinMs;
          playUntil = now + COMPANION_TIMING.stayMinMs + Math.random() * span;
          edgeSleepAt = 0;
          idleSwapAt = 0;
          clearAutoReturn();
        }

        function autoComeOut(reason) {
          if (settings.companionMode === 'room' || !settings.canComeOut) return false;
          if (isRoomAsleep() || isRoomReading()) return false;
          if (out) return false;
          outTimes.push(nowMs());
          setOut(true, { auto: true, greet: false });
          startEdgeStay();
          edgeSay(COME_OUT_LINES[Math.floor(Math.random() * COME_OUT_LINES.length)], 3200);
          return true;
        }

        function endEdgeStay() {
          if (!out) return;
          if (Math.random() < 0.5) {
            companionState = 'edgeSleep';
            edgeSleepAt = nowMs();
            playEdgeClip('sleep', true);
            edgeSay(EDGE_SLEEP_LINES[Math.floor(Math.random() * EDGE_SLEEP_LINES.length)], 3400);
          } else {
            goBack('stay-end');
          }
        }

        function goBack(reason) {
          if (!out) return;
          edgeSay(GO_BACK_LINES[Math.floor(Math.random() * GO_BACK_LINES.length)], 2400);
          playUntil = 0;
          edgeSleepAt = 0;
          companionState = 'back';
          setOut(false, { auto: true });
        }

        function autoRetract(reason) {
          if (!out) return;
          playUntil = 0;
          edgeSleepAt = 0;
          companionState = 'back';
          hideBubble();
          setOut(false, { auto: true, quiet: true });
        }

        function evaluateCompanion() {
          if (settings.companionMode !== 'auto' || !settings.canComeOut) return;
          if (out) return;
          if (isRoomAsleep() || isRoomReading()) return;
          if (outTimesLastHour().length >= COMPANION_TIMING.outCapPerHour) return;
          const r = scoreCompanion();
          if (r.score < COMPANION_TIMING.scoreFloor) return;
          autoComeOut('score');
        }

        function tickCompanion() {
          if (document.hidden) return;
          const now = nowMs();
          if (out) {
            if (companionState === 'edgeSleep') {
              if (edgeSleepAt && now - edgeSleepAt >= COMPANION_TIMING.sleepMaxMs) goBack('sleep-timeout');
              return;
            }
            maybeSwapIdle(now);
            if (settings.companionMode === 'edge') return; // pinned by the user
            if (playUntil && now >= playUntil) endEdgeStay();
            return;
          }
          evaluateCompanion();
        }

        // TASKS/009 §4.2 — she must not freeze on one clip for the whole visit.
        function maybeSwapIdle(now) {
          if (companionState !== 'edge' || EDGE_IDLE_CYCLE.length < 2) return;
          if (!idleSwapAt) {
            idleSwapAt = now + EDGE_IDLE_MIN_MS + Math.random() * (EDGE_IDLE_MAX_MS - EDGE_IDLE_MIN_MS);
            return;
          }
          if (now < idleSwapAt) return;
          idleSwapAt = 0;
          const next = EDGE_IDLE_CYCLE[Math.floor(Math.random() * EDGE_IDLE_CYCLE.length)];
          if (next !== 'idle') playEdgeClip(next, false);
        }

        function applyCompanionMode(reason) {
          const mode = settings.companionMode;
          if (mode === 'room') {
            if (out) autoRetract(reason);
            playUntil = 0;
            edgeSleepAt = 0;
            return;
          }
          if (mode === 'edge') {
            if (isRoomAsleep() || isRoomReading()) {
              if (out) autoRetract(reason);
              return;
            }
            if (!out) {
              outTimes.push(nowMs());
              setOut(true, { auto: true, greet: false });
            }
            playUntil = 0; // pinned: no stay deadline
            edgeSleepAt = 0;
            return;
          }
          // auto: keep an explicit previous "out" state, otherwise idle.
          if (settings.canComeOut && out) startEdgeStay();
        }

        // ------------------------------------------------ hourly reminder
        function hourKeyOf(d) {
          return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate() + 'T' + d.getHours();
        }

        function planReminderMinute(key, minute) {
          if (reminderPlanKey !== key) {
            reminderPlanKey = key;
            // First sighting inside HH:00–03 honours the current minute so a
            // mocked clock at HH:02 always fires; at HH:00 we pick at random.
            reminderPlanMinute = minute === 0 ? Math.floor(Math.random() * 4) : Math.min(minute, 3);
          }
          return reminderPlanMinute;
        }

        function usedReminders() {
          try {
            const a = JSON.parse(localStorage.getItem(EDGE_USED_KEY) || '[]');
            return Array.isArray(a) ? a : [];
          } catch (error) { return []; }
        }

        function rememberReminder(text) {
          const now = nowMs();
          const keep = usedReminders().filter(function (x) {
            return x && typeof x.text === 'string' && isFinite(x.ts) && now - x.ts < REMINDER_KEEP_MS;
          });
          keep.push({ text: text, ts: now });
          try { localStorage.setItem(EDGE_USED_KEY, JSON.stringify(keep.slice(-80))); } catch (error) {}
        }

        function pickFromPool() {
          const now = nowMs();
          const used = {};
          usedReminders().forEach(function (x) {
            if (x && now - x.ts < REMINDER_KEEP_MS) used[x.text] = 1;
          });
          const fresh = REMINDER_POOL.filter(function (t) { return !used[t]; });
          const list = fresh.length ? fresh : REMINDER_POOL;
          const text = list[Math.floor(Math.random() * list.length)];
          rememberReminder(text);
          return text;
        }

        function reminderText() {
          return new Promise(function (resolve) {
            let done = false;
            const finish = function (text) {
              if (done) return;
              done = true;
              resolve(text);
            };
            const ctrl = new AbortController();
            const timer = setTimeout(function () {
              try { ctrl.abort(); } catch (error) {}
              finish(pickFromPool());
            }, 8000);
            fetch(BASE + '/quip', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ kind: '整点提醒：提醒用户起来活动一下' }),
              signal: ctrl.signal,
              cache: 'no-store',
            }).then(function (res) {
              if (!res.ok) throw new Error('http ' + res.status);
              return res.json();
            }).then(function (data) {
              clearTimeout(timer);
              const text = data && data.ok && typeof data.text === 'string' ? data.text.trim() : '';
              if (text) {
                rememberReminder(text);
                finish(text);
                return;
              }
              finish(pickFromPool());
            }).catch(function () {
              clearTimeout(timer);
              if (done) return;
              finish(pickFromPool());
            });
          });
        }

        function sayReminder() {
          lastInteractAt = nowMs();
          if (out) playEdgeClip('remind', false); // stretch / point out of the window
          reminderText().then(function (text) {
            if (!text) return;
            if (out) edgeSay(text, 9000);
            else roomBubble(text, 8000);
          });
        }

        function fireReminder() {
          if (isRoomAsleep()) return; // asleep: skip this hour
          if (isRoomReading()) {
            if (Math.random() < 0.6) return; // reading: usually skip
            reminderText().then(function (t) { roomBubble(t, 8000); });
            return;
          }
          if (out) {
            sayReminder();
            return;
          }
          if (settings.companionMode === 'room' || !settings.canComeOut) {
            reminderText().then(function (t) { roomBubble(t, 8000); });
            return;
          }
          autoComeOut('reminder');
          const delay = 5000 + Math.random() * 15000;
          setTimeout(function () { sayReminder(); }, delay);
        }

        function checkHourly(force) {
          if (!settings.hourlyReminder) return;
          if (document.hidden && !force) return;
          const d = new Date(nowMs());
          const key = hourKeyOf(d);
          const minute = d.getMinutes();
          const target = planReminderMinute(key, minute);
          if (minute !== target) return;
          if (lastRemindedHour === key) return;
          lastRemindedHour = key;
          fireReminder();
        }

        // ------------------------------------------------ timers / lifecycle
        function startCompanionTimers() {
          if (!companionTimer) {
            companionTimer = setInterval(function () {
              try { tickCompanion(); } catch (error) { console.warn('[cozy-room] companion tick failed', error); }
            }, COMPANION_TIMING.tickMs);
          }
          if (!reminderTickTimer) {
            // Minute resolution: 15s keeps HH:02 from being skipped.
            reminderTickTimer = setInterval(function () {
              try { checkHourly(false); } catch (error) { console.warn('[cozy-room] reminder tick failed', error); }
            }, 15000);
          }
          if (!anchorTickTimer) {
            // Keep the card glued to the composer through zoom, scroll and relayout.
            anchorTickTimer = setInterval(function () {
              if (!out || !petWrap) return;
              try { placeCardAtAnchor(); } catch (error) {}
            }, 700);
          }
        }

        function stopCompanionTimers() {
          if (companionTimer) { clearInterval(companionTimer); companionTimer = 0; }
          if (reminderTickTimer) { clearInterval(reminderTickTimer); reminderTickTimer = 0; }
          if (anchorTickTimer) { clearInterval(anchorTickTimer); anchorTickTimer = 0; }
        }

        document.addEventListener('visibilitychange', function () {
          if (document.hidden) {
            hiddenAt = nowMs();
            stopCompanionTimers();
            return;
          }
          if (!hiddenAt) return;
          const gap = nowMs() - hiddenAt;
          hiddenAt = 0;
          // Shift every deadline so coming back never fires a burst of catch-up.
          if (playUntil) playUntil += gap;
          if (edgeSleepAt) edgeSleepAt += gap;
          lastInteractAt += gap;
          if (lastOutAt) lastOutAt += gap;
          if (lastUserTypingAt) lastUserTypingAt += gap;
          reminderPlanKey = '';
          startCompanionTimers();
        });

        // "User is typing" feeds the score. Capture phase, timestamp only — the
        // composer value is never read (TASKS/009 §10).
        document.addEventListener('input', function (event) {
          const t = event.target;
          if (!t) return;
          const tag = String(t.tagName || '').toUpperCase();
          if (tag === 'TEXTAREA'
            || (tag === 'INPUT' && String(t.type || '').toLowerCase() === 'text')
            || t.isContentEditable) {
            lastUserTypingAt = nowMs();
          }
        }, true);

        // Every recall anchors the card above the chat input, not at the last
        // dragged spot: right edge aligned to the input's right edge minus 24px,
        // bottom edge 12px above the input's top edge.
        function visibleInputBox(el) {
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 18 || r.height > 280) return null;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return null;
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        }

        let cachedInputEl = null;
        let cachedInputAt = 0;
        let cachedInputKind = '';

        function walkRoots(root, cb) {
          cb(root);
          const all = root.querySelectorAll('*');
          for (let i = 0; i < all.length; i += 1) {
            if (all[i].shadowRoot) walkRoots(all[i].shadowRoot, cb);
          }
        }

        function deepQuery(selector) {
          const out = [];
          walkRoots(document, function (root) {
            const hits = root.querySelectorAll(selector);
            for (let i = 0; i < hits.length; i += 1) out.push(hits[i]);
          });
          return out;
        }

        function pickLowestInput(nodes) {
          let best = null;
          for (let i = 0; i < nodes.length; i += 1) {
            const rect = visibleInputBox(nodes[i]);
            if (!rect) continue;
            // The composer is the wide editable box sitting low in the window.
            if (rect.bottom < window.innerHeight * 0.45) continue;
            if (!best || rect.bottom > best.rect.bottom
              || (rect.bottom === best.rect.bottom && rect.width > best.rect.width)) {
              best = { el: nodes[i], rect };
            }
          }
          return best;
        }

        function findChatInput() {
          // Reuse the last hit while it is still in the document and visible.
          if (cachedInputEl && cachedInputEl.isConnected) {
            const rect = visibleInputBox(cachedInputEl);
            if (rect) return { el: cachedInputEl, rect, kind: cachedInputKind || 'cached' };
          }
          for (let g = 0; g < CHAT_INPUT_SELECTORS.length; g += 1) {
            const group = CHAT_INPUT_SELECTORS[g];
            let best = pickLowestInput(document.querySelectorAll(group.sel));
            // DSH's composer may live inside a shadow root; fall back to a deep scan.
            if (!best) best = pickLowestInput(deepQuery(group.sel));
            if (best) {
              best.kind = group.kind;
              cachedInputEl = best.el;
              cachedInputKind = best.kind;
              cachedInputAt = Date.now();
              return best;
            }
          }
          // Last resort: any editable box near the bottom, whatever its tag/role.
          const loose = pickLowestInput(deepQuery('[contenteditable],[role="textbox"],textarea,[data-lexical-editor]'));
          if (loose) {
            loose.kind = 'heuristic';
            cachedInputEl = loose.el;
            cachedInputKind = loose.kind;
            cachedInputAt = Date.now();
            return loose;
          }
          return null;
        }

        function findChatElement() {
          const groups = CHAT_INPUT_SELECTORS.map(function (g) { return g.sel; });
          for (let g = 0; g < groups.length; g += 1) {
            const nodes = document.querySelectorAll(groups[g]);
            let best = null;
            for (let i = 0; i < nodes.length; i += 1) {
              const rect = visibleInputBox(nodes[i]);
              if (!rect) continue;
              if (!best || rect.bottom > best.rect.bottom) best = { el: nodes[i], rect };
            }
            if (best) return best;
          }
          return null;
        }

        // Top-left of the chat message column, so the room's clock chip lands in
        // the empty space above the conversation instead of over the window chrome.
        function chatAnchor() {
          const found = findChatElement();
          if (!found) return null;
          let el = found.el.parentElement;
          while (el && el !== document.body) {
            const r = el.getBoundingClientRect();
            if (r.height > 300 && el.scrollHeight > el.clientHeight + 20) {
              return { left: r.left, top: r.top };
            }
            el = el.parentElement;
          }
          return { left: found.rect.left, top: 120 };
        }

        function postAnchor() {
          const a = chatAnchor();
          if (!a) return;
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-anchor', left: a.left, top: a.top }, roomOrigin || '*');
          } catch (error) {}
        }

        function placeCardAtAnchor() {
          if (!petWrap) return null;
          // Once the user drags her somewhere, keep that spot (clamped on resize).
          if (cardPinnedByUser) {
            const left = parseFloat(petWrap.style.left) || 0;
            const top = parseFloat(petWrap.style.top) || 0;
            petWrap.style.left = Math.round(Math.max(12, Math.min(window.innerWidth - PET_W - 12, left))) + 'px';
            petWrap.style.top = Math.round(Math.max(12, Math.min(window.innerHeight - PET_H - 12, top))) + 'px';
            edgeBubblePosition();
            return 'user';
          }
          const input = findChatInput();
          let left;
          let top;
          if (input) {
            left = input.rect.right - PET_W - 24;
            top = input.rect.top - PET_H - 12;
          } else {
            // TASKS/009 §2.3 — no composer found: fall back to the bottom-right
            // corner and warn exactly once (DSH redesigns must not break us).
            left = window.innerWidth - PET_W - 24;
            top = window.innerHeight - PET_H - 96;
            if (!fallbackWarned) {
              fallbackWarned = true;
              console.warn('[cozy-room] chat input not found; edge card falls back to the bottom-right corner');
            }
          }
          left = Math.max(12, Math.min(window.innerWidth - PET_W - 12, left));
          top = Math.max(12, Math.min(window.innerHeight - PET_H - 12, top));
          petWrap.style.left = Math.round(left) + 'px';
          petWrap.style.top = Math.round(top) + 'px';
          edgeBubblePosition();
          return input ? input.kind : 'fallback';
        }

        function isNight() {
          const h = new Date().getHours();
          return h >= 23 || h < 7;
        }
        function clipUrl(name) {
          return BASE + '/assets/webm/' + encodeURIComponent(CLIPS[name]);
        }
        function playPet(name, loop) {
          if (!petVideo || !CLIPS[name]) return;
          petState = name;
          petVideo.loop = !!loop;
          petVideo.src = clipUrl(name);
          const p = petVideo.play();
          if (p && p.catch) p.catch(function () {});
        }
        function petIdle() {
          // Awake on the desktop. The visit ends through tickCompanion()/playUntil,
          // not a fixed timer, so a 10–40 minute stay is never cut short.
          if (companionState === 'edgeSleep') return;
          playEdgeClip('idle', true);
        }

        // Auto-return: 1–5 minutes without interaction and she goes home.
        const AUTO_RETURN = [60000, 300000];
        let autoReturnTimer = 0;
        function autoReturnRange() {
          const o = window.__COZY_AUTO_RETURN;
          if (Array.isArray(o) && o.length === 2) return o;
          return AUTO_RETURN;
        }
        function clearAutoReturn() {
          if (autoReturnTimer) clearTimeout(autoReturnTimer);
          autoReturnTimer = 0;
        }
        function resetAutoReturn() {
          // TASKS/009 §4.2 — visit length is owned by startEdgeStay() + tickCompanion().
          // The legacy 1–5 minute timer is retired here so it cannot cut a
          // 10–40 minute stay short; keep the hook so old call sites stay harmless.
          clearAutoReturn();
        }

        function buildPet() {
          if (petWrap) return;
          const W = 160;
          const H = 180;
          petWrap = document.createElement('div');
          petWrap.id = 'dsh-cozy-pet';
          Object.assign(petWrap.style, {
            position: 'fixed',
            width: W + 'px',
            height: H + 'px',
            overflow: 'hidden',
            zIndex: '2147482500',
            cursor: 'grab',
            touchAction: 'none',
            userSelect: 'none',
            display: 'none',
          });

          // Real position comes from placeCardAtAnchor() on every recall; a drag
          // only moves the card for the current appearance.
          petWrap.style.left = '0px';
          petWrap.style.top = '0px';

          const shadow = document.createElement('div');
          Object.assign(shadow.style, {
            position: 'absolute',
            left: '50%',
            bottom: '2px',
            width: '96px',
            height: '22px',
            transform: 'translateX(-50%)',
            background: 'radial-gradient(ellipse, rgba(40,30,45,.38), rgba(40,30,45,0) 70%)',
            pointerEvents: 'none',
            zIndex: '1',
          });
          petWrap.appendChild(shadow);

          petVideo = document.createElement('video');
          petVideo.id = 'dsh-cozy-pet-video';
          petVideo.muted = true;
          petVideo.autoplay = true;
          petVideo.playsInline = true;
          Object.assign(petVideo.style, {
            position: 'absolute',
            left: '-103px',
            top: '-16px',
            width: '366px',
            height: '206px',
            pointerEvents: 'none',
            background: 'transparent',
            zIndex: '2',
          });
          petVideo.addEventListener('ended', function () {
            petIdle();
          });
          petWrap.appendChild(petVideo);

          const bar = document.createElement('div');
          Object.assign(bar.style, {
            position: 'absolute',
            left: '50%',
            top: '-32px',
            transform: 'translateX(-50%)',
            display: 'none',
            gap: '4px',
            zIndex: '3',
          });
          bar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
          const mk = (text, titleText, fn) => {
            const b = document.createElement('span');
            b.textContent = text;
            b.title = titleText;
            Object.assign(b.style, {
              width: '26px',
              height: '26px',
              borderRadius: '13px',
              display: 'grid',
              placeItems: 'center',
              fontSize: '13px',
              background: 'rgba(20,24,32,.7)',
              border: '1px solid rgba(255,255,255,.16)',
              cursor: 'pointer',
            });
            b.addEventListener('click', function (e) {
              e.stopPropagation();
              resetAutoReturn();
              fn();
            });
            bar.appendChild(b);
          };
          mk('💤', '让她睡觉', function () {
            companionState = 'edgeSleep';
            edgeSleepAt = nowMs();
            playEdgeClip('sleep', true);
          });
          mk('💻', '让她工作', function () { companionState = 'edge'; playPet('code', false); });
          mk('↩', '送回房间', function () { goBack('manual'); });
          petWrap.appendChild(bar);

          petWrap.addEventListener('pointerenter', function () { bar.style.display = 'flex'; });
          petWrap.addEventListener('pointerleave', function () { bar.style.display = 'none'; });

          let dragging = false;
          let moved = 0;
          let startX = 0;
          let startY = 0;
          let baseX = 0;
          let baseY = 0;

          petWrap.addEventListener('pointerdown', function (e) {
            if (e.button !== 0) return;
            noteInteract();
            clearPetTimers();
            dragging = true;
            moved = 0;
            startX = e.clientX;
            startY = e.clientY;
            const r = petWrap.getBoundingClientRect();
            baseX = r.left;
            baseY = r.top;
            try { petWrap.setPointerCapture(e.pointerId); } catch (error) {}
            petWrap.style.cursor = 'grabbing';
          });

          petWrap.addEventListener('pointermove', function (e) {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
            const nx = Math.max(6, Math.min(window.innerWidth - W - 6, baseX + dx));
            const ny = Math.max(6, Math.min(window.innerHeight - H - 6, baseY + dy));
            petWrap.style.left = Math.round(nx) + 'px';
            petWrap.style.top = Math.round(ny) + 'px';
          });

          petWrap.addEventListener('pointerup', function (e) {
            if (!dragging) return;
            dragging = false;
            petWrap.style.cursor = 'grab';
            if (moved < 6) {
              clearPetTimers();
              noteInteract();
              if (companionState === 'edgeSleep') {
                // TASKS/009 §4.4 — petting a sleeping edge card wakes her.
                companionState = 'edge';
                edgeSleepAt = 0;
                if (settings.companionMode === 'auto') startEdgeStay();
                edgeSay('唔…醒了。', 2200);
                playEdgeClip('idle', true);
              } else {
                playPet('wave', false);
              }
            }
            if (moved >= 6) cardPinnedByUser = true;
            // Dragging is intentionally not persisted across recalls.
          });

          document.body.appendChild(petWrap);
        }

        function spawnFx(kind) {
          if (!petWrap || !kind || kind === 'none') return;
          const r = petWrap.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const colors = {
            stars: ['#f0a33a', '#e8607f', '#3fa9e0'],
            hearts: ['#e8607f', '#d94f6e', '#ff7f95'],
            bubbles: ['#3fa9e0', '#7fd3ff', '#9fe3ff'],
            ring: ['#3fa9e0'],
          };
          const palette = colors[kind] || colors.stars;

          // soft glow behind her
          const glow = document.createElement('div');
          Object.assign(glow.style, {
            position: 'fixed',
            left: cx + 'px',
            top: cy + 'px',
            width: '180px',
            height: '180px',
            marginLeft: '-90px',
            marginTop: '-90px',
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(255,255,255,.9), rgba(255,226,170,.35) 45%, rgba(255,220,160,0) 70%)',
            pointerEvents: 'none',
            zIndex: '2147482550',
          });
          document.body.appendChild(glow);
          const glowAnim = glow.animate(
            [
              { transform: 'scale(.35)', opacity: 0 },
              { transform: 'scale(1)', opacity: 1, offset: 0.3 },
              { transform: 'scale(1.9)', opacity: 0 },
            ],
            { duration: 620, easing: 'cubic-bezier(.2,.7,.3,1)' }
          );
          glowAnim.onfinish = () => glow.remove();

          // expanding flash ring (all effects)
          const flash = document.createElement('div');
          Object.assign(flash.style, {
            position: 'fixed',
            left: cx + 'px',
            top: cy + 'px',
            width: '70px',
            height: '70px',
            marginLeft: '-35px',
            marginTop: '-35px',
            borderRadius: '50%',
            border: '2px solid rgba(255,255,255,.95)',
            boxShadow: '0 0 26px rgba(255,222,150,.95)',
            pointerEvents: 'none',
            zIndex: '2147482600',
          });
          document.body.appendChild(flash);
          const flashAnim = flash.animate(
            [
              { transform: 'scale(.25)', opacity: 0 },
              { transform: 'scale(.9)', opacity: 1, offset: 0.18 },
              { transform: 'scale(2.6)', opacity: 0 },
            ],
            { duration: 560, easing: 'cubic-bezier(.2,.7,.3,1)' }
          );
          flashAnim.onfinish = () => flash.remove();

          if (kind === 'ring') {
            const ring = document.createElement('div');
            Object.assign(ring.style, {
              position: 'fixed',
              left: cx + 'px',
              top: cy + 'px',
              width: '56px',
              height: '56px',
              marginLeft: '-28px',
              marginTop: '-28px',
              borderRadius: '50%',
              border: '3px solid ' + palette[0],
              boxShadow: '0 0 22px ' + palette[0],
              pointerEvents: 'none',
              zIndex: '2147482600',
            });
            document.body.appendChild(ring);
            const anim = ring.animate(
              [
                { transform: 'scale(.25)', opacity: 0 },
                { transform: 'scale(.7)', opacity: 0.95, offset: 0.25 },
                { transform: 'scale(3.6)', opacity: 0 },
              ],
              { duration: 820, easing: 'cubic-bezier(.2,.7,.3,1)' }
            );
            anim.onfinish = () => ring.remove();
            return;
          }

          const count = kind === 'bubbles' ? 14 : 20;
          for (let i = 0; i < count; i++) {
            const p = document.createElement('span');
            p.textContent = kind === 'hearts' ? '♥' : kind === 'bubbles' ? '○' : '✦';
            Object.assign(p.style, {
              position: 'fixed',
              left: cx + 'px',
              top: cy + 'px',
              fontSize: (kind === 'bubbles' ? 14 + Math.random() * 14 : 17 + Math.random() * 16) + 'px',
              fontWeight: '600',
              color: palette[i % palette.length],
              pointerEvents: 'none',
              zIndex: '2147482600',
              willChange: 'transform, opacity',
              textShadow: '0 0 2px rgba(255,255,255,.95), 0 1px 6px rgba(120,60,20,.45)',
            });
            document.body.appendChild(p);
            const a = Math.random() * Math.PI * 2;
            const d = kind === 'bubbles' ? 24 + Math.random() * 40 : 40 + Math.random() * 86;
            const dx = kind === 'bubbles' ? (Math.random() - 0.5) * 34 : Math.cos(a) * d;
            const dy = kind === 'bubbles' ? -(52 + Math.random() * 90) : Math.sin(a) * d * 1.25;
            const anim = p.animate(
              [
                { transform: 'translate(-50%, -50%) scale(.3)', opacity: 0 },
                { transform: 'translate(-50%, -50%) scale(1.05)', opacity: 1, offset: 0.12 },
                { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.4 },
                { transform: 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px)) scale(.15)', opacity: 0 },
              ],
              {
                duration: (kind === 'bubbles' ? 1100 : 780) + Math.random() * 520,
                easing: 'cubic-bezier(.2,.7,.3,1)',
              }
            );
            anim.onfinish = () => p.remove();
          }
        }

        let petTimerA = 0;
        let petTimerB = 0;
        function clearPetTimers() {
          if (petTimerA) { clearTimeout(petTimerA); petTimerA = 0; }
          if (petTimerB) { clearTimeout(petTimerB); petTimerB = 0; }
        }
        function greet() {
          clearPetTimers();
          // Edge card: rise into the upper-body idle instead of a standing wave.
          playEdgeClip('appear', true);
          petTimerB = setTimeout(function () {
            petTimerB = 0;
            if (!out) return;
            petIdle();
          }, 1500);
        }

        function setOut(on, opts) {
          opts = opts || {};
          const wasOut = out;
          out = !!on;
          try { localStorage.setItem(OUT_KEY, out ? '1' : '0'); } catch (error) {}
          recall.textContent = out ? '↩' : (roomSleeping ? '💤' : '🐾');
          recall.title = out ? '把她送回壁纸' : (roomSleeping ? '她在睡觉，多点几下' : '把她召到桌面');
          if (out) {
            if (!wasOut) {
              lastOutAt = nowMs();
              lastInteractAt = nowMs();
            }
            buildPet();
            cardPinnedByUser = false;
            placeCardAtAnchor(); // every recall starts from the chat-input anchor
            petWrap.style.display = 'block';
            companionState = 'out';
            idleSwapAt = 0;
            // TASKS/009 §4.1 — rise from below the composer, 300–500ms.
            petWrap.animate(
              [
                { transform: 'translateY(26px) scale(.92)', opacity: 0 },
                { transform: 'translateY(-3px) scale(1.02)', opacity: 1, offset: 0.66 },
                { transform: 'translateY(0) scale(1)', opacity: 1 },
              ],
              { duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)' }
            );
            requestAnimationFrame(function () { spawnFx(settings.fx); });
            if (opts.greet === false) playEdgeClip('appear', true);
            else greet();
            if (edgeTransitionTimer) clearTimeout(edgeTransitionTimer);
            edgeTransitionTimer = setTimeout(function () {
              edgeTransitionTimer = 0;
              if (!out || companionState !== 'out') return;
              companionState = 'edge';
            }, 480);
            resetAutoReturn();
          } else if (petWrap) {
            clearAutoReturn();
            clearPetTimers();
            // Keep the "我回去啦" bubble on screen while the card fades out.
            companionState = 'back';
            playEdgeClip('leave', false);
            spawnFx(settings.fx);
            const leave = petWrap.animate(
              [
                { transform: 'scale(1)', opacity: 1 },
                { transform: 'scale(.72)', opacity: 0 },
              ],
              { duration: 300, easing: 'cubic-bezier(.4,0,.6,1)' }
            );
            leave.onfinish = function () {
              if (out) return;
              petWrap.style.display = 'none';
              companionState = 'room';
              if (petVideo) petVideo.pause();
            };
          }
          postPresence(!out);
        }

        // Keep the card fully visible and above the input when the window resizes.
        window.addEventListener('resize', function () {
          if (out && petWrap) placeCardAtAnchor();
          postAnchor();
        });
        window.addEventListener('scroll', function () {
          if (out && petWrap) placeCardAtAnchor();
        }, true);
        if (window.visualViewport) {
          window.visualViewport.addEventListener('resize', function () {
            if (out && petWrap) placeCardAtAnchor();
          });
        }

        function openLibrary() {
          panel.style.display = 'none';
          buildLibModal();
          libModal.style.display = 'flex';
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-library-request' }, '*');
          } catch (error) {}
          renderLibrary();
        }

        function buildLibModal() {
          if (libModal) return;
          libModal = document.createElement('div');
          libModal.id = 'dsh-cozy-room-library';
          Object.assign(libModal.style, {
            position: 'fixed',
            right: '74px',
            bottom: '18px',
            width: '344px',
            maxHeight: '76vh',
            display: 'none',
            flexDirection: 'column',
            padding: '12px 14px 10px',
            borderRadius: '16px',
            background: 'rgba(18,22,30,.92)',
            color: '#e9edf5',
            font: '12px/1.5 "PingFang SC","Microsoft YaHei",system-ui,sans-serif',
            boxShadow: '0 14px 38px rgba(0,0,0,.42)',
            border: '1px solid rgba(255,255,255,.12)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            zIndex: '2147482990',
          });
          document.body.appendChild(libModal);

          const head = document.createElement('div');
          Object.assign(head.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '8px',
          });
          const t = document.createElement('span');
          t.id = 'cozy-lib-title';
          t.textContent = '动作库';
          Object.assign(t.style, { fontSize: '13px', fontWeight: '600' });
          const x = document.createElement('span');
          x.textContent = '✕';
          Object.assign(x.style, { cursor: 'pointer', opacity: '.65', padding: '2px 4px' });
          x.addEventListener('click', function () { libModal.style.display = 'none'; });
          head.appendChild(t);
          head.appendChild(x);
          libModal.appendChild(head);

          libVideo = document.createElement('video');
          libVideo.id = 'cozy-lib-preview';
          libVideo.muted = true;
          libVideo.loop = true;
          libVideo.playsInline = true;
          Object.assign(libVideo.style, {
            width: '100%',
            height: '132px',
            objectFit: 'contain',
            background: '#0d1016',
            borderRadius: '10px',
            marginBottom: '8px',
          });
          libModal.appendChild(libVideo);

          libCats = document.createElement('div');
          Object.assign(libCats.style, {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '4px',
            marginBottom: '8px',
          });
          libModal.appendChild(libCats);

          libGrid = document.createElement('div');
          Object.assign(libGrid.style, {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '4px',
            overflowY: 'auto',
            maxHeight: '44vh',
            paddingRight: '2px',
          });
          libModal.appendChild(libGrid);

          const hint = document.createElement('div');
          hint.textContent = '点名字：她在房间里做这个动作；上方是预览。';
          Object.assign(hint.style, { marginTop: '8px', opacity: '.5', fontSize: '11px' });
          libModal.appendChild(hint);
        }

        function renderLibrary() {
          if (!libModal) return;
          const title = libModal.querySelector('#cozy-lib-title');
          if (title) title.textContent = '动作库 · ' + library.length + ' 段';
          if (!libCats || !libGrid) return;
          libCats.innerHTML = '';
          const cats = ['全部'].concat(Array.from(new Set(library.map(function (i) { return i.cat; }))));
          cats.forEach(function (cat) {
            const b = document.createElement('span');
            b.textContent = cat;
            const active = cat === libActive;
            Object.assign(b.style, {
              padding: '3px 8px',
              borderRadius: '999px',
              fontSize: '11px',
              cursor: 'pointer',
              background: active ? 'rgba(127,182,224,.35)' : 'rgba(255,255,255,.07)',
              border: '1px solid ' + (active ? 'rgba(127,182,224,.7)' : 'rgba(255,255,255,.12)'),
            });
            b.addEventListener('click', function () {
              libActive = cat;
              renderLibrary();
            });
            libCats.appendChild(b);
          });

          libGrid.innerHTML = '';
          const items = libActive === '全部' ? library : library.filter(function (i) { return i.cat === libActive; });
          if (items.length && libVideo && !libVideo.src) {
            libVideo.src = BASE + '/assets/webm/' + encodeURIComponent(items[0].file);
            const pp = libVideo.play();
            if (pp && pp.catch) pp.catch(function () {});
          }
          items.forEach(function (item) {
            const b = document.createElement('span');
            b.textContent = item.name;
            Object.assign(b.style, {
              padding: '3px 7px',
              borderRadius: '8px',
              fontSize: '11px',
              cursor: 'pointer',
              background: 'rgba(255,255,255,.08)',
              border: '1px solid rgba(255,255,255,.1)',
              whiteSpace: 'nowrap',
            });
            b.addEventListener('click', function () {
              if (libVideo) {
                libVideo.src = BASE + '/assets/webm/' + encodeURIComponent(item.file);
                const p = libVideo.play();
                if (p && p.catch) p.catch(function () {});
              }
              try {
                frame.contentWindow.postMessage({ type: 'cozy-room-action', id: item.id }, '*');
              } catch (error) {}
              b.style.background = 'rgba(127,182,224,.45)';
              setTimeout(function () { b.style.background = 'rgba(255,255,255,.08)'; }, 700);
            });
            libGrid.appendChild(b);
          });
        }

        const gear = roundButton('⚙️', '小蓝的设置');
        gear.addEventListener('click', (event) => {
          event.stopPropagation();
          const opening = panel.style.display === 'none';
          panel.style.display = opening ? 'block' : 'none';
          if (opening && libModal) libModal.style.display = 'none';
        });

        const recall = roundButton('🐾', '把她召到桌面');
        recall.addEventListener('click', (event) => {
          event.stopPropagation();
          if (out) {
            goBack('manual');
            return;
          }
          // TASKS/009 §1 — "room" means she never leaves the wallpaper.
          if (settings.companionMode === 'room') {
            roomBubble('我就在房间里陪你呀。', 4000);
            return;
          }
          if (roomSleeping) {
            wakeClicks += 1;
            if (wakeClicks < wakeNeed) {
              return;
            }
            wakeClicks = 0;
          }
          setOut(true);
          startEdgeStay();
        });

        const home = roundButton('🏠', '进房间玩（Esc 退出）');
        let interactive = false;

        const phoneBtn = roundButton('📱', '她的手机');

        function setInteractive(on) {
          interactive = on;
          frame.style.zIndex = on ? '2147482000' : '-1';
          frame.style.pointerEvents = on ? 'auto' : 'none';
          home.style.background = on ? 'rgba(64,120,200,.85)' : 'rgba(20,24,32,.55)';
          home.textContent = on ? '✕' : '🏠';
          try {
            frame.contentWindow.postMessage({ type: 'cozy-room-mode', interactive: on }, '*');
          } catch (error) {}
          if (on) {
            try {
              frame.contentWindow.focus();
            } catch (error) {}
          }
        }

        home.addEventListener('click', (event) => {
          event.stopPropagation();
          setInteractive(!interactive);
        });

        document.addEventListener('keydown', function (event) {
          if (event.key === 'Escape' && interactive) setInteractive(false);
        });

        ui.appendChild(gear);
        ui.appendChild(recall);
        ui.appendChild(home);
        ui.appendChild(phoneBtn);

﻿        // ------------------------------------------------------------- phone
        // App-level UI: lives in the client so it paints above the room iframe
        // and the chat text. Toggle from the 📱 button.
        const PHONE_KEY = 'cozy-room-phone';
        const phoneData = (function () {
          let d = null;
          try { d = JSON.parse(localStorage.getItem(PHONE_KEY) || 'null'); } catch (error) {}
          if (!d || !Array.isArray(d.messages)) d = { messages: [], unread: 0 };
          if (!Array.isArray(d.achievements)) d.achievements = [];
          return d;
        })();

        function savePhoneData() {
          try { localStorage.setItem(PHONE_KEY, JSON.stringify(phoneData)); } catch (error) {}
        }

        const phoneStyle = document.createElement('style');
        phoneStyle.textContent = [
          '.dsh-phone{position:fixed;right:90px;top:50%;transform:translateY(-50%);width:340px;height:min(620px,86vh);z-index:2147483002;background:#ededed;border-radius:18px;box-shadow:0 18px 50px rgba(0,0,0,.42);display:none;flex-direction:column;overflow:hidden;font:13px/1.45 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}',
          '.dsh-phone.open{display:flex}',
          '.dsh-phone-head{height:48px;flex:none;display:flex;align-items:center;justify-content:center;position:relative;background:#ededed;border-bottom:1px solid #dcdcdc}',
          '.dsh-phone-title{font-weight:600;font-size:15px;color:#191919}',
          '.dsh-phone-close,.dsh-phone-back{position:absolute;top:8px;width:32px;height:32px;border:0;background:transparent;color:#666;font-size:22px;line-height:30px;cursor:pointer}',
          '.dsh-phone-close{right:8px}',
          '.dsh-phone-back{left:6px;display:none}',
          '.dsh-phone-back.show{display:block}',
          '.dsh-phone-home{flex:1;min-height:0;padding:18px 16px;background:linear-gradient(160deg,#dfe9f7,#f4f0ea 62%);display:flex;flex-direction:column}',
          '.dsh-phone-home.hidden,.dsh-phone-chat.hidden{display:none}',
          '.dsh-phone-clock{text-align:center;font-weight:600;font-size:30px;color:#2c3440;letter-spacing:.04em;margin:4px 0 22px}',
          '.dsh-phone-apps{display:grid;grid-template-columns:repeat(3,1fr);gap:18px 8px}',
          '.dsh-phone-app{position:relative;display:flex;flex-direction:column;align-items:center;gap:7px;border:0;background:transparent;cursor:pointer;padding:0;font:inherit;color:inherit}',
          '.dsh-phone-app .ic{width:54px;height:54px;border-radius:14px;background:#fff;display:grid;place-items:center;font-size:26px;box-shadow:0 3px 8px rgba(40,50,70,.12)}',
          '.dsh-phone-app .nm{font-size:11px;color:#3a4250}',
          '.dsh-phone-app.off{opacity:.38;cursor:default}',
          '.dsh-phone-dot{position:absolute;top:-5px;right:6px;min-width:18px;height:18px;border-radius:9px;background:#fa5151;color:#fff;font-size:11px;line-height:18px;text-align:center;padding:0 5px;display:none}',
          '.dsh-phone-dot.on{display:block}',
          '.dsh-phone-hint{margin-top:auto;text-align:center;color:#8a93a3;font-size:11px}',
          '.dsh-phone-ach{flex:1;min-height:0;overflow-y:auto;padding:10px 12px;background:#ededed}',
          '.dsh-phone-ach.hidden{display:none}',
          '.dsh-phone-ach-list{display:flex;flex-direction:column;gap:8px}',
          '.dsh-phone-ach-row{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:10px;background:#fff;opacity:.55}',
          '.dsh-phone-ach-row.on{opacity:1}',
          '.dsh-phone-ach-badge{width:22px;height:22px;border-radius:11px;background:#e6e6e6;color:#999;font-size:12px;line-height:22px;text-align:center;flex:none}',
          '.dsh-phone-ach-row.on .dsh-phone-ach-badge{background:#07c160;color:#fff}',
          '.dsh-phone-ach-row b{display:block;font-size:13px;color:#1a1a1a}',
          '.dsh-phone-ach-row span{display:block;font-size:11px;color:#8a8a8a;margin-top:2px}',
          '.dsh-phone-chat{flex:1;min-height:0;display:flex;flex-direction:column}',
          '.dsh-phone-list{flex:1;overflow-y:auto;padding:10px 10px 14px}',
          '.dsh-phone-time{text-align:center;margin:10px 0 6px;color:#9a9a9a;font-size:11px}',
          '.dsh-phone-row{display:flex;align-items:flex-start;gap:8px;margin:6px 0}',
          '.dsh-phone-row.me{justify-content:flex-end}',
          '.dsh-phone-av{flex:none;width:30px;height:30px;border-radius:50%;background:linear-gradient(135deg,#9fc6ff,#5b8dd6);color:#fff;font-size:12px;line-height:30px;text-align:center}',
          '.dsh-phone-tag{display:block;font-size:10px;line-height:1.25;color:#7b8794;margin:0 0 3px;letter-spacing:.2px}',
          '.dsh-phone-txt{display:block}',
          '.dsh-phone-bub{max-width:212px;padding:8px 10px;border-radius:8px;background:#fff;color:#1a1a1a;word-break:break-word}',
          '.dsh-phone-row.me .dsh-phone-bub{background:#95ec69}',
          '.dsh-phone-foot{flex:none;display:flex;gap:8px;padding:8px;background:#f7f7f7;border-top:1px solid #dcdcdc}',
          '.dsh-phone-foot input{flex:1;height:34px;border-radius:6px;border:1px solid #ddd;padding:0 10px;font:13px inherit;outline:none}',
          '.dsh-phone-send{height:34px;padding:0 12px;border:0;border-radius:6px;background:#07c160;color:#fff;font:600 13px inherit;cursor:pointer}',
          // TASKS/010 — books / videos / purse views. Same palette as existing apps.
          '.dsh-phone-page{flex:1;min-height:0;display:flex;flex-direction:column;background:#ededed;color:#1a1a1a}',
          '.dsh-phone-page.hidden{display:none}',
          '.dsh-phone-pagebar{flex:none;display:flex;align-items:center;gap:6px;padding:8px 10px;background:#f7f7f7;border-bottom:1px solid #dcdcdc}',
          '.dsh-phone-pagebar input{flex:1;min-width:0;height:30px;border:1px solid #ddd;border-radius:6px;padding:0 8px;font:12px inherit;outline:none}',
          '.dsh-phone-pagebar button{height:30px;padding:0 9px;border:0;border-radius:6px;background:#07c160;color:#fff;font:600 12px inherit;cursor:pointer;white-space:nowrap}',
          '.dsh-phone-pagebar button.ghost{background:#fff;color:#57606a;border:1px solid #ddd}',
          '.dsh-phone-scroll{flex:1;min-height:0;overflow-y:auto;padding:10px 12px 16px}',
          '.dsh-phone-tip{color:#8a93a3;font-size:12px;text-align:center;padding:10px 4px}',
          '.dsh-phone-card{background:#fff;border-radius:10px;padding:11px 12px;margin-bottom:9px;box-shadow:0 1px 3px rgba(0,0,0,.05)}',
          '.dsh-phone-rowline{display:flex;align-items:center;gap:9px}',
          '.dsh-phone-cover{width:42px;height:56px;flex:none;border-radius:5px;display:grid;place-items:center;color:#fff;font-size:11px;text-align:center;line-height:1.2;padding:3px;word-break:break-all}',
          '.dsh-phone-grow{flex:1;min-width:0}',
          '.dsh-phone-grow b{display:block;font-size:13px;color:#1a1a1a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '.dsh-phone-grow small{color:#9a9a9a;font-size:11px}',
          '.dsh-phone-bar{height:5px;border-radius:3px;background:#eee;margin-top:7px;overflow:hidden}',
          '.dsh-phone-bar i{display:block;height:100%;background:#07c160}',
          '.dsh-phone-acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
          '.dsh-phone-acts button{padding:5px 9px;border:1px solid #d8e5dc;background:#f4fbf6;color:#2b7a4b;border-radius:6px;font:12px inherit;cursor:pointer}',
          '.dsh-phone-acts button.warn{border-color:#f0d7a8;background:#fff8e9;color:#9a6b16}',
          '.dsh-phone-acts button.danger{border-color:#f3c9c9;background:#fff4f4;color:#b23b3b}',
          '.dsh-phone-note{background:#fafafa;border-left:3px solid #9fc6ff;border-radius:5px;padding:8px 10px;margin:7px 0;font-size:12px;color:#333}',
          '.dsh-phone-note p{margin:3px 0;word-break:break-word}',
          '.dsh-phone-note .k{color:#8a93a3}',
          '.dsh-phone-day{color:#9a9a9a;font-size:11px;margin:12px 2px 6px}',
          '.dsh-phone-link{color:#576b95;font-size:12px;word-break:break-all}',
          '.dsh-phone-bal{text-align:center;padding:14px 0 6px;color:#333}',
          '.dsh-phone-bal b{display:block;font-size:32px;color:#d4a017}',
          '.dsh-phone-bal span{color:#8a93a3;font-size:12px}',
          '.dsh-phone-amt{display:flex;align-items:center;gap:6px;margin:8px 0}',
          '.dsh-phone-amt input{width:64px;height:30px;border:1px solid #ddd;border-radius:6px;padding:0 8px;font:13px inherit}',
          // 视频页：她自己去刷 / 你派活 / 看过的
          '.dsh-phone-tabs{flex:none;display:flex;gap:6px;padding:8px 10px 6px;background:#ededed}',
          '.dsh-phone-tab{flex:1;height:30px;border:1px solid #dfe3e8;background:#fff;border-radius:15px;font:12px inherit;color:#57606a;cursor:pointer;padding:0}',
          '.dsh-phone-tab.on{background:#07c160;border-color:#07c160;color:#fff;font-weight:600}',
          '.dsh-phone-stat{display:flex;gap:6px;flex-wrap:wrap;font-size:11px;color:#8a93a3;margin-bottom:8px}',
          '.dsh-phone-stat span{background:#fff;border-radius:6px;padding:4px 7px}',
          '.dsh-phone-stat span b{color:#1a1a1a;font-weight:600}',
          '.dsh-phone-chips{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 8px}',
          '.dsh-phone-chip{padding:4px 9px;border:1px solid #d8e5dc;background:#f4fbf6;color:#2b7a4b;border-radius:12px;font:11px inherit;cursor:pointer}',
          '.dsh-phone-form{display:flex;gap:6px 8px;align-items:center;flex-wrap:wrap}',
          '.dsh-phone-form input,.dsh-phone-form select{height:32px;border:1px solid #ddd;border-radius:6px;padding:0 8px;font:13px inherit;background:#fff}',
          '.dsh-phone-form input[name="topic"]{flex:1 1 100%;min-width:0}',
          '.dsh-phone-form input[type="number"]{width:58px}',
          '.dsh-phone-fld{display:inline-flex;align-items:center;gap:4px;flex:none}',
          '.dsh-phone-form label{font-size:11px;color:#8a93a3}',
          '.dsh-phone-form button{margin-left:auto}',
          '.dsh-phone-lvl{font-size:10px;padding:1px 5px;border-radius:4px;background:#eef2f6;color:#57606a;margin-left:4px}',
          '.dsh-phone-lvl.must{background:#e8f6ee;color:#2b7a4b}',
          '.dsh-phone-lvl.skip{background:#f3f0ec;color:#8a7a68}',
          '.dsh-phone-task{display:flex;align-items:center;gap:6px;font-size:12px;color:#333;padding:6px 0;border-bottom:1px dashed #eee}',
          '.dsh-phone-task:last-child{border-bottom:0}',
          '.dsh-phone-task em{font-style:normal;color:#9a9a9a;font-size:11px}',
          // 白底卡片里的字必须自己带颜色：外层是深色主题，不写就是白字看不见
          '.dsh-phone-card,.dsh-phone-card p{color:#3a4149}',
          '.dsh-phone-card b{display:block;font-size:13px;font-weight:600;color:#1a1a1a;line-height:1.35}',
          '.dsh-phone-card small{display:block;font-size:11px;color:#9a9a9a;margin-top:2px}',
          '.dsh-phone-card .dsh-phone-acts{margin-top:8px;display:flex;gap:6px}',
          '.dsh-phone-form input::placeholder,.dsh-phone-form select,.dsh-phone-form input{color:#1a1a1a}',
          '.dsh-phone-form input::placeholder{color:#b3b9c4}',
          '.dsh-phone-form button{height:32px;border:0;border-radius:6px;background:#07c160;color:#fff;font:600 12px inherit;padding:0 14px;cursor:pointer}',
          '.dsh-phone-form button[disabled]{background:#c2e5cf;cursor:default}',
          '.dsh-feed{padding-bottom:8px}',
          '.dsh-feed-item{padding:10px 0;border-bottom:1px solid #f0f1f3;cursor:pointer}',
          '.dsh-feed-item:last-child{border-bottom:0}',
          '.dsh-feed-cover{position:relative;width:100%;aspect-ratio:16/9;border-radius:8px;overflow:hidden;background:#e8ebef}',
          '.dsh-feed-cover img{width:100%;height:100%;object-fit:cover;display:block}',
          '.dsh-feed-ph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#b6bcc4;font-size:11px;letter-spacing:1px}',
          '.dsh-feed-open{position:absolute;right:6px;top:6px;width:22px;height:22px;border-radius:11px;background:rgba(0,0,0,.55);color:#fff;font-size:12px;display:flex;align-items:center;justify-content:center;cursor:pointer;line-height:1}',
          '.dsh-feed-dur{position:absolute;right:6px;bottom:6px;background:rgba(0,0,0,.62);color:#fff;font-size:10px;padding:1px 5px;border-radius:4px;line-height:1.5}',
          '.dsh-feed-title{font-size:13px;line-height:1.4;color:#1a1a1a;margin-top:7px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
          '.dsh-feed-sub{font-size:11px;color:#9a9a9a;margin-top:4px;display:flex;gap:6px;align-items:center}',
          '.dsh-feed-tag{font-size:10px;color:#2b7a4b;background:#f0f9f4;border:1px solid #dbeade;border-radius:4px;padding:0 5px}',
          '.dsh-feed-empty{color:#9a9a9a;font-size:12px;text-align:center;padding:26px 0;line-height:1.6}',
          '.dsh-phone-open{margin-top:7px;border:0;background:none;color:#2b7a4b;font:12px inherit;padding:0;cursor:pointer}',
          // 日志页：她自己写的那一篇 + 当天的流水
          '.dsh-diary-day{cursor:pointer;display:block;width:100%;text-align:left;border:0;font:inherit;background:#fff;border-radius:10px;padding:11px 12px;margin-bottom:9px;box-shadow:0 1px 3px rgba(0,0,0,.05)}',
          '.dsh-diary-day.on{outline:1px solid #cfe0d5}',
          '.dsh-diary-day .k{font-size:11px;color:#9a9a9a;display:flex;justify-content:space-between;gap:8px}',
          '.dsh-diary-day b{display:block;font-size:14px;color:#1f2937;margin:4px 0 3px;line-height:1.35}',
          '.dsh-diary-day span.sm{display:block;font-size:12px;color:#6b7280;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
          '.dsh-diary-chips{display:flex;gap:5px;flex-wrap:wrap;margin-top:7px}',
          '.dsh-diary-chip{font-size:10px;color:#57606a;background:#f2f4f7;border-radius:8px;padding:1px 6px}',
          '.dsh-phone-search{padding:7px 12px 3px;background:#f7f7f7}',
          '.dsh-phone-search input{width:100%;box-sizing:border-box;border:0;background:#fff;border-radius:9px;padding:7px 11px;font-size:12.5px;color:#333;box-shadow:0 1px 2px rgba(0,0,0,.05);outline:none}',
          '.dsh-phone-search input::placeholder{color:#b3b3b3}',
          '.dsh-diary-paper{background:#fbf7ef;border-radius:10px;padding:14px 15px;margin:10px 0 12px;box-shadow:0 1px 3px rgba(0,0,0,.06);color:#3b342c}',
          '.dsh-diary-paper h4{margin:0 0 8px;font-size:15px;color:#2f2a23;font-weight:600;line-height:1.4}',
          '.dsh-diary-paper p{margin:0 0 10px;font-size:13px;line-height:1.75;white-space:pre-wrap}',
          '.dsh-diary-paper p:last-child{margin-bottom:0}',
          '.dsh-diary-share{background:#eef6f0;border-left:3px solid #7a9e7e;border-radius:6px;padding:9px 11px;margin:0 0 12px;font-size:12.5px;color:#3d5442;line-height:1.6}',
          '.dsh-diary-share i{display:block;font-style:normal;font-size:10.5px;color:#7a9e7e;margin-bottom:3px}',
          '.dsh-diary-ev{display:flex;gap:8px;align-items:flex-start;padding:7px 0;border-bottom:1px dashed #eee;font-size:12px;color:#3a4149}',
          '.dsh-diary-ev:last-child{border-bottom:0}',
          '.dsh-diary-ev .t{flex:none;width:38px;color:#9a9a9a;font-size:11px;line-height:1.6}',
          '.dsh-diary-ev .i{flex:none;font-size:13px;line-height:1.5}',
          '.dsh-diary-ev .b{flex:1;min-width:0;line-height:1.55}',
          '.dsh-diary-ev .b b{display:block;font-weight:600;color:#1f2937;font-size:12px}',
          '.dsh-diary-ev .b small{display:block;color:#8a93a3;font-size:11px;margin-top:2px;line-height:1.5}',
          '.dsh-diary-mem{font-size:11px;color:#7a9e7e;margin:10px 2px 0}',
        ].join('');
        document.head.appendChild(phoneStyle);

        let phoneEl = null;
        let phoneView = 'home';
        let phoneBadge = null;
        // TASKS/010 state
        let phoneBookFileInput = null;
        const studyState = { books: [], book: null, video: null, videos: [], purse: { balance: 0, entries: [] }, studyModel: 'zhipu-flash', nextPick: null, readMsg: '' };

        let typingTimer = 0;

        function setPhoneTitle(text) {
          const t = phoneEl && phoneEl.querySelector('.dsh-phone-title');
          if (t) t.textContent = text;
        }

        function startTyping() {
          setPhoneTitle('对方正在输入…');
          clearTimeout(typingTimer);
          typingTimer = setTimeout(function () {
            typingTimer = 0;
            setPhoneTitle('她');
          }, 9000);
        }

        function stopTyping() {
          clearTimeout(typingTimer);
          typingTimer = 0;
          setPhoneTitle('她');
        }

        function fmtPhoneTime(ts) {
          const d = new Date(ts);
          return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        }

        function phoneUnread() {
          return phoneData.unread || 0;
        }

        function refreshPhoneBadge() {
          const n = phoneUnread();
          if (phoneBadge) {
            phoneBadge.textContent = n ? (n > 99 ? '99+' : String(n)) : '';
            phoneBadge.classList.toggle('on', n > 0);
          }
        }

        function renderPhone() {
          if (!phoneEl) return;
          const list = phoneEl.querySelector('.dsh-phone-list');
          if (!list) return;
          const msgs = phoneData.messages.slice(-60);
          list.innerHTML = '';
          if (!msgs.length) {
            const empty = document.createElement('div');
            empty.className = 'dsh-phone-time';
            empty.textContent = '还没有消息。她大概在房间里发呆。';
            list.appendChild(empty);
          }
          let last = 0;
          msgs.forEach(function (m) {
            if (!last || m.ts - last > 5 * 60 * 1000) {
              const t = document.createElement('div');
              t.className = 'dsh-phone-time';
              t.textContent = fmtPhoneTime(m.ts);
              list.appendChild(t);
            }
            last = m.ts;
            const row = document.createElement('div');
            row.className = 'dsh-phone-row ' + (m.from === 'me' ? 'me' : 'her');
            if (m.from !== 'me') {
              const av = document.createElement('div');
              av.className = 'dsh-phone-av';
              av.textContent = '蓝';
              row.appendChild(av);
            }
            const b = document.createElement('div');
            b.className = 'dsh-phone-bub';
            if (m.tag) {
              const tg = document.createElement('span');
              tg.className = 'dsh-phone-tag';
              tg.textContent = m.tag;
              if (m.tagTitle) tg.title = m.tagTitle;
              b.appendChild(tg);
            }
            const tx = document.createElement('span');
            tx.className = 'dsh-phone-txt';
            tx.textContent = m.text;
            b.appendChild(tx);
            row.appendChild(b);
            list.appendChild(row);
          });
          list.scrollTop = list.scrollHeight;
          refreshPhoneBadge();
        }

        function addPhoneMessage(text, from, tag, tagTitle) {
          const t = String(text || '').trim();
          if (!t) return;
          const msg = { from: from || 'her', text: t, ts: Date.now() };
          // 她「看视频」「看书」时说的话，聊天里带个小标签，别跟普通闲聊混在一起
          if (tag) {
            msg.tag = String(tag);
            if (tagTitle) msg.tagTitle = String(tagTitle);
          }
          phoneData.messages.push(msg);
          if (phoneData.messages.length > 200) phoneData.messages.splice(0, phoneData.messages.length - 200);
          if ((from || 'her') === 'her' && !(phoneEl && phoneEl.classList.contains('open'))) phoneData.unread += 1;
          if ((from || 'her') === 'her' && typingTimer) stopTyping();
          savePhoneData();
          renderPhone();
        }

        function renderAchievements() {
          if (!phoneEl) return;
          const list = phoneEl.querySelector('.dsh-phone-ach-list');
          if (!list) return;
          const items = phoneData.achievements || [];
          list.innerHTML = '';
          if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'dsh-phone-time';
            empty.textContent = '还没有成就';
            list.appendChild(empty);
            return;
          }
          items.forEach(function (a) {
            const row = document.createElement('div');
            row.className = 'dsh-phone-ach-row' + (a.unlocked ? ' on' : '');
            const badge = document.createElement('span');
            badge.className = 'dsh-phone-ach-badge';
            badge.textContent = a.unlocked ? '✓' : '○';
            const box = document.createElement('div');
            const name = document.createElement('b');
            name.textContent = a.name;
            const desc = document.createElement('span');
            desc.textContent = a.desc;
            box.appendChild(name);
            box.appendChild(desc);
            row.appendChild(badge);
            row.appendChild(box);
            list.appendChild(row);
          });
        }

        function showAchievements() {
          phoneView = 'ach';
          if (!phoneEl) return;
          phoneEl.querySelector('.dsh-phone-home').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-chat').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-ach').classList.remove('hidden');
          phoneEl.querySelector('.dsh-phone-back').classList.add('show');
          setPhoneTitle('成就');
          renderAchievements();
        }

        // -------------------------------------------------- TASKS/010 study UI
        async function studyApi(path, options) {
          try {
            const opts = Object.assign({ cache: 'no-store' }, options || {});
            const res = await fetch(BASE + path, opts);
            const data = await res.json();
            return { status: res.status, data: data };
          } catch (error) {
            return { status: 0, data: { ok: false, message: '连不上房间服务：' + (error && error.message) } };
          }
        }
        function studyPost(path, body) {
          return studyApi(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        }
        function setStudyTitle(text) { setPhoneTitle(text); }
        function showStudyPage(name) {
          phoneView = name;
          if (!phoneEl) return;
          phoneEl.querySelector('.dsh-phone-home').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-chat').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-ach').classList.add('hidden');
          phoneEl.querySelectorAll('[data-page]').forEach(function (p) { p.classList.toggle('hidden', p.getAttribute('data-page') !== name); });
          phoneEl.querySelector('.dsh-phone-back').classList.add('show');
        }
        function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
        function coverColor(seed) {
          const palette = ['#7a9e7e', '#5b8dd6', '#c98b5e', '#9b7fc4', '#d1697a', '#4a9d9d'];
          let h = 0;
          for (let i = 0; i < String(seed).length; i += 1) h = (h * 31 + String(seed).charCodeAt(i)) >>> 0;
          return palette[h % palette.length];
        }
        function dayLabel(ts) {
          const d = new Date(ts);
          const now = new Date();
          const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
          if (ts >= startOfToday) return '今天';
          if (ts >= startOfToday - 86400000) return '昨天';
          return (d.getMonth() + 1) + '月' + d.getDate() + '日';
        }
        function showTip(body, text) {
          if (!body) return;
          const tip = document.createElement('div');
          tip.className = 'dsh-phone-tip';
          tip.textContent = text;
          body.appendChild(tip);
        }
        function clearBody(body) { if (body) body.innerHTML = ''; }

        // ---- give money: shared by book notes and video notes
        function giveMoneyUI(host, refType, refId, refTitle) {
          if (!host) return;
          const box = document.createElement('div');
          box.className = 'dsh-phone-amt';
          box.innerHTML = '<span style="font-size:12px;color:#8a93a3">给零花钱</span>' +
            '<input type="number" min="1" step="1" value="5" aria-label="金额">' +
            '<input type="text" placeholder="原因（可不填）" style="flex:1;min-width:0;height:30px;border:1px solid #ddd;border-radius:6px;padding:0 8px;font:12px inherit" maxlength="60">' +
            '<button class="dsh-phone-give" style="height:30px;padding:0 10px;border:0;border-radius:6px;background:#d4a017;color:#fff;font:600 12px inherit;cursor:pointer">给</button>';
          host.appendChild(box);
          box.querySelector('.dsh-phone-give').addEventListener('click', async function () {
            const amount = Number(box.querySelector('input[type=number]').value);
            const reason = box.querySelector('input[type=text]').value.trim();
            const btn = box.querySelector('.dsh-phone-give');
            btn.disabled = true; btn.textContent = '…';
            const r = await studyPost('/purse/give', { amount: amount, reason: reason, refType: refType, refId: refId, refTitle: refTitle });
            btn.disabled = false; btn.textContent = '给';
            if (!r.data.ok) { setStudyTitle('给零花钱失败'); setTimeout(function () { setStudyTitle(phoneView === 'books' || phoneView === 'book' ? '看书' : '她'); }, 1800); return; }
            studyState.purse = { balance: r.data.balance, entries: r.data.entries };
            box.innerHTML = '<span style="color:#2b7a4b;font-size:12px">✓ 已给 ' + esc(amount) + '，余额 ' + esc(r.data.balance) + '</span>';
          });
        }

        // ---- books: shelf -> book detail -> read / whole summary
        async function loadBooks() {
          const body = phoneEl && phoneEl.querySelector('[data-role="books-body"]');
          clearBody(body); showTip(body, '加载书架…');
          const r = await studyApi('/books');
          if (!r.data.ok) { showTip(body, '书架加载失败：' + (r.data.message || r.status)); return; }
          studyState.books = r.data.books || [];
          // 她现在想读哪一本（宿主本地算的，不花模型）——书架顶上那一句
          try {
            const n = await studyApi('/books/next');
            studyState.nextPick = (n.data && n.data.ok && n.data.pick) || null;
          } catch (error) { studyState.nextPick = null; }
          renderShelf();
        }
        function renderShelf() {
          const body = phoneEl && phoneEl.querySelector('[data-role="books-body"]');
          if (!body) return;
          phoneEl.querySelector('[data-role="books-title"]').innerHTML = '<b>书架</b>';
          body.innerHTML = '';
          if (!studyState.books.length) {
            showTip(body, '书架还是空的。点右上「＋上传」放一本 txt / md / epub 进来。');
            return;
          }
          // 她自己挑的书：哪本、为什么、读了多少
          const pick = studyState.nextPick;
          if (pick) {
            const head = document.createElement('div');
            head.className = 'dsh-phone-card';
            head.innerHTML = '<small style="color:#8a93a3">她现在想读</small>' +
              '<div class="dsh-phone-rowline" style="margin-top:6px">' +
              '<div class="dsh-phone-cover" style="background:' + coverColor(pick.id) + '">' + esc(String(pick.title).slice(0, 8)) + '</div>' +
              '<div class="dsh-phone-grow"><b>' + esc(pick.title) + '</b>' +
              '<small>“' + esc(pick.why || '') + '” · 接着读到 ' + pick.cursor + '/' + pick.chunks + '</small></div></div>' +
              '<div class="dsh-phone-acts"><button data-pk="read">让她读这段</button><button data-pk="open">看看这本</button></div>';
            head.addEventListener('click', function (e) {
              const b = e.target.closest('[data-pk]');
              if (!b) return;
              if (b.getAttribute('data-pk') === 'open') { openBook(pick.id); return; }
              b.disabled = true; b.textContent = '她在读…';
              triggerSelfRead(true).then(function () { renderShelf(); });
            });
            body.appendChild(head);
          }
          studyState.books.forEach(function (b) {
            const pct = b.chunks ? Math.round((b.cursor / b.chunks) * 100) : 0;
            const card = document.createElement('div');
            card.className = 'dsh-phone-card';
            card.innerHTML = '<div class="dsh-phone-rowline">' +
              '<div class="dsh-phone-cover" style="background:' + coverColor(b.id) + '">' + esc(b.title.slice(0, 8)) + '</div>' +
              '<div class="dsh-phone-grow"><b>' + esc(b.title) + '</b><small>' + esc(b.format.toUpperCase()) + ' · ' + b.totalChars + ' 字 · ' + b.chunks + ' 块 · 读到 ' + b.cursor + '/' + b.chunks + '</small>' +
              '<div class="dsh-phone-bar"><i style="width:' + pct + '%"></i></div></div></div>';
            card.addEventListener('click', function () { openBook(b.id); });
            body.appendChild(card);
          });
          if (studyState.readMsg) {
            const m = document.createElement('div');
            m.className = 'dsh-phone-note';
            m.textContent = studyState.readMsg;
            body.appendChild(m);
          }
        }
        async function openBook(id) {
          const r = await studyApi('/books/' + encodeURIComponent(id) + '/notes');
          if (!r.data.ok) { setStudyTitle('打开失败'); return; }
          const book = studyState.books.find(function (b) { return b.id === id; }) || { id: id, title: id, cursor: r.data.cursor, chunks: r.data.chunks };
          book.cursor = r.data.cursor; book.chunks = r.data.chunks;
          studyState.book = book;
          renderBook();
        }
        function renderBook() {
          const body = phoneEl && phoneEl.querySelector('[data-role="books-body"]');
          const book = studyState.book;
          if (!body || !book) return;
          showStudyPage('books');
          phoneEl.querySelector('[data-role="books-title"]').innerHTML = '<b>' + esc(book.title.slice(0, 10)) + '</b>';
          body.innerHTML = '';
          const head = document.createElement('div');
          head.className = 'dsh-phone-card';
          const done = book.cursor >= book.chunks;
          head.innerHTML = '<b>' + esc(book.title) + '</b><div class="dsh-phone-bar"><i style="width:' + (book.chunks ? Math.round(book.cursor / book.chunks * 100) : 0) + '%"></i></div>' +
            '<small style="color:#9a9a9a">' + (done ? '已读完' : '读到 ' + book.cursor + ' / ' + book.chunks) + '</small>' +
            '<div class="dsh-phone-acts">' +
            '<button data-bk="read">' + (done ? '让她再读（总结）' : '让她读一章') + '</button>' +
            '<button data-bk="stop">让她别看了</button>' +
            '<button data-bk="whole" class="warn">整书总结</button>' +
            '<button data-bk="delete" class="danger">删书</button></div>';
          head.addEventListener('click', function (e) {
            const b = e.target.closest('[data-bk]');
            if (!b) return;
            const a = b.getAttribute('data-bk');
            if (a === 'read') readChapter(false);
            else if (a === 'stop') { stopReadSession(); setStudyTitle('让她合上书了'); setTimeout(function () { setStudyTitle('看书'); }, 1500); }
            else if (a === 'whole') readChapter(true);
            else if (a === 'delete') deleteBook();
          });
          body.appendChild(head);
          const notes = book.notes || [];
          if (!notes.length) showTip(body, '还没有笔记。点「让她读一章」。');
          notes.slice().reverse().forEach(function (n) {
            const div = document.createElement('div');
            div.className = 'dsh-phone-note';
            div.innerHTML = '<p><span class="k">' + (n.chunk === -1 ? '整书总结' : '第 ' + (n.chunk + 1) + ' 块') + ' · ' + esc(n.model || '') +
                (n.stance ? ' · ' + (n.stance === '喜欢' ? '👍 喜欢' : n.stance === '不喜欢' ? '👎 不喜欢' : '😐 一般') : '') + '</span></p>' +
              '<p><span class="k">讲了：</span>' + esc(n.what || n.summary) + '</p>' +
              (n.quote ? '<p><span class="k">摘抄：</span>' + esc(n.quote) + '</p>' : '') +
              '<p><span class="k">想法：</span>' + esc(n.feel || n.thought) + '</p>' +
              (n.self ? '<p><span class="k">落回我自己：</span>' + esc(n.self) + '</p>' : '');
            giveMoneyUI(div, 'book', book.id, book.title);
            body.appendChild(div);
          });
          const ask = document.createElement('div');
          ask.className = 'dsh-phone-card';
          ask.innerHTML = '<small style="color:#8a93a3">想让她看新书？</small><div class="dsh-phone-acts"><button data-bk="ask">复制请求到聊天</button></div>';
          ask.addEventListener('click', function (e) {
            if (!e.target.closest('[data-bk="ask"]')) return;
            const line = '帮我找一本《' + book.title + '》这类书，我想让她读一读。';
            try { navigator.clipboard && navigator.clipboard.writeText(line); } catch (error) {}
            addPhoneMessage(line, 'me');
            setStudyTitle('请求已复制到聊天');
            setTimeout(function () { setStudyTitle('看书'); }, 1500);
          });
          body.appendChild(ask);
        }
        function postRoomRead(on) {
          try {
            if (frame && frame.contentWindow) {
              frame.contentWindow.postMessage({ type: 'cozy-room-read', on: !!on }, roomOrigin || '*');
            }
          } catch (error) {}
        }

        // ---------------------------------------------- 她正在看视频 → 房间里刷视频
        // 只看「有没有在看」这一件事（不跟播放进度），房间那头自己轮播动作。
        let watchingNow = null;
        function postRoomWatching(on) {
          try {
            if (frame && frame.contentWindow) {
              frame.contentWindow.postMessage(
                { type: 'cozy-room-watching', on: !!on, minMs: 120000, maxMs: 900000 },
                roomOrigin || '*'
              );
            }
          } catch (error) {}
        }
        async function pollWatchLive() {
          if (document.hidden) return;
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 4000);
            const res = await fetch(BASE + '/watch/live', { signal: ctrl.signal, cache: 'no-store' });
            clearTimeout(timer);
            if (!res.ok) return;
            const data = await res.json();
            const busy = !!(data && data.busy);
            if (busy === watchingNow) return;
            watchingNow = busy;
            postRoomWatching(busy);
          } catch (error) {}
        }
        if (!window.__cozyWatchLiveTimer) {
          window.__cozyWatchLiveTimer = setInterval(() => {
            try { pollWatchLive(); } catch (error) {}
          }, 20000);
          setTimeout(() => { try { pollWatchLive(); } catch (error) {} }, 3000);
        }

        let readSessionTimer = 0;
        function startReadSession() {
          postRoomRead(true);
          if (readSessionTimer) { clearTimeout(readSessionTimer); readSessionTimer = 0; }
          // One reading session lasts 10–20 minutes; she stays in the book.
          const ms = window.__cozyReadMs || (10 * 60 * 1000 + Math.random() * 10 * 60 * 1000);
          readSessionTimer = setTimeout(function () {
            readSessionTimer = 0;
            postRoomRead(false);
            // 读完这一章不再往聊天里插一句：做过的事只进她的日志，除非她自己想开口。
          }, ms);
        }
        function stopReadSession() {
          if (readSessionTimer) { clearTimeout(readSessionTimer); readSessionTimer = 0; }
          postRoomRead(false);
        }

        async function readChapter(whole) {
          const body = phoneEl && phoneEl.querySelector('[data-role="books-body"]');
          const book = studyState.book;
          if (!book) return;
          setStudyTitle(whole ? '她在总结整本书…' : '她在读这一章…');
          startReadSession();
          const r = await studyPost('/books/' + encodeURIComponent(book.id) + '/read', { studyModel: studyState.studyModel });
          if (!r.data.ok) {
            setStudyTitle('读失败了');
            showTip(body, '模型失败：' + (r.data.message || r.data.reason || r.status) + '（没有写入假笔记）');
            setTimeout(function () { setStudyTitle('看书'); }, 2600);
            return;
          }
          setStudyTitle('读好了');
          book.cursor = r.data.cursor;
          book.chunks = r.data.chunks;
          book.notes = book.notes || [];
          book.notes.push(r.data.note);
          renderBook();
          // 笔记存在书里、也会进当晚的日志；聊天里不再自动播一句。
          setTimeout(function () { setStudyTitle('看书'); }, 1500);
        }
        async function deleteBook() {
          const book = studyState.book;
          if (!book) return;
          if (!window.confirm('确定删掉《' + book.title + '》和它的所有笔记吗？')) return;
          await studyApi('/books/' + encodeURIComponent(book.id), { method: 'DELETE' });
          studyState.book = null;
          showBookShelf();
        }
        function pickBookFile() { if (phoneBookFileInput) phoneBookFileInput.click(); }
        async function uploadBook(file) {
          setStudyTitle('正在上传…');
          const body = phoneEl && phoneEl.querySelector('[data-role="books-body"]');
          const dataBase64 = await new Promise(function (resolve, reject) {
            const reader = new FileReader();
            reader.onload = function () { resolve(String(reader.result || '').split(',')[1] || ''); };
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const r = await studyPost('/books/upload', { name: file.name, dataBase64: dataBase64 });
          if (!r.data.ok) {
            setStudyTitle('上传失败');
            showTip(body, '上传失败：' + (r.data.message || r.status));
            setTimeout(function () { setStudyTitle('看书'); }, 2200);
            return;
          }
          setStudyTitle('上架成功');
          studyState.book = r.data.book;
          studyState.books = studyState.books.concat([r.data.book]);
          renderBook();
          setTimeout(function () { setStudyTitle('看书'); }, 1500);
        }
        function showBookShelf() {
          studyState.book = null;
          showStudyPage('books');
          setStudyTitle('看书');
          loadBooks();
        }
        function showBooks() { showBookShelf(); }

// ---- 视频：她自己刷 / 你派活 / 看过的
        const watchTabs = [['assign', '派活'], ['self', '她刷的'], ['topics', '题材'], ['seen', '看过']];
        const watchUi = { tab: 'assign', status: null, topics: [], tasks: [], seen: [], topic: '', covers: {}, open: '', poll: 0, msg: '' };

        function watchBody() { return phoneEl && phoneEl.querySelector('[data-role="videos-body"]'); }

        // -------------------------------------------------- 她自己刷视频
        // 房间那头（video-pet.js）随机触发「她自己去刷会儿手机」，
        // 覆盖层收到后打宿主 /watch/self：宿主真去 B 站挑一条没看过的，走完整流程（花她自己的零花钱）。
        // 这样「她在刷视频」不是空转的动作，视频页会真的多一条。
        let selfWatchBusy = false;
        let selfWatchTryAt = 0;
        let selfMoneyNudgeAt = 0;

        async function triggerSelfWatch(manual) {
          if (selfWatchBusy) return { ok: false, reason: 'busy' };
          selfWatchBusy = true;
          if (manual && phoneView === 'videos') renderWatch();
          try {
            const r = await studyPost('/watch/self', {});
            const d = r.data || {};
            if (d.ok && d.video) {
              if (manual) {
                watchUi.msg = '刷到了：《' + String(d.video.title || '').slice(0, 22) + '》';
              }
              // 自动刷到的视频不再进聊天：视频页会多一条，晚上进她的日志。
              if (phoneView === 'videos') { await loadWatch(); return d; }
              return d;
            }
            if (d.reason === 'no-money' && Date.now() - selfMoneyNudgeAt > 6 * 3600 * 1000) {
              selfMoneyNudgeAt = Date.now();
              addPhoneMessage('零花钱只剩 ' + (d.balance == null ? 0 : d.balance) + ' 块，看一条要 2 块，我刷不动了……', 'her');
            }
            if (manual) {
              watchUi.msg = d.reason === 'auto-budget'
                ? ('今天自己已经刷了 ' + (d.used || d.cap || 3) + ' 条，够了。')
                : ('没去成：' + (d.message || d.reason || r.status));
              if (phoneView === 'videos') renderWatch();
            }
            return d;
          } catch (error) {
            return { ok: false, reason: 'net' };
          } finally {
            selfWatchBusy = false;
            if (manual && phoneView === 'videos') { await loadWatch(); }
          }
        }

        function onRoomSelfWatch(data) {
          if (!data || !data.auto) return;                    // 派活那一轮宿主自己在看，别重复拉
          if (selfWatchBusy) return;
          if (Date.now() - selfWatchTryAt < 60000) return;     // 一分钟内只当真一次
          selfWatchTryAt = Date.now();
          triggerSelfWatch(false);
        }

        // -------------------------------------------------- 她自己看书
        let selfReadBusy = false;
        let selfReadTryAt = 0;

        function bookTag(book) {
          const t = String((book && book.title) || '');
          return '看书' + (t ? ' · 《' + t.slice(0, 12) + (t.length > 12 ? '…' : '') + '》' : '');
        }

        function bookLine(note) {
          const n = note || {};
          // 优先用她的感想（三段式里的中间那段），没有才退回内容/摘抄
          const s = String(n.feel || n.thought || n.what || n.summary || n.quote || '').trim();
          const self = String(n.self || '').trim();
          if (s && self) return s + ' ' + self.slice(0, 40);
          return s || '读了一段，记在书里了。';
        }

        async function triggerSelfRead(manual) {
          if (selfReadBusy) return { ok: false, reason: 'busy' };
          selfReadBusy = true;
          if (manual) { studyState.readMsg = ''; setStudyTitle('她自己在挑书…'); }
          try {
            const r = await studyPost('/books/auto-read', { studyModel: studyState.studyModel });
            const d = r.data || {};
            if (d.ok && d.note) {
              // 自动读的那一段也只进书里和日志里，不进聊天。
              const title = String((d.book && d.book.title) || '');
              const why = String((d.pick && d.pick.why) || '');
              if (manual || phoneView === 'books') {
                studyState.readMsg = title
                  ? ('读完了《' + title + '》第 ' + (Number(d.note.chunk) + 1) + ' 段' + (why ? '（“' + why + '”）' : '') + '。')
                  : '读完了。';
              }
              if (phoneView === 'books') { if (studyState.book) await openBook(studyState.book.id); else await loadBooks(); }
              return d;
            }
            if (manual) {
              studyState.readMsg = d.message || d.reason || '没读成';
              setStudyTitle('没读成');
              setTimeout(function () { setStudyTitle('看书'); }, 1800);
            }
            return d;
          } catch (error) {
            return { ok: false, reason: 'net' };
          } finally {
            selfReadBusy = false;
            if (manual && phoneView === 'books') renderShelf();
          }
        }

        function onRoomSelfRead(data) {
          if (!data || !data.auto) return;                     // 你点「读一章」那轮这边自己知道，别重复读
          if (selfReadBusy) return;
          if (Date.now() - selfReadTryAt < 60000) return;
          selfReadTryAt = Date.now();
          triggerSelfRead(false);
        }

        function renderSelfTab(host) {
          watchStatBar(host);
          const s = watchUi.status || {};
          const head = document.createElement('div');
          head.className = 'dsh-phone-day';
          head.textContent = '她自己刷的 · 今天 ' + (s.selfToday || 0) + '/' + (s.selfCap || 3) + ' 条';
          host.appendChild(head);
          const list = watchUi.seen.filter(function (v) { return v.payer !== 'you'; });
          buildFeed(host, list.slice(0, 20), {
            empty: '她还没自己刷过。想起来的时候会自己去看，也可以点下面让她现在去。',
            stamp: function (v) { return dayLabel(v.watchedAt || v.addedAt || Date.now()); },
          });
          const acts = document.createElement('div');
          acts.className = 'dsh-phone-acts';
          const b = document.createElement('button');
          b.textContent = selfWatchBusy ? '她正在看…' : '让她现在刷一条';
          b.addEventListener('click', async function () {
            if (selfWatchBusy) return;
            b.disabled = true;
            b.textContent = '她去看…';
            await triggerSelfWatch(true);
          });
          acts.appendChild(b);
          host.appendChild(acts);
          if (watchUi.msg) {
            const m = document.createElement('div');
            m.className = 'dsh-phone-note';
            m.textContent = watchUi.msg;
            host.appendChild(m);
          }
        }

        function renderWatchTabs() {
          const host = phoneEl && phoneEl.querySelector('[data-role="videos-tabs"]');
          if (!host) return;
          host.innerHTML = '';
          watchTabs.forEach(function (t) {
            const b = document.createElement('button');
            b.className = 'dsh-phone-tab' + (watchUi.tab === t[0] ? ' on' : '');
            b.textContent = t[1];
            b.addEventListener('click', function () {
              watchUi.tab = t[0];
              watchUi.open = '';
              renderWatchTabs();
              renderWatch();
              const h = watchBody();
              if (h) h.scrollTop = 0;
            });
            host.appendChild(b);
          });
        }

        async function loadWatch() {
          const body = watchBody();
          if (body && !watchUi.status) { clearBody(body); showTip(body, '加载中…'); }
          const rs = await Promise.all([
            studyApi('/watch/status'), studyApi('/watch/topics'), studyApi('/watch/tasks'), studyApi('/watch'),
          ]);
          if (rs[0].data.ok) watchUi.status = rs[0].data;
          if (rs[1].data.ok) watchUi.topics = rs[1].data.topics || [];
          if (rs[2].data.ok) watchUi.tasks = rs[2].data.tasks || [];
          if (rs[3].data.ok) { watchUi.seen = rs[3].data.videos || []; studyState.videos = watchUi.seen; }
          renderWatch();
        }

        function watchStatBar(host) {
          const s = watchUi.status || {};
          const c = s.cookie || {};
          const bar = document.createElement('div');
          bar.className = 'dsh-phone-stat';
          bar.innerHTML = '<span>今天 <b>' + (s.today || 0) + '</b>/' + (s.maxPerDay || 25) + ' 条</span>' +
            '<span>零花钱 <b>¥' + (s.balance == null ? '?' : s.balance) + '</b></span>' +
            '<span>自己看每条 <b>' + (s.costPerVideo == null ? 2 : s.costPerVideo) + '</b> 元</span>' +
            '<span>B站 ' + (c.configured ? (c.valid ? '已登录 ' + esc(c.uname || '') : '登录已失效') : '未配置') + '</span>';
          host.appendChild(bar);
          if (c.configured && c.valid) return;
          const t = document.createElement('div');
          t.className = 'dsh-phone-tip';
          t.style.textAlign = 'left';
          t.textContent = c.configured
            ? ('Cookie 失效了：' + (c.message || '') + '。粘一个新的 SESSDATA 进来。')
            : '还没配 B 站 Cookie。只读（不评论不点赞），粘 SESSDATA 才能自己搜片。';
          host.appendChild(t);
          const acts = document.createElement('div');
          acts.className = 'dsh-phone-acts';
          acts.innerHTML = '<button data-w="cookie">设置 Cookie</button>';
          acts.addEventListener('click', function (e) {
            if (e.target.closest('[data-w="cookie"]')) setWatchCookie();
          });
          host.appendChild(acts);
        }

        async function setWatchCookie() {
          const v = window.prompt('粘贴 B 站 SESSDATA（只要这个值，不是整条 Cookie）：');
          if (!v) return;
          const r = await studyPost('/watch/cookie', { sessdata: v });
          watchUi.msg = r.data.ok
            ? ('好了，已登录 ' + (r.data.uname || ''))
            : ('失败：' + (r.data.message || r.data.reason || r.status));
          await loadWatch();
        }

        function renderAssignTab(host) {
          watchStatBar(host);
          const running = watchUi.tasks.find(function (t) { return t.status === 'running'; });
          const card = document.createElement('div');
          card.className = 'dsh-phone-card';
          card.innerHTML = '<b>派活</b><small style="color:#9a9a9a">她去看，看完给你要点 + 推荐；事成给工钱</small>' +
            '<div class="dsh-phone-chips" data-role="chips"></div>' +
            '<div class="dsh-phone-form">' +
            '<input name="topic" placeholder="题材，比如「AI 做视频」" maxlength="30">' +
            '<div class="dsh-phone-fld"><label>看</label><select name="count"><option>1</option><option>2</option><option selected>3</option><option>4</option><option>5</option><option>6</option></select><label>条</label></div>' +
            '<div class="dsh-phone-fld"><label>工钱</label><input name="wage" type="number" min="0" max="200" value="15"></div>' +
            '<button data-w="go">让她去</button>' +
            '</div>';
          host.appendChild(card);
          const chips = card.querySelector('[data-role="chips"]');
          watchUi.topics.slice(0, 6).forEach(function (t) {
            const b = document.createElement('button');
            b.className = 'dsh-phone-chip';
            b.textContent = t.topic + ' · ' + t.count;
            b.addEventListener('click', function () { card.querySelector('input[name="topic"]').value = t.topic; });
            chips.appendChild(b);
          });
          const go = card.querySelector('[data-w="go"]');
          if (running) { go.disabled = true; go.textContent = '她在看…'; }
          go.addEventListener('click', function () {
            const topic = String(card.querySelector('input[name="topic"]').value || '').trim();
            if (!topic) { window.alert('先写个题材。'); return; }
            const count = Number(card.querySelector('select[name="count"]').value) || 3;
            const wage = Number(card.querySelector('input[name="wage"]').value) || 0;
            startWatchTask(topic, count, wage);
          });
          if (watchUi.msg) {
            const m = document.createElement('div');
            m.className = 'dsh-phone-note';
            m.textContent = watchUi.msg;
            host.appendChild(m);
          }
          if (watchUi.tasks.length) {
            const h = document.createElement('div');
            h.className = 'dsh-phone-day';
            h.textContent = '最近的活';
            host.appendChild(h);
            watchUi.tasks.slice(0, 6).forEach(function (t) { host.appendChild(watchTaskRow(t)); });
            const newest = watchUi.tasks[0];
            if (newest && newest.report && watchUi.open !== 'hide:' + newest.id) renderWatchReport(host, newest);
          }
        }

        function watchTaskRow(t) {
          const row = document.createElement('div');
          row.className = 'dsh-phone-card';
          const st = { running: '在看…', done: '看完了', failed: '没成' }[t.status] || t.status;
          const when = t.startedAt ? dayLabel(t.startedAt) + ' ' + fmtPhoneTime(t.startedAt) : '';
          row.innerHTML = '<div class="dsh-phone-rowline"><div class="dsh-phone-grow"><b>' + esc(t.topic) + ' · ' + (t.count || 0) + ' 条</b>' +
            '<small>' + esc(st) + (t.paid ? ' · 已给 ¥' + t.paid : '') + (t.error ? ' · ' + esc(String(t.error).slice(0, 40)) : '') + '</small></div></div>' +
            '<small style="color:#9a9a9a">' + esc(when) + '</small>';
          return row;
        }

        function renderWatchReport(host, t) {
          const rep = t.report || {};
          const head = document.createElement('div');
          head.className = 'dsh-phone-card';
          let html = '<b>' + esc(t.topic) + ' 看完了</b><small style="color:#9a9a9a">' +
            (t.watched || t.count || 0) + ' 条 · 工钱 ¥' + (t.paid || 0) + '</small>';
          if (rep.overview) html += '<p style="font-size:12px;color:#333;margin:8px 0 0;line-height:1.55">' + esc(rep.overview) + '</p>';
          if (Array.isArray(rep.plan) && rep.plan.length) {
            html += '<p style="font-size:11px;color:#8a93a3;margin:10px 0 2px">看片顺序</p>';
            rep.plan.forEach(function (s, i) {
              html += '<p style="font-size:12px;color:#444;margin:2px 0">' + (i + 1) + '. ' + esc(s) + '</p>';
            });
          }
          head.innerHTML = html;
          host.appendChild(head);
          (rep.picks || []).forEach(function (p) {
            const c = document.createElement('div');
            c.className = 'dsh-phone-card';
            const lvl = String(p.level || '');
            const cls = lvl.indexOf('必看') >= 0 ? 'must' : (lvl.indexOf('不') >= 0 ? 'skip' : '');
            c.innerHTML = '<b>' + esc(p.title || '') + (lvl ? '<span class="dsh-phone-lvl ' + cls + '">' + esc(lvl) + '</span>' : '') + '</b>' +
              '<p style="font-size:12px;color:#444;margin:6px 0 0;line-height:1.5">' + esc(p.why || '') + '</p>';
            // 每条推荐都给一个「打开源视频」入口（新报告带 bv；老报告按标题找回）
            const src = p.bv
              ? (watchUi.seen.find(function (v) { return String(v.bv) === String(p.bv); }) || { bv: p.bv })
              : watchUi.seen.find(function (v) { return String(v.title || '').indexOf(String(p.title || '').slice(0, 12)) >= 0; });
            if (src && (src.id || src.bv)) {
              const ob = document.createElement('button');
              ob.className = 'dsh-phone-open';
              ob.textContent = '打开源视频 ↗';
              ob.addEventListener('click', function () { openSource(src.id || src.bv); });
              c.appendChild(ob);
            }
            host.appendChild(c);
          });
          if (rep.caveat) {
            const c = document.createElement('div');
            c.className = 'dsh-phone-note';
            c.textContent = '注意：' + rep.caveat;
            host.appendChild(c);
          }
        }

        async function startWatchTask(topic, count, wage) {
          watchUi.msg = '她去看「' + topic + '」了，看完会给你要点和推荐。';
          watchUi.open = '';
          renderWatch();
          // 服务端是同步跑完整个任务的，所以这里不等返回值，先轮询任务表看进度
          const p = studyPost('/watch/task', { topic: topic, count: count, wage: wage });
          clearInterval(watchUi.poll);
          watchUi.poll = setInterval(async function () {
            const r = await studyApi('/watch/tasks');
            if (r.data.ok) {
              watchUi.tasks = r.data.tasks || [];
              renderWatch();
              const head = watchUi.tasks[0];
              if (head && head.topic === topic && head.status !== 'running') {
                clearInterval(watchUi.poll);
                watchUi.poll = 0;
              }
            }
          }, 3000);
          const res = await p;
          clearInterval(watchUi.poll);
          watchUi.poll = 0;
          watchUi.msg = res.data.ok
            ? ('看完了 ' + (res.data.watched || 0) + ' 条' + (res.data.paid ? '，给了 ' + res.data.paid + ' 元工钱' : '') + '。')
            : ('没成：' + (res.data.message || res.data.reason || res.status));
          await loadWatch();
        }

        function feedDuration(sec) {
        const s = Math.max(0, Math.round(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        if (m >= 60) return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ':' + String(r).padStart(2, '0');
        return m + ':' + String(r).padStart(2, '0');
        }

        // 封面走宿主代理（宿主取一次、存在本地，回 data URI）：
        // 深色主题 + CSP 的页面上直接引 B 站图床基本是破图，data URI 不受这两样影响。
        function ensureCover(id, img, box) {
          const cached = watchUi.covers[id];
          if (cached) { img.src = cached; img.style.display = ''; return; }
          if (cached === '') return;
          studyApi('/watch/cover?id=' + encodeURIComponent(id)).then(function (r) {
            const d = r.data && r.data.ok ? r.data.data : '';
            watchUi.covers[id] = d || '';
            if (d && img.isConnected) { img.src = d; img.style.display = ''; }
          }).catch(function () { watchUi.covers[id] = ''; });
        }

        // 打开源视频：GUI 是 Electron，页面里点 <a target=_blank> 不一定能出去，
// 所以走宿主 /watch/open 让系统浏览器打开；不行就退回剪贴板。
        function videoUrl(v) {
          return (v && v.url) || ('https://www.bilibili.com/video/' + ((v && v.bv) || ''));
        }

        async function openSource(idOrBvOrUrl) {
          const arg = String(idOrBvOrUrl || '');
          const r = await studyPost('/watch/open', { id: /^BV[0-9A-Za-z]{8,}$/.test(arg) ? ('https://www.bilibili.com/video/' + arg) : arg }).catch(function () { return { data: { ok: false } }; });
          if (r && r.data && r.data.ok) return { ok: true, how: 'browser' };
          try {
            await navigator.clipboard.writeText(/^https?:/.test(arg) ? arg : videoUrl({ bv: arg }));
            return { ok: true, how: 'clipboard' };
          } catch (e) {
            return { ok: false };
          }
        }

        // B 站 App 那种「一条视频一张封面」的流
        function buildFeed(host, items, opts) {
        opts = opts || {};
        const feed = document.createElement('div');
        feed.className = 'dsh-feed';
        if (!items.length) {
          const e = document.createElement('div');
          e.className = 'dsh-feed-empty';
          e.textContent = opts.empty || '还没有视频。';
          feed.appendChild(e);
          host.appendChild(feed);
          return;
        }
        items.forEach(function (v) {
          const item = document.createElement('div');
          item.className = 'dsh-feed-item';
          const topic = v.topicKey || v.topic || (v.digest && (v.digest.topicKey || v.digest.topic)) || '';
          item.innerHTML = '<div class="dsh-feed-cover">' +
            '<img alt="" style="display:none">' +
            '<span class="dsh-feed-ph">封面</span>' +
            (v.duration ? '<span class="dsh-feed-dur">' + feedDuration(v.duration) + '</span>' : '') +
            '<span class="dsh-feed-open" title="在浏览器打开源视频">↗</span>' +
            '</div>' +
            '<div class="dsh-feed-title">' + esc(v.title || v.bv) + '</div>' +
            '<div class="dsh-feed-sub"><span>' + esc(v.up || 'UP 未知') + '</span>' +
            (topic ? '<span class="dsh-feed-tag">' + esc(topic) + '</span>' : '') +
            '<span style="margin-left:auto">' + esc(opts.stamp ? opts.stamp(v) : '') + '</span></div>';
          const box = item.querySelector('.dsh-feed-cover');
          const img = box.querySelector('img');
          const ph = box.querySelector('.dsh-feed-ph');
          img.addEventListener('load', function () { if (ph) ph.style.display = 'none'; });
          img.addEventListener('error', function () { img.style.display = 'none'; if (ph) ph.style.display = ''; });
          if (v.id) ensureCover(v.id, img, box);
          const openBtn = box.querySelector('.dsh-feed-open');
          if (openBtn) {
            openBtn.addEventListener('click', async function (ev) {
              ev.stopPropagation();
              const r = await openSource(v.id);
              if (r.ok && r.how === 'clipboard') openBtn.textContent = '已复制';
            });
          }
          item.addEventListener('click', function () { openWatchItem(v.id); });
          feed.appendChild(item);
        });
        host.appendChild(feed);
        }

        function renderTopicsTab(host) {
        const chipRow = document.createElement('div');
        chipRow.className = 'dsh-phone-chips';
        const all = document.createElement('button');
        all.className = 'dsh-phone-chip' + (!watchUi.topic ? ' on' : '');
        all.textContent = '全部';
        all.addEventListener('click', function () { watchUi.topic = ''; renderWatch(); });
        chipRow.appendChild(all);
        watchUi.topics.forEach(function (t) {
          const b = document.createElement('button');
          b.className = 'dsh-phone-chip' + (watchUi.topic === t.topic ? ' on' : '');
          b.textContent = t.topic + ' · ' + t.count;
          b.addEventListener('click', function () { watchUi.topic = watchUi.topic === t.topic ? '' : t.topic; renderWatch(); });
          chipRow.appendChild(b);
        });
        host.appendChild(chipRow);

        const items = watchUi.seen.filter(function (v) {
          if (!watchUi.topic) return true;
          const k = v.topicKey || v.topic || (v.digest && (v.digest.topicKey || v.digest.topic)) || '';
          return k === watchUi.topic;
        });
        buildFeed(host, items, {
          empty: watchUi.topics.length ? '这个题材下还没有片子。' : '还没有按题材归过片。让她看几条，或者在上面派个活。',
          stamp: function (v) { return dayLabel(v.watchedAt || v.addedAt || Date.now()); },
        });
        }

        async function openWatchItem(id) {
        const host = watchBody();
        if (!host) return;
        clearBody(host);
        showTip(host, '打开…');
        const r = await studyApi('/watch/item?id=' + encodeURIComponent(id));
        clearBody(host);
        if (!r.data.ok) { showTip(host, '打不开这条：' + (r.data.reason || r.status)); return; }
        const v = r.data.video || {};
        const d = v.digest || null;
        const card = document.createElement('div');
        card.className = 'dsh-phone-card';
        let html = '';
        if (v.cover || v.id) {
          html += '<div class="dsh-feed-cover">' + '<img alt="" style="display:none">' + '<span class="dsh-feed-ph">封面</span>' +
            (v.duration ? '<span class="dsh-feed-dur">' + feedDuration(v.duration) + '</span>' : '') + '</div>';
        }
        html += '<div class="dsh-feed-title" style="-webkit-line-clamp:3">' + esc(v.title || v.bv) + '</div>' +
          '<div class="dsh-feed-sub"><span>' + esc(v.up || 'UP 未知') + '</span>' +
          (d && d.topic ? '<span class="dsh-feed-tag">' + esc(d.topic) + '</span>' : '') + '</div>';
        if (d) {
          if (d.summary) html += '<p style="font-size:12px;color:#444;margin:8px 0 0;line-height:1.55">' + esc(d.summary) + '</p>';
          (d.points || []).forEach(function (p, i) {
            html += '<p style="font-size:12px;color:#333;margin:3px 0">' + (i + 1) + '. ' + esc(p) + '</p>';
          });
          if (d.verdict) html += '<p style="font-size:12px;color:#57606a;margin-top:6px">判断：' + esc(d.verdict) + '</p>';
        } else {
          html += '<p style="font-size:12px;color:#9a9a9a;margin-top:6px">还没整理（没字幕的话只能看简介）。</p>';
        }
        if (v.herLine) html += '<p style="font-size:12px;color:#2b7a4b;margin-top:8px">她说：' + esc(v.herLine) +
          (v.herStance && v.herStance !== '一般' ? ' <span class="dsh-diary-chip">' + (v.herStance === '喜欢' ? '👍 喜欢' : '👎 不喜欢') + '</span>' : '') + '</p>';
        // 她写好的心得：想法 + 落回自己（内容已经在上面 digest 里了，不重复）
        if (v.notes && (v.notes.feel || v.notes.self)) {
          if (v.notes.feel) html += '<p style="font-size:12px;color:#444;margin:6px 0 0"><b>我的想法</b> ' + esc(v.notes.feel) + '</p>';
          if (v.notes.self) html += '<p style="font-size:12px;color:#6b4a86;margin:4px 0 0"><b>落回我自己</b> ' + esc(v.notes.self) + '</p>';
        }
        card.innerHTML = html;
        host.appendChild(card);
        // 打开源视频：宿主用系统浏览器打开；退路是复制链接
        const acts = document.createElement('div');
        acts.className = 'dsh-phone-acts';
        const urlOfVideo = videoUrl(v);
        const openEl = document.createElement('button');
        openEl.textContent = '在浏览器打开';
        const copyEl = document.createElement('button');
        copyEl.className = 'ghost';
        copyEl.textContent = '复制链接';
        openEl.addEventListener('click', async function () {
          const r = await openSource(urlOfVideo);
          openEl.textContent = r.ok && r.how === 'browser' ? '已打开 ✓' : (r.ok ? '已复制链接 ✓' : '打不开，手动复制吧');
        });
        copyEl.addEventListener('click', async function () {
          try { await navigator.clipboard.writeText(urlOfVideo); copyEl.textContent = '已复制 ✓'; }
          catch (e) { copyEl.textContent = '复制不了'; }
        });
        acts.appendChild(openEl);
        acts.appendChild(copyEl);
        host.appendChild(acts);
        // 详情页的大封面同样走宿主代理
        if (v.cover || v.id) {
          const cbox = card.querySelector('.dsh-feed-cover');
          if (cbox && v.id) {
            const cimg = cbox.querySelector('img');
            const cph = cbox.querySelector('.dsh-feed-ph');
            cimg.addEventListener('load', function () { if (cph) cph.style.display = 'none'; });
            cimg.addEventListener('error', function () { cimg.style.display = 'none'; if (cph) cph.style.display = ''; });
            ensureCover(v.id, cimg, cbox);
          }
        }
        const back = document.createElement('div');
        back.className = 'dsh-phone-acts';
        back.innerHTML = '<button class="ghost">‹ 返回列表</button>';
        back.addEventListener('click', function () { renderWatch(); });
        host.appendChild(back);
        host.scrollTop = 0;
        }

        function renderSeenTab(host) {
          if (!watchUi.seen.length) {
            const e = document.createElement('div');
            e.className = 'dsh-feed-empty';
            e.textContent = '还没看过。让她看几条，或者在上面派个活。';
            host.appendChild(e);
            return;
          }
          // 按天分组，一天一段流
          const order = [];
          const groups = new Map();
          watchUi.seen.forEach(function (v) {
            const day = dayLabel(v.watchedAt || v.addedAt || Date.now());
            if (!groups.has(day)) { groups.set(day, []); order.push(day); }
            groups.get(day).push(v);
          });
          order.forEach(function (day) {
            const d = document.createElement('div');
            d.className = 'dsh-phone-day';
            d.textContent = day;
            host.appendChild(d);
            buildFeed(host, groups.get(day), {
              stamp: function (v) { return fmtPhoneTime(v.watchedAt || v.addedAt || Date.now()); },
            });
          });
        }

        function renderWatch() {
          const host = watchBody();
          if (!host) return;
          clearBody(host);
          setStudyTitle('视频');
          if (watchUi.tab === 'assign') renderAssignTab(host);
          else if (watchUi.tab === 'self') renderSelfTab(host);
          else if (watchUi.tab === 'topics') renderTopicsTab(host);
          else renderSeenTab(host);
        }

        function manualVideo() {
          const url = window.prompt('粘贴 B 站视频链接（含 BV 号）：');
          if (!url) return;
          const title = window.prompt('标题（可不填，直接确定用 BV 号）：') || '';
          const up = window.prompt('UP 主（可不填）：') || '';
          studyPost('/videos/add', { url: url, title: title, up: up }).then(function () { loadWatch(); });
        }

        function showVideos() {
          showStudyPage('videos');
          setStudyTitle('视频');
          renderWatchTabs();
          loadWatch();
          const h = watchBody();
          if (h) h.scrollTop = 0;
        }

        // ---- purse
        async function loadPurse() {
          showStudyPage('purse');
          setStudyTitle('零花钱');
          const body = phoneEl && phoneEl.querySelector('[data-role="purse-body"]');
          clearBody(body); showTip(body, '加载中…');
          const r = await studyApi('/purse');
          if (!r.data.ok) { showTip(body, '加载失败'); return; }
          studyState.purse = { balance: r.data.balance, entries: r.data.entries || [] };
          renderPurse();
        }
        function renderPurse() {
          const body = phoneEl && phoneEl.querySelector('[data-role="purse-body"]');
          if (!body) return;
          body.innerHTML = '';
          const bal = document.createElement('div');
          bal.className = 'dsh-phone-card dsh-phone-bal';
          bal.innerHTML = '<b>' + esc(studyState.purse.balance) + '</b><span>余额（她攒下的）</span>';
          body.appendChild(bal);
          const entries = studyState.purse.entries || [];
          if (!entries.length) { showTip(body, '还没有给过零花钱。在书或视频的笔记下面可以给她。'); return; }
          entries.slice().reverse().forEach(function (e) {
            const row = document.createElement('div');
            row.className = 'dsh-phone-card';
            row.innerHTML = '<div class="dsh-phone-rowline"><b style="color:#d4a017">+' + esc(e.amount) + '</b>' +
              '<span class="dsh-phone-grow"><small>' + esc(e.refTitle || e.refType || '') + '</small>' +
              '<small style="display:block;color:#9a9a9a">' + new Date(e.ts).toLocaleString('zh-CN') + (e.reason ? ' · ' + esc(e.reason) : '') + '</small></span></div>';
            body.appendChild(row);
          });
        }
        function showPurse() { loadPurse(); }

        // -------------------------------------------------- 她的日志
        // 她做过的事不再往聊天里插一条：看书、刷视频、零花钱都归到这里。
        // 白天记流水，晚上她自己写一篇，写完顺手提炼几条进记忆（大脑）。
        const dailyUi = { days: [], today: null, day: '', busy: false, lastError: '' };

        function dailyBody() { return phoneEl && phoneEl.querySelector('[data-role="daily-body"]'); }
        function setDailyTitle(t) {
          const el = phoneEl && phoneEl.querySelector('[data-role="daily-title"] b');
          if (el) el.textContent = t;
        }
        function ymdOf(d) {
          const x = d || new Date();
          return x.getFullYear() + '-' + ('0' + (x.getMonth() + 1)).slice(-2) + '-' + ('0' + x.getDate()).slice(-2);
        }
        function fmtDayLabel(day) {
          const today = ymdOf(new Date());
          const y = new Date(); y.setDate(y.getDate() - 1);
          if (day === today) return '今天';
          if (day === ymdOf(y)) return '昨天';
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
          if (!m) return String(day || '');
          const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
          const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
          return Number(m[2]) + '月' + Number(m[3]) + '日 ' + wk;
        }
        let dailySleepNotified = '';
        /** 她睡着 → 请宿主把这一天的日志沉淀进长期记忆（一天报一次）。 */
        function notifyDailySleep() {
          const now = new Date();
          const h = now.getHours();
          if (!(h >= 23 || h < 7)) return;   // 房间的「夜里」是 23:00–07:00，白天打盹不算沉淀
          const day = h < 7
            ? ymdOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
            : ymdOf(now);
          if (dailySleepNotified === day) return;
          dailySleepNotified = day;
          studyPost('/daily/sleep', { day: day }).catch(function () {});
        }
        function refreshDailyDot() {
          const dot = phoneEl && phoneEl.querySelector('[data-dot-daily]');
          if (!dot) return;
          const t = dailyUi.today;
          const un = !!(t && t.written && phoneData.dailySeen !== t.day);
          dot.classList.toggle('on', un);
        }
        function dailyChips(counts, spend, earn) {
          const out = [];
          const c = counts || {};
          if (c.read) out.push('📖 ' + c.read);
          if (c.watch) out.push('🎬 ' + c.watch);
          if (earn) out.push('+' + earn);
          if (spend) out.push('-' + spend);
          if (c.chat) out.push('💬 ' + c.chat);
          return out;
        }
        function showDaily() {
          phoneView = 'daily';
          showStudyPage('daily');
          setPhoneTitle('日志');
          renderDailyList();
        }
        async function loadDaily() {
          const r = await studyApi('/daily?limit=60');
          if (!r.data || !r.data.ok) { dailyUi.lastError = '连不上日志：' + r.status; return null; }
          dailyUi.days = r.data.days || [];
          dailyUi.today = r.data.today || null;
          refreshDailyDot();
          return r.data;
        }
        async function renderDailyList() {
          const body = dailyBody();
          if (!body) return;
          dailyUi.day = '';
          setDailyTitle('她的日志');
          clearBody(body); showTip(body, '翻开本子…');
          await loadDaily();
          clearBody(body);
          if (dailyUi.lastError) { showTip(body, dailyUi.lastError); return; }
          const t = dailyUi.today || {};
          if (!t.written) {
            const card = document.createElement('div');
            card.className = 'dsh-phone-card';
            card.innerHTML = '<b>今天还没写</b><small>' +
              (t.events ? '今天记下了 ' + t.events + ' 件事，等晚上她会写一篇。' : '今天还没有什么可记的。') +
              '</small>';
            const acts = document.createElement('div');
            acts.className = 'dsh-phone-acts';
            const b = document.createElement('button');
            b.textContent = '让她现在就写';
            b.addEventListener('click', function () { writeToday(); });
            acts.appendChild(b);
            card.appendChild(acts);
            body.appendChild(card);
          }
          const days = dailyUi.days || [];
          const hint = document.createElement('div');
          hint.className = 'dsh-diary-mem';
          hint.textContent = '日志是她的短期记忆，原文一直留着；她睡着的时候，这一天才沉淀进长期记忆（大脑）。';
          body.appendChild(hint);
          if (!days.length) {
            showTip(body, '她的本子还是空的。看过书、刷过视频，晚上就有东西写了。');
            return;
          }
          days.forEach(function (d) {
            const row = document.createElement('button');
            row.className = 'dsh-diary-day';
            row.setAttribute('data-act', 'daily-open');
            row.setAttribute('data-day', d.day);
            const chips = dailyChips(d.counts, d.spend, d.earn).map(function (x) {
              return '<span class="dsh-diary-chip">' + esc(x) + '</span>';
            }).join('');
            const memState = d.distilled
              ? (d.memories ? '长期记忆 ' + d.memories + ' 条' : '已沉进长期记忆')
              : '还在短期';
            row.innerHTML =
              '<span class="k"><span>' + esc(fmtDayLabel(d.day)) + '</span>' +
              '<span>' + esc(memState) + '</span></span>' +
              '<b>' + esc(d.title || '这一天') + '</b>' +
              '<span class="sm">' + esc(d.summary || '') + '</span>' +
              (chips ? '<span class="dsh-diary-chips">' + chips + '</span>' : '');
            body.appendChild(row);
          });
        }
        /** 回溯：按关键词翻本子（「电影」「改造」「花」这种词最好使）。 */
        async function searchDaily(query) {
          const body = dailyBody();
          if (!body) return;
          const q = String(query || '').trim();
          if (!q) { renderDailyList(); return; }
          dailyUi.day = '';
          setDailyTitle('找那天');
          clearBody(body); showTip(body, '翻本子…');
          const r = await studyApi('/daily/recall?q=' + encodeURIComponent(q) + '&days=60');
          clearBody(body);
          const back = document.createElement('button');
          back.className = 'dsh-phone-chip';
          back.setAttribute('data-act', 'daily-back');
          back.textContent = '‹ 日志';
          body.appendChild(back);
          const hits = (r.data && r.data.hits) || [];
          if (!hits.length) {
            showTip(body, '「' + q + '」没找到。换个词试试：书名、视频里的词、ta 说过的话。');
            return;
          }
          const head = document.createElement('div');
          head.className = 'dsh-phone-day';
          head.textContent = '找到 ' + hits.length + ' 天 · 「' + q + '」';
          body.appendChild(head);
          hits.forEach(function (h) {
            const row = document.createElement('button');
            row.className = 'dsh-diary-day';
            row.setAttribute('data-act', 'daily-open');
            row.setAttribute('data-day', h.day);
            row.innerHTML =
              '<span class="k"><span>' + esc(h.label || fmtDayLabel(h.day)) + '</span><span>' + (h.events && h.events.length ? h.events.length + ' 件事' : '') + '</span></span>' +
              '<b>' + esc(h.title || '这一天') + '</b>' +
              '<span class="sm">' + esc(h.note || '') + '</span>';
            body.appendChild(row);
          });
        }
        async function openDaily(day) {
          const body = dailyBody();
          if (!body || !day) return;
          dailyUi.day = day;
          setDailyTitle('日志');
          clearBody(body); showTip(body, '翻开中…');
          const r = await studyApi('/daily/day?day=' + encodeURIComponent(day));
          const d = r.data || {};
          if (!d.ok) { clearBody(body); showTip(body, '打不开：' + (d.message || d.reason || r.status)); return; }
          clearBody(body);
          const back = document.createElement('button');
          back.className = 'dsh-phone-chip';
          back.setAttribute('data-act', 'daily-back');
          back.textContent = '‹ 日志';
          body.appendChild(back);

          const head = document.createElement('div');
          head.className = 'dsh-phone-day';
          head.textContent = fmtDayLabel(d.day) + (d.writtenAt ? ' · ' + new Date(d.writtenAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 写的' : '');
          body.appendChild(head);

          if (d.note) {
            const paper = document.createElement('div');
            paper.className = 'dsh-diary-paper';
            const h = document.createElement('h4');
            h.textContent = d.title || '这一天';
            paper.appendChild(h);
            String(d.note).split(/\n{2,}/).forEach(function (para) {
              const p = document.createElement('p');
              p.textContent = para.trim();
              paper.appendChild(p);
            });
            body.appendChild(paper);
          } else {
            const card = document.createElement('div');
            card.className = 'dsh-phone-card';
            card.innerHTML = '<b>这天她没写</b><small>' +
              (d.events && d.events.length ? '下面有 ' + d.events.length + ' 条记录，可以让它补写一篇。' : '这天什么都没有记。') +
              '</small>';
            const acts = document.createElement('div');
            acts.className = 'dsh-phone-acts';
            const b = document.createElement('button');
            b.textContent = '让她补写这天';
            b.addEventListener('click', async function () {
              b.disabled = true; b.textContent = '她在想…';
              await studyPost('/daily/compose', { day: d.day });
              openDaily(d.day);
            });
            acts.appendChild(b);
            card.appendChild(acts);
            body.appendChild(card);
          }

          if (d.share) {
            const sh = document.createElement('div');
            sh.className = 'dsh-diary-share';
            sh.innerHTML = '<i>日记里想跟他说的话</i>' + esc(d.share);
            body.appendChild(sh);
          }

          const events = (d.events || []).filter(function (e) { return !e.muted; });
          if (events.length) {
            const h2 = document.createElement('div');
            h2.className = 'dsh-phone-day';
            h2.textContent = '这一天 · ' + events.length + ' 件事';
            body.appendChild(h2);
            events.forEach(function (e) {
              const row = document.createElement('div');
              row.className = 'dsh-diary-ev';
              const t = new Date(e.t);
              // 看书 / 看视频按三段显示：内容 → 我的感想 → 落回我自己（老记录没有后两段就照旧显示一句）
              let extra = '';
              if (e.what) extra += '<small><b>内容</b> ' + esc(e.what) + '</small>';
              if (e.feel) extra += '<small><b>我的感想</b> ' + esc(e.feel) + '</small>';
              if (e.self) extra += '<small><b>落回我自己</b> ' + esc(e.self) + '</small>';
              if (!extra && e.detail) extra = '<small>' + esc(e.detail + (e.times > 1 ? ' ×' + e.times : '')) + '</small>';
              row.innerHTML =
                '<span class="t">' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + '</span>' +
                '<span class="i">' + esc(e.icon || '·') + '</span>' +
                '<span class="b"><b>' + esc(e.title || '') + '</b>' + extra + '</span>';
              body.appendChild(row);
            });
          }

          if (d.memories && d.memories.length) {
            const m = document.createElement('div');
            m.className = 'dsh-diary-mem';
            m.textContent = d.distilledAt
              ? '这一天已经沉进长期记忆（' + d.memories.length + ' 条）；日记原文一直留着，随时能翻回来。'
              : '这篇里有 ' + d.memories.length + ' 条进了长期记忆。';
            body.appendChild(m);
          }
          if (d.note && !d.distilledAt) {
            const card = document.createElement('div');
            card.className = 'dsh-phone-card';
            card.innerHTML = '<b>还在短期记忆里</b><small>她睡着的时候会自动把这一天沉淀进长期记忆（像人的睡眠那样）。也可以现在就炼。</small>';
            const acts = document.createElement('div');
            acts.className = 'dsh-phone-acts';
            const b = document.createElement('button');
            b.textContent = '现在就炼进长期记忆';
            b.addEventListener('click', async function () {
              b.disabled = true; b.textContent = '在炼…';
              await studyPost('/daily/distill', { day: d.day });
              openDaily(d.day);
            });
            acts.appendChild(b);
            card.appendChild(acts);
            body.appendChild(card);
          }
          if (d.note) {
            const again = document.createElement('button');
            again.className = 'dsh-phone-chip';
            again.textContent = '↻ 再写一遍（换成现在这版）';
            again.addEventListener('click', async function () {
              again.disabled = true; again.textContent = '她在重写…';
              await studyPost('/daily/compose', { day: d.day });
              openDaily(d.day);
            });
            body.appendChild(again);
          }

          phoneData.dailySeen = d.day;
          savePhoneData();
          refreshDailyDot();
        }
        async function writeToday() {
          if (dailyUi.busy) return;
          dailyUi.busy = true;
          const day = (dailyUi.today && dailyUi.today.day) || ymdOf(new Date());
          setDailyTitle('她在写…');
          let r = null;
          try { r = await studyPost('/daily/compose', { day: day }); } catch (error) { r = null; }
          dailyUi.busy = false;
          setDailyTitle('她的日志');
          if (r && r.data && r.data.ok) {
            await loadDaily();
            await openDaily(day);
            return;
          }
          const body = dailyBody();
          const why = (r && r.data && (r.data.message || r.data.reason)) || '没写成';
          clearBody(body);
          showTip(body, day === ymdOf(new Date()) ? '今天就先不写了：' + (r && r.data && r.data.reason === 'empty-day' ? '今天还没有记下什么事。' : why) : why);
          setTimeout(function () { renderDailyList(); }, 1800);
        }
        async function showWho() {
          const body = dailyBody();
          if (!body) return;
          setDailyTitle('我的人设');
          clearBody(body); showTip(body, '翻档案…');
          const r = await studyApi('/daily/who');
          const d = r.data || {};
          clearBody(body);
          const back = document.createElement('button');
          back.className = 'dsh-phone-chip';
          back.setAttribute('data-act', 'daily-back');
          back.textContent = '‹ 日志';
          body.appendChild(back);
          if (!d.ok) { showTip(body, '读不到人设文件'); return; }
          const id = d.identity || {};
          const card = document.createElement('div');
          card.className = 'dsh-phone-card';
          card.innerHTML =
            '<b>' + esc(id.name || '大肥鱼') + '</b>' +
            (id.birthday ? '<small>出生：' + esc(id.birthday) + (id.sign ? ' · ' + esc(id.sign) : '') + (id.animal ? ' · ' + esc(id.animal) + '年' : '') + '</small>' : '') +
            (id.bazi && id.bazi.text ? '<small>八字：' + esc(id.bazi.text) + '</small>' : '') +
            '<small>记忆：' + esc(d.memoryCount || 0) + ' 条</small>';
          body.appendChild(card);
          if (Array.isArray(id.traits) && id.traits.length) {
            const t = document.createElement('div');
            t.className = 'dsh-phone-card';
            t.innerHTML = '<b>最初的样子</b>' + id.traits.map(function (x) { return '<small>' + esc(x) + '</small>'; }).join('') +
              (id.line ? '<small style="margin-top:6px;color:#7a9e7e">' + esc(id.line) + '</small>' : '');
            body.appendChild(t);
          }
          function fileBlock(title, text) {
            if (!text) return;
            const wrap = document.createElement('div');
            wrap.className = 'dsh-diary-paper';
            const h = document.createElement('h4');
            h.textContent = title;
            wrap.appendChild(h);
            String(text).split(/\n{2,}|\n(?=【)/).forEach(function (para) {
              const p = document.createElement('p');
              p.textContent = para.trim();
              if (p.textContent) wrap.appendChild(p);
            });
            body.appendChild(wrap);
          }
          fileBlock('我是谁（self.md）', d.self);
          fileBlock('我认识的 ta（user.md）', d.user);
          const tip = document.createElement('div');
          tip.className = 'dsh-diary-mem';
          tip.textContent = '这两个文件就是她的性格；日志里提炼出来的记忆会慢慢改写它们。';
          body.appendChild(tip);
        }

        function phoneHome() {
          phoneView = 'home';
          if (!phoneEl) return;
          phoneEl.querySelector('.dsh-phone-home').classList.remove('hidden');
          phoneEl.querySelector('.dsh-phone-chat').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-ach').classList.add('hidden');
          phoneEl.querySelectorAll('[data-page]').forEach(function (p) { p.classList.add('hidden'); });
          setPhoneTitle('她');
          phoneEl.querySelector('.dsh-phone-back').classList.remove('show');
          phoneEl.querySelector('.dsh-phone-clock').textContent = fmtPhoneTime(Date.now());
        }

        function phoneChat() {
          phoneView = 'chat';
          if (!phoneEl) return;
          phoneEl.querySelector('.dsh-phone-home').classList.add('hidden');
          phoneEl.querySelector('.dsh-phone-ach').classList.add('hidden');
          phoneEl.querySelectorAll('[data-page]').forEach(function (p) { p.classList.add('hidden'); });
          phoneEl.querySelector('.dsh-phone-chat').classList.remove('hidden');
          setPhoneTitle('她');
          phoneEl.querySelector('.dsh-phone-back').classList.add('show');
          phoneData.unread = 0;
          savePhoneData();
          renderPhone();
          const input = phoneEl.querySelector('.dsh-phone-foot input');
          setTimeout(function () { if (input) input.focus(); }, 120);
        }

        function phoneBuild() {
          if (phoneEl) return;
          phoneEl = document.createElement('div');
          phoneEl.className = 'dsh-phone';
          phoneEl.innerHTML =
            '<div class="dsh-phone-head">' +
            '<button class="dsh-phone-back" aria-label="返回">‹</button>' +
            '<span class="dsh-phone-title">她</span>' +
            '<button class="dsh-phone-close" aria-label="关闭">×</button>' +
            '</div>' +
            '<div class="dsh-phone-home">' +
            '<div class="dsh-phone-clock">--:--</div>' +
            '<div class="dsh-phone-apps">' +
            '<button class="dsh-phone-app" data-app="chat"><span class="ic">💬</span><span class="nm">聊天</span><b class="dsh-phone-dot" data-dot></b></button>' +
            '<button class="dsh-phone-app" data-app="daily"><span class="ic">📔</span><span class="nm">日志</span><b class="dsh-phone-dot" data-dot-daily></b></button>' +
            '<button class="dsh-phone-app" data-app="ach"><span class="ic">🏆</span><span class="nm">成就</span></button>' +
            '<button class="dsh-phone-app off"><span class="ic">🖼</span><span class="nm">相册</span></button>' +
            '<button class="dsh-phone-app" data-app="books"><span class="ic">📖</span><span class="nm">看书</span></button>' +
            '<button class="dsh-phone-app" data-app="videos"><span class="ic">📺</span><span class="nm">视频</span></button>' +
            '<button class="dsh-phone-app" data-app="purse"><span class="ic">💰</span><span class="nm">零花钱</span></button>' +
            '</div>' +
            '<div class="dsh-phone-hint">更多 App 还在路上</div>' +
            '</div>' +
            '<div class="dsh-phone-ach hidden"><div class="dsh-phone-ach-list"></div></div>' +
            '<div class="dsh-phone-page hidden" data-page="books">' +
            '<div class="dsh-phone-pagebar"><button class="ghost" data-act="books-home">‹ 书架</button><span class="dsh-phone-grow" data-role="books-title"><b>书架</b></span><button data-act="books-upload">＋上传</button></div>' +
            '<div class="dsh-phone-scroll" data-role="books-body"></div>' +
            '</div>' +
            '<div class="dsh-phone-page hidden" data-page="videos">' +
            '<div class="dsh-phone-pagebar"><button class="ghost" data-act="videos-refresh">↻ 刷新</button><span class="dsh-phone-grow" data-role="videos-title"><b>视频</b></span><button data-act="videos-add">＋补录</button></div>' +
            '<div class="dsh-phone-tabs" data-role="videos-tabs"></div>' +
            '<div class="dsh-phone-scroll" data-role="videos-body"></div>' +
            '</div>' +
            '<div class="dsh-phone-page hidden" data-page="purse">' +
            '<div class="dsh-phone-pagebar"><span class="dsh-phone-grow" data-role="purse-title"><b>零花钱</b></span><button class="ghost" data-act="purse-refresh">↻</button></div>' +
            '<div class="dsh-phone-scroll" data-role="purse-body"></div>' +
            '</div>' +
            '<div class="dsh-phone-page hidden" data-page="daily">' +
            '<div class="dsh-phone-pagebar"><button class="ghost" data-act="daily-write">让她写</button><span class="dsh-phone-grow" data-role="daily-title"><b>她的日志</b></span><button class="ghost" data-act="daily-who">我的人设</button></div>' +
            '<div class="dsh-phone-search"><input type="search" placeholder="找那天：电影 / 改造 / 花" maxlength="30" data-role="daily-q"></div>' +
            '<div class="dsh-phone-scroll" data-role="daily-body"></div>' +
            '</div>' +
            '<div class="dsh-phone-chat hidden">' +
            '<div class="dsh-phone-list"></div>' +
            '<div class="dsh-phone-foot">' +
            '<input type="text" placeholder="发消息…" maxlength="120">' +
            '<button class="dsh-phone-send">发送</button>' +
            '</div>' +
            '</div>';
          document.body.appendChild(phoneEl);
          phoneEl.querySelector('.dsh-phone-close').addEventListener('click', closePhone);
          phoneEl.querySelector('.dsh-phone-back').addEventListener('click', phoneHome);
          phoneEl.querySelector('[data-app="chat"]').addEventListener('click', phoneChat);
          phoneEl.querySelector('[data-app="ach"]').addEventListener('click', showAchievements);
          phoneEl.querySelector('[data-app="books"]').addEventListener('click', showBooks);
          phoneEl.querySelector('[data-app="videos"]').addEventListener('click', showVideos);
          phoneEl.querySelector('[data-app="purse"]').addEventListener('click', showPurse);
          phoneEl.querySelector('[data-app="daily"]').addEventListener('click', showDaily);
          phoneEl.querySelector('.dsh-phone-send').addEventListener('click', sendPhone);
          phoneEl.querySelector('.dsh-phone-foot input').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); sendPhone(); }
          });
          // TASKS/010 — page-level delegated actions.
          phoneEl.querySelectorAll('[data-page]').forEach(function (page) {
            page.addEventListener('click', function (e) {
              const b = e.target.closest('[data-act]');
              if (!b) return;
              const act = b.getAttribute('data-act');
              if (act === 'books-home') showBookShelf();
              else if (act === 'books-upload') pickBookFile();
              else if (act === 'videos-refresh') loadWatch();
              else if (act === 'videos-add') manualVideo();
              else if (act === 'purse-refresh') loadPurse();
                else if (act === 'daily-write') writeToday();
                else if (act === 'daily-who') showWho();
                else if (act === 'daily-back') renderDailyList();
                else if (act === 'daily-open') openDaily(e.target.closest('[data-day]').getAttribute('data-day'));
            });
          });
          const dailyQ = phoneEl.querySelector('[data-role="daily-q"]');
          if (dailyQ) {
            dailyQ.addEventListener('keydown', function (e) {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              searchDaily(dailyQ.value);
            });
            dailyQ.addEventListener('search', function () {
              if (!dailyQ.value) renderDailyList();
            });
          }
          // hidden file input for book upload (txt / md / epub)
          const fileInput = document.createElement('input');
          fileInput.type = 'file';
          fileInput.accept = '.txt,.md,.epub';
          fileInput.style.display = 'none';
          fileInput.addEventListener('change', function () {
            const f = fileInput.files && fileInput.files[0];
            if (f) uploadBook(f);
            fileInput.value = '';
          });
          document.body.appendChild(fileInput);
          phoneBookFileInput = fileInput;
          document.addEventListener('visibilitychange', postPhoneState);
          renderPhone();
        }

        const PHONE_REPLIES = ['嗯嗯，我在。', '好呀～', '我记下啦。', '你先忙，我陪着你。'];

        // 房间那头没接住时的保底：直接问宿主（不经过 iframe）
        async function chatViaHost(text) {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 12000) : null;
          try {
            const r = await fetch(BASE + '/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: String(text || ''), via: 'client' }),
              signal: ctrl ? ctrl.signal : undefined,
            });
            const j = await r.json();
            return j && j.ok && j.text ? String(j.text) : null;
          } catch (error) {
            return null;
          } finally {
            if (timer) clearTimeout(timer);
          }
        }

        let lastAck = 0;
        let lastIgnored = 0;
        let lastHerText = '';
        let lastHerAt = 0;
        function sendPhone() {
          if (!phoneEl) return;
          const input = phoneEl.querySelector('.dsh-phone-foot input');
          const text = (input.value || '').trim();
          if (!text) return;
          input.value = '';
          addPhoneMessage(text, 'me');
          const sentAt = Date.now();
          lastAck = 0;
          lastIgnored = 0;
          startTyping();
          const post = function () {
            try {
              frame.contentWindow.postMessage({ type: 'cozy-room-say', text: text }, roomOrigin || '*');
            } catch (error) {}
          };
          post();
          // If the frame was reloading, try once more before giving up.
          setTimeout(function () {
            if (!lastAck && !lastIgnored) post();
          }, 1600);
          // 3.5 秒还没回音：房间那头要么没接住（iframe 没起来），要么她说不出话。
          // 这时候不干等，直接问宿主补一句，别让 ta 盯着一个永远不动的对话框。
          const sentText = text;
          setTimeout(async function () {
            if (lastAck) return;                              // 房间接住了，就由她那边说，别抢话
            if (phoneData.messages.some(function (m) { return m.from === 'her' && m.ts > sentAt; })) return;
            const line = await chatViaHost(sentText);
            if (phoneData.messages.some(function (m) { return m.from === 'her' && m.ts > sentAt; })) return;
            if (line) {
              lastHerText = line;
              lastHerAt = Date.now();
              addPhoneMessage(line, 'her');
            } else {
              addPhoneMessage(PHONE_REPLIES[Math.floor(Math.random() * PHONE_REPLIES.length)], 'her');
            }
            lastIgnored = 0;
          }, 3500);
          // 最后一道兜底：12 秒还是没动静，至少回一句像她的话（不再甩「她没应声」这种像个 bug 的话）
          setTimeout(function () {
            const replied = phoneData.messages.some(function (m) { return m.from === 'her' && m.ts > sentAt; });
            if (replied) return;
            addPhoneMessage(PHONE_REPLIES[Math.floor(Math.random() * PHONE_REPLIES.length)], 'her');
          }, 12000);
        }

        function postPhoneState() {
          try {
            frame.contentWindow.postMessage({
              type: 'cozy-room-phone-state',
              open: !!(phoneEl && phoneEl.classList.contains('open')),
              hidden: !!document.hidden,
            }, roomOrigin || '*');
          } catch (error) {}
        }

        function openPhone() {
          phoneBuild();
          phoneEl.classList.add('open');
          phoneHome();
          renderPhone();
          postPhoneState();
          // 日志小红点：打开手机时顺便问一下今天写过没有
          loadDaily().catch(function () {});
        }

        function closePhone() {
          if (phoneEl) phoneEl.classList.remove('open');
          postPhoneState();
        }

        function togglePhone() {
          phoneBuild();
          if (phoneEl.classList.contains('open')) closePhone();
          else openPhone();
        }

        phoneBadge = document.createElement('span');
        phoneBadge.className = 'dsh-phone-dot';
        phoneBtn.appendChild(phoneBadge);
        phoneBtn.addEventListener('click', function (event) {
          event.stopPropagation();
          togglePhone();
        });

        // Clicking any empty area dismisses the floating panels.
        document.addEventListener('pointerdown', function (event) {
          const t = event.target;
          if (panel && panel.style.display !== 'none' && !panel.contains(t) && !gear.contains(t)) {
            panel.style.display = 'none';
          }
          if (libModal && libModal.style.display !== 'none' && !libModal.contains(t)) {
            libModal.style.display = 'none';
          }
          if (phoneEl && phoneEl.classList.contains('open') && !phoneEl.contains(t) && !phoneBtn.contains(t)) {
            closePhone();
          }
        }, true);


        window.__cozyRoom = {
          get sleeping() { return roomSleeping; },
          get clip() { return roomClip; },
          get out() { return out; },
          get companionState() { return companionState; },
          get companion() {
            return {
              mode: settings.companionMode,
              state: companionState,
              out: out,
              canComeOut: !!settings.canComeOut,
              hourlyReminder: !!settings.hourlyReminder,
              playUntil: playUntil,
              edgeSleepAt: edgeSleepAt,
              outLastHour: outTimesLastHour().length,
              lastRemindedHour: lastRemindedHour,
              fallbackWarned: fallbackWarned,
              planKey: reminderPlanKey,
              planMinute: reminderPlanMinute,
            };
          },
          debugTick: function () {
            try { tickCompanion(); } catch (error) { console.warn(error); }
            try { checkHourly(true); } catch (error) { console.warn(error); }
            return { state: companionState, out: out, lastRemindedHour: lastRemindedHour };
          },
          debugSetRoomState: function (s) {
            s = s || {};
            if (typeof s.sleeping === 'boolean') roomSleeping = s.sleeping;
            if (typeof s.clip === 'string') roomClip = s.clip;
            if (out && (isRoomAsleep() || isRoomReading())) autoRetract('debug');
            return { sleeping: roomSleeping, clip: roomClip, out: out, state: companionState };
          },
          debugSetNow: function (ts) {
            window.__COZY_CLOCK = ts;
            // A fresh clock starts a fresh hour so acceptance can drive HH:02.
            reminderPlanKey = '';
            reminderPlanMinute = -1;
            lastRemindedHour = '';
            return ts;
          },
          debugSetOut: function (on) {
            if (on) {
              outTimes.push(nowMs());
              setOut(true, { auto: true, greet: false });
              startEdgeStay();
            } else {
              goBack('debug');
            }
            return out;
          },
          debugScore: function () { return scoreCompanion(); },
          debugReminder: function () { fireReminder(); return true; },
          // Pops N fallback lines in a row so acceptance can prove no repeat.
          debugPickPool: function (n) {
            const got = [];
            for (let i = 0; i < (n || 3); i += 1) got.push(pickFromPool());
            return got;
          },
          debugClearOutTimes: function () { outTimes = []; return true; },
          // Read-only weather data-layer view, used by the 005 acceptance check.
          get weather() { return weatherCurrent; },
          get weatherState() {
            const city = String(settings.city || '').trim();
            return {
              timeSync: !!settings.timeSync,
              weatherSync: !!settings.weatherSync,
              city: settings.city,
              enabled: !!settings.weatherSync && !!city,
              inFlight: weatherInFlight,
              nextRefreshAt: weatherNextAt,
              refreshInMs: Math.max(0, weatherNextAt - Date.now()),
              geo: readCache(GEO_KEY),
              cache: readWeatherCache(),
            };
          },
          refreshWeather: function (reason) { return refreshWeather(reason || 'manual'); },
          // Read-only view used by the recall-anchor acceptance check.
          get anchor() {
            if (!petWrap) return null;
            const input = findChatInput();
            const c = petWrap.getBoundingClientRect();
            return {
              selector: input ? input.kind : 'fallback',
              input: input ? input.rect : null,
              card: { left: c.left, top: c.top, right: c.right, bottom: c.bottom, width: c.width, height: c.height },
            };
          },
          // TASKS/010 — read-only study state + navigation hooks for acceptance.
          get study() {
            return {
              view: phoneView,
              studyModel: studyState.studyModel,
              books: studyState.books.map(function (b) { return { id: b.id, title: b.title, format: b.format, cursor: b.cursor, chunks: b.chunks, notes: (b.notes || []).length }; }),
              book: studyState.book ? { id: studyState.book.id, title: studyState.book.title, cursor: studyState.book.cursor, chunks: studyState.book.chunks } : null,
              videos: studyState.videos.map(function (v) { return { id: v.id, title: v.title, hasNotes: !!v.notes, hasTranscript: v.notes ? v.notes.hasTranscript : v.hasTranscript }; }),
              purse: { balance: studyState.purse.balance, entries: (studyState.purse.entries || []).length },
              desktopApps: phoneEl ? Array.prototype.map.call(phoneEl.querySelectorAll('.dsh-phone-app'), function (b) { return b.querySelector('.nm') ? b.querySelector('.nm').textContent : ''; }) : [],
            };
          },
          openBooks: function () { openPhone(); showBooks(); },
          openVideos: function () { openPhone(); showVideos(); },
          openPurse: function () { openPhone(); showPurse(); },
        };

        // If weather was already enabled in a previous session, fetch once now.
        // With the default (off) this starts no network request at all.
        weatherKey = weatherSettingsKey();
        if (settings.weatherSync && String(settings.city || '').trim()) {
          refreshWeather('startup');
        }

        // TASKS/009 — restore the previous appearance, then start both clocks.
        if (settings.companionMode !== 'room' && out) {
          setOut(true);
          startEdgeStay();
        }
        applyCompanionMode('boot');
        startCompanionTimers();
      }

      return { inject, apply };
    },
  });
})();



