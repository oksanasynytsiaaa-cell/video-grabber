// Шукає відео на сторінці (без запуску відтворення) й повідомляє background.
// Джерела: теги <video>/<audio>, плеєри Mux, посилання, вбудовані скрипти/JSON
// сторінки та список уже завантажених сторінкою ресурсів.
(() => {
  const cut = (s, n) => Array.from(s || '').slice(0, n).join(''); // не розриває емодзі
  const MEDIA_EXT = /\.(m3u8|mpd|mp4|webm|m4v|mov|mp3|m4a)$/i;
  const URL_RE = /https?:(?:\\?\/){2}[^\s"'<>`()\[\]{}|^]+/g;
  const HINT_RE = /\.(m3u8|mpd|mp4|webm|m4v|mov|mp3|m4a)\b/i;
  const MAX_PER_FRAME = 40;

  const sent = new Set();
  const scannedScripts = new WeakSet();
  let perfIndex = 0;
  let timer;
  // Після оновлення розширення старий код лишається на вже відкритих сторінках і втрачає зв'язок
  // з розширенням. Тоді тихо зупиняємо все, замість помилки «Extension context invalidated».
  const loops = [];
  let observer = null, dead = false;
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  function shutdown() {
    if (dead) return;
    dead = true;
    loops.forEach(clearInterval);
    clearTimeout(timer);
    observer?.disconnect();
  }
  function send(msg) {
    if (dead) return;
    if (!alive()) return shutdown();
    try { chrome.runtime.sendMessage(msg).catch(() => { if (!alive()) shutdown(); }); } catch { shutdown(); }
  }
  const loop = (fn, ms) => loops.push(setInterval(() => { if (!alive()) return shutdown(); fn(); }, ms));

  const isMedia = (u) => { try { return MEDIA_EXT.test(new URL(u).pathname); } catch { return false; } };
  // URL у JSON бувають екрановані: https:\/\/…  &  &amp;
  const unescapeUrl = (raw) => raw
    .replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&')
    .replace(/[\\,;.]+$/, '');

  function collect() {
    const urls = new Set();
    const add = (u, requireExt) => {
      if (!u) return;
      try {
        const abs = new URL(u, location.href).href;
        if (!/^https?:/i.test(abs)) return; // blob: (MSE) не можна завантажити напряму
        if (requireExt && !isMedia(abs)) return;
        urls.add(abs);
      } catch {}
    };

    // 1. Медіа-теги
    document.querySelectorAll('video, audio').forEach((el) => {
      add(el.currentSrc || el.src || el.getAttribute('data-src'));
      el.querySelectorAll('source').forEach((s) => add(s.src || s.getAttribute('data-src')));
    });

    // 2. Плеєри Mux (<mux-player playback-id="…">) — адреса потоку будується з атрибутів
    document.querySelectorAll('mux-player, mux-video').forEach((el) => {
      const id = el.getAttribute('playback-id');
      if (!id) return;
      const domain = el.getAttribute('custom-domain') || 'mux.com';
      const token = el.getAttribute('playback-token');
      add(`https://stream.${domain}/${id.split('?')[0]}.m3u8${token ? '?token=' + encodeURIComponent(token) : ''}`);
    });

    // 3. Мета-теги, прелоади та прямі посилання на файли
    document.querySelectorAll(
      'meta[property^="og:video"], meta[property^="og:audio"], meta[name="twitter:player:stream"]'
    ).forEach((m) => add(m.content, true));
    document.querySelectorAll('link[rel="preload"][as="video"], link[rel="preload"][as="audio"]').forEach((l) => add(l.href));
    document.querySelectorAll('a[href], [data-src], [data-video], [data-video-url], [data-video-src], [data-hls]').forEach((el) => {
      for (const attr of ['href', 'data-src', 'data-video', 'data-video-url', 'data-video-src', 'data-hls']) {
        const v = el.getAttribute(attr);
        if (v && HINT_RE.test(v)) add(v, true);
      }
    });

    // 4. Вбудовані скрипти та JSON (напр. __NEXT_DATA__, конфіг плеєра, JSON-LD)
    for (const s of document.scripts) {
      if (s.src || scannedScripts.has(s)) continue;
      scannedScripts.add(s);
      const text = s.textContent;
      if (!text || text.length > 3_000_000 || !HINT_RE.test(text)) continue;
      for (const m of text.matchAll(URL_RE)) add(unescapeUrl(m[0]), true);
    }

    // 5. Ресурси, які сторінка вже завантажила (у т.ч. до пробудження розширення)
    try {
      const entries = performance.getEntriesByType('resource');
      for (; perfIndex < entries.length; perfIndex++) add(entries[perfIndex].name, true);
    } catch {}

    const fresh = [...urls].filter((u) => !sent.has(u)).slice(0, Math.max(0, MAX_PER_FRAME - sent.size));
    fresh.forEach((u) => sent.add(u));
    if (fresh.length) send({ type: 'found', urls: fresh });
  }

  // ---- назва відео ----
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const PLAYERS = 'video, mux-player, mux-video, iframe';
  const HEADS = 'h1,h2,h3,h4,[role="heading"]';
  const PRE = Node.DOCUMENT_POSITION_PRECEDING, FOL = Node.DOCUMENT_POSITION_FOLLOWING;
  const sized = (el, w, h) => { const r = el.getBoundingClientRect(); return r.width >= w && r.height >= h; };
  const goodHead = (h) => {
    // h1 у «шапці» статті — нормальний заголовок; дрібніші заголовки в шапці зазвичай меню
    if (h.closest('nav,footer,[role="navigation"]') || (h.tagName !== 'H1' && h.closest('header')) || !h.getClientRects().length) return false;
    const tx = textOf(h);
    return tx.length >= 3 && tx.length <= 160;
  };

  // Назва, яку плеєр у рамці (Loom, Vimeo…) сам дав своєму відео.
  function frameTitle() {
    const tx = (document.title || '').replace(/\s+/g, ' ').trim()
      .replace(/\s*[|\-–—·:]\s*(loom|vimeo|wistia|youtube|bunny(\s*stream)?|kinescope|vidyard|player|video)\s*$/i, '').trim();
    if (tx.length < 3 || tx.length > 160) return '';
    if (/^(loom|vimeo|wistia|player|video|video player|embed|iframe|untitled|bunny stream|kinescope|vidyard)$/i.test(tx)) return '';
    if (/^[0-9a-f-]{16,}$/i.test(tx) || /^https?:/i.test(tx) || tx === location.hostname) return '';
    return tx;
  }

  // Елемент-плеєр на сторінці, якому належить це відео.
  function findPlayer(frameUrl, mediaUrl) {
    if (frameUrl) {
      try {
        const f = new URL(frameUrl);
        const frames = [...document.querySelectorAll('iframe')].filter((x) => x.src);
        const same = frames.filter((x) => { try { const u = new URL(x.src); return u.origin === f.origin && u.pathname === f.pathname; } catch { return false; } });
        if (same.length) return same[0];
        const host = frames.filter((x) => { try { return new URL(x.src).hostname === f.hostname; } catch { return false; } });
        if (host.length === 1) return host[0];
      } catch {}
      return null;
    }
    let tokens = [];
    try { tokens = new URL(mediaUrl).pathname.split(/[\/.]/).filter((s) => s.length >= 10 && !/^(playlist|master|manifest|index)$/i.test(s)); } catch {}
    if (!tokens.length) return null;
    for (const el of document.querySelectorAll('video, source, mux-player, mux-video, [poster], [data-src], [data-video], [data-hls]')) {
      const hay = ['src', 'poster', 'playback-id', 'data-src', 'data-video', 'data-hls'].map((a) => el.getAttribute(a) || '').join(' ') + ' ' + (el.currentSrc || '');
      if (tokens.some((tk) => hay.includes(tk))) return el.closest('video, mux-player, mux-video') || el;
    }
    return null;
  }

  // Найближчий заголовок саме до цього плеєра (не «чужий», якщо плеєрів на сторінці кілька).
  function nearHeading(anchor) {
    for (let n = anchor.parentElement, d = 0; n && n !== document.documentElement && d < 40; n = n.parentElement, d++) {
      const heads = [...n.querySelectorAll(HEADS)].filter(goodHead);
      if (!heads.length) continue;
      const before = heads.filter((h) => anchor.compareDocumentPosition(h) & PRE);
      const after = heads.filter((h) => anchor.compareDocumentPosition(h) & FOL);
      const others = [...n.querySelectorAll(PLAYERS)].filter((p) => p !== anchor && !anchor.contains(p) && !p.contains(anchor) && sized(p, 120, 70));
      if (others.length) {
        const prev = others.filter((p) => anchor.compareDocumentPosition(p) & PRE).pop();
        const mine = before.filter((h) => !prev || (prev.compareDocumentPosition(h) & FOL));
        if (mine.length) return textOf(mine[mine.length - 1]);
        const next = others.find((p) => anchor.compareDocumentPosition(p) & FOL);
        const mine2 = after.filter((h) => !next || (next.compareDocumentPosition(h) & PRE));
        return mine2.length ? textOf(mine2[0]) : '';
      }
      const pick = [...before].reverse().find((h) => h.tagName === 'H1') || after.find((h) => h.tagName === 'H1')
        || before[before.length - 1] || after[0];
      if (pick) return textOf(pick);
    }
    return '';
  }

  // Сторінки без справжніх заголовків: назвою вважаємо найбільший напис
  // (серед однаково великих — найближчий до плеєра). Меню, кнопки й посилання не рахуємо.
  function biggestText(anchor) {
    const ay = anchor ? anchor.getBoundingClientRect().top : 0;
    const seen = new Set();
    const cands = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(), i = 0; n && i < 6000; n = walker.nextNode(), i++) {
      const el = n.parentElement;
      if (!el || seen.has(el) || n.nodeValue.trim().length < 3) continue;
      seen.add(el);
      if (el.closest('nav,footer,a,button,[role="navigation"],[role="button"],script,style,noscript,textarea,select')) continue;
      const tx = textOf(el);
      if (tx.length < 3 || tx.length > 160) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const size = parseFloat(getComputedStyle(el).fontSize) || 0;
      if (size >= 18) cands.push({ tx, size, dist: Math.abs(r.top - ay) });
    }
    if (!cands.length) return '';
    const max = Math.max(...cands.map((c) => c.size));
    return cands.filter((c) => c.size >= max - 1).sort((a, b) => a.dist - b.dist)[0].tx;
  }

  // Запасний варіант — головний заголовок сторінки.
  function pageTitle() {
    const h1 = [...document.querySelectorAll('h1')].find(goodHead);
    if (h1) return textOf(h1);
    const big = [...document.querySelectorAll(PLAYERS)].filter((p) => sized(p, 120, 70))
      .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    const near = big ? nearHeading(big) : '';
    if (near) return near;
    const bigText = biggestText(big);
    if (bigText) return bigText;
    const og = document.querySelector('meta[property="og:title"]');
    return (og && og.content) || document.title || '';
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'frameTitle') sendResponse({ title: frameTitle() });
    else if (msg?.type === 'titleFor' && window.top === window) {
      const player = findPlayer(msg.frameUrl, msg.mediaUrl);
      const near = player ? nearHeading(player) : '';
      sendResponse({ title: near || pageTitle(), near: !!near });
    }
  });

  // ---- Pinterest: відкритий пін — це головне відео ----
  // Pinterest сам віддає дані піна: назву і готовий MP4 (картинка й звук разом).
  let pinData = null, pinDataFor = '', pinTriesFor = '', pinTries = 0, pinBusy = false, pinSent = '';
  const HEX32 = /([0-9a-f]{32})/i;
  // Відео, яке зараз грає в головному плеєрі: найбільше видиме на екрані.
  // На його обкладинці записано «відбиток» файлу — за ним впізнаємо слайд каруселі.
  function playingVideo() {
    const best = [...document.querySelectorAll('video')]
      .map((v) => ({ v, r: v.getBoundingClientRect() }))
      .filter((x) => x.r.width >= 150 && x.r.height >= 150 && x.r.bottom > 0 && x.r.top < innerHeight)
      .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
    if (!best) return null;
    // відбиток беремо лише з кадру самого відео (…/videos/…), а не з картинки піна
    const poster = best.v.poster || '';
    return { hash: /\/videos?\//i.test(poster) ? (HEX32.exec(poster) || [])[1] || '' : '', dur: best.v.duration || 0 };
  }
  const pinName = (d) => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    return [d?.title, d?.grid_title, d?.closeup_unified_title, d?.seo_title].map(clean).find((s) => s.length >= 2)
      || cut(clean(d?.description), 100);
  };
  // Запасний шлях: даних піна немає або слайд не знайшовся — позначаємо головним
  // те з уже знайдених відео, чия адреса містить «відбиток» з обкладинки плеєра.
  function markByPlayer(href, d) {
    const p = playingVideo();
    if (!p || !p.hash) return;
    const key = href + '|#' + p.hash;
    if (key === pinSent) return;
    pinSent = key;
    send({ type: 'markMain', pageUrl: href, hash: p.hash, name: d ? pinName(d) : '' });
  }
  async function pinterest() {
    const m = /\/pin\/(?:[\w-]+--)?(\d+)/.exec(location.pathname);
    if (!m) return;
    const href = location.href;
    if (pinDataFor !== href) {
      if (pinBusy) return;
      if (pinTriesFor !== href) { pinTriesFor = href; pinTries = 0; }
      if (pinTries >= 5) return markByPlayer(href, null); // Pinterest кілька разів відмовив
      pinBusy = true;
      try {
        const data = encodeURIComponent(JSON.stringify({ options: { field_set_key: 'unauth_react_main_pin', id: m[1] } }));
        const r = await fetch('/resource/PinResource/get/?data=' + data, {
          headers: { 'X-Pinterest-PWS-Handler': 'www/[username].js', Accept: 'application/json' }
        });
        const d = r.ok ? (await r.json())?.resource_response?.data : null;
        if (d && href === location.href) { pinData = d; pinDataFor = href; pinSent = ''; }
        else pinTries++;
      } catch { pinTries++; } finally { pinBusy = false; }
      if (pinDataFor !== href) return markByPlayer(href, null);
    }
    const d = pinData;
    const valid = (l) => (l ? Object.values(l).filter((v) => v && typeof v.url === 'string') : []);
    const lists = [valid(d.videos?.video_list)];
    for (const p of d.story_pin_data?.pages || []) for (const b of p.blocks || []) lists.push(valid(b.video?.video_list));
    const nonEmpty = lists.filter((l) => l.length);
    if (!nonEmpty.length) return markByPlayer(href, d);
    // Звіряємо з тим, що зараз грає у великому плеєрі: за «відбитком» з обкладинки,
    // а якщо його немає — за тривалістю. Pinterest інколи віддає не всі слайди каруселі.
    const p = playingVideo();
    const fits = (l) => (p?.hash && l.some((v) => v.url.includes(p.hash)))
      || (p?.dur > 0 && Math.abs((l[0].duration || 0) - p.dur * 1000) < 400);
    let list = nonEmpty[0];
    if (p && !p.hash && !p.dur) return; // плеєр ще вантажиться — чекаємо, щоб не вгадувати
    if (p) {
      const found = nonEmpty.filter(fits);
      if (found.length !== 1) return markByPlayer(href, d); // не вгадуємо: шукаємо серед знайденого
      list = found[0];
    } else if (nonEmpty.length > 1) return; // карусель, а плеєра не видно — чекаємо
    const score = (v) => (v.width || 0) * (v.height || 0) * 2 + (/\/expMp4\//.test(v.url) ? 0 : 1);
    const mp4 = list.filter((v) => /\.mp4(\?|$)/i.test(v.url)).sort((a, b) => score(b) - score(a))[0];
    const hls = list.find((v) => /\.m3u8(\?|$)/i.test(v.url));
    const item = mp4 ? { url: mp4.url, kind: 'direct', ext: 'mp4' } : hls ? { url: hls.url, kind: 'hls', ext: 'm3u8' } : null;
    if (!item) return;
    const sentKey = href + '|' + item.url;
    if (sentKey === pinSent) return;
    pinSent = sentKey;
    const name = pinName(d);
    const aliases = [...new Set(list.map((v) => (HEX32.exec(v.url) || [])[1]).filter(Boolean))];
    send({ type: 'foundMain', pageUrl: href, name, aliases, item });
  }
  // ---- Instagram: відкрите відео беремо з даних самого Instagram (цілий MP4 зі звуком) ----
  // У мережі Instagram віддає лише шматки (окремо картинку й звук), тому їх ми не показуємо.
  const IG_ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const igCache = new Map();
  let igSent = '';
  function bigPlayingVideo() {
    return [...document.querySelectorAll('video')]
      .map((v) => ({ v, r: v.getBoundingClientRect() }))
      .filter((x) => x.r.width >= 200 && x.r.height >= 150 && x.r.bottom > 0 && x.r.top < innerHeight && x.r.right > 0 && x.r.left < innerWidth)
      .sort((a, b) => (a.v.paused - b.v.paused) || (b.r.width * b.r.height - a.r.width * a.r.height))[0]?.v || null;
  }
  function igCode(v) {
    const m = location.pathname.match(/^\/(?:[^/]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,})/);
    if (m) return m[1];
    // стрічка: шукаємо посилання на допис поруч із плеєром
    for (let el = v, i = 0; el && i < 25; el = el.parentElement, i++) {
      const a = el.querySelector?.('a[href*="/p/"], a[href*="/reel/"]');
      const mm = a && a.getAttribute('href').match(/\/(?:p|reel)\/([A-Za-z0-9_-]{5,})/);
      if (mm) return mm[1];
    }
    return '';
  }
  async function igMedia(code) {
    if (igCache.has(code)) return igCache.get(code);
    igCache.set(code, null); // поки вантажиться — не питаємо вдруге
    let id = 0n;
    for (const c of code) id = id * 64n + BigInt(IG_ABC.indexOf(c));
    try {
      const r = await fetch(`/api/v1/media/${id}/info/`, { headers: { 'X-IG-App-ID': '936619743392459' }, credentials: 'include' });
      const it = r.ok ? (await r.json())?.items?.[0] : null;
      igCache.set(code, it || false);
      return it || false;
    } catch { igCache.delete(code); return null; }
  }
  async function instagram() {
    const v = bigPlayingVideo();
    if (!v || !(v.duration > 0)) return;
    const code = igCode(v);
    if (!code) return;
    const it = await igMedia(code);
    if (!it) return;
    const near = (d) => Math.abs((d || 0) - v.duration) < 0.7;
    let media = null;
    if (it.carousel_media?.length) {
      const hits = it.carousel_media.filter((c) => c.video_versions?.length && near(c.video_duration));
      if (hits.length === 1) media = hits[0];
    } else if (it.video_versions?.length && near(it.video_duration)) media = it;
    if (!media) return; // грає не це відео (ще не перегорнулось) — не вгадуємо
    const best = [...media.video_versions].sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
    const key = location.href + '|' + best.url;
    if (key === igSent) return;
    igSent = key;
    const cap = (it.caption?.text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
    const name = (cap ? cut(cap, 90) : '') || `${it.user?.username || 'instagram'} — Instagram`;
    send({ type: 'foundMain', pageUrl: location.href, name, aliases: [], item: { url: best.url, kind: 'direct', ext: 'mp4' } });
  }
  if (window.top === window && /(^|\.)instagram\.com$/i.test(location.hostname)) {
    loop(() => { instagram().catch(() => {}); }, 1000);
  }
  // ---- Facebook: цілий MP4 відкритого відео беремо з даних сторінки (за номером відео) ----
  const fbCache = new Map();
  let fbSent = '';
  function fbVideoId(v) {
    const m = location.href.match(/\/(?:videos|reel|reels)\/(?:[^/?#]+\/)?(\d{6,})|[?&]v=(\d{6,})/);
    if (m) return m[1] || m[2];
    for (let el = v, i = 0; el && i < 25; el = el.parentElement, i++) {
      const a = el.querySelector?.('a[href*="/videos/"], a[href*="/reel/"], a[href*="watch/?v="], a[href*="video.php?v="]');
      const mm = a && a.getAttribute('href').match(/\/(?:videos|reel)\/(?:[^/?#]+\/)?(\d{6,})|[?&]v=(\d{6,})/);
      if (mm) return mm[1] || mm[2];
    }
    return '';
  }
  function fbFind(text, id) {
    const res = {};
    const re = /"browser_native_(hd|sd)_url":"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(text))) {
      const around = text.slice(Math.max(0, m.index - 5000), m.index + 800);
      if (!around.includes(`"id":"${id}"`)) continue;
      try { res[m[1]] = res[m[1]] || JSON.parse('"' + m[2] + '"'); } catch {}
    }
    return res.hd || res.sd || '';
  }
  const fbTitle = (t) => (t || '').replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*Facebook\s*$/i, '').trim();
  // Без цілого MP4 (так буває, коли ви увійшли в акаунт) Facebook дає окремі доріжки:
  // картинку й звук. Беремо найкращу доріжку картинки і звук — розширення склеїть їх в один MP4.
  function fbDash(text, id) {
    let i = 0;
    while ((i = text.indexOf('"all_video_dash_prefetch_representations"', i)) >= 0) {
      const j = text.indexOf('[', i);
      let depth = 0, k = j;
      for (; k < text.length; k++) { const c = text[k]; if (c === '[') depth++; else if (c === ']' && !--depth) break; }
      i = k;
      let list;
      try { list = JSON.parse(text.slice(j, k + 1)); } catch { continue; }
      for (const o of list) {
        if (String(o.video_id) !== id) continue;
        const reps = (o.representations || []).filter((r) => r.base_url);
        const video = reps.filter((r) => /^video/.test(r.mime_type)).sort((x, y) => y.bandwidth - x.bandwidth)[0];
        const audio = reps.filter((r) => /^audio/.test(r.mime_type)).sort((x, y) => y.bandwidth - x.bandwidth)[0];
        if (video) return { video: video.base_url, audio: audio?.base_url || '', h: Math.min(video.width || 0, video.height || 0) || video.height || 0 };
      }
    }
    return null;
  }
  async function fbMedia(id) {
    if (fbCache.has(id)) return fbCache.get(id);
    fbCache.set(id, null);
    const look = (text) => ({ url: fbFind(text, id), dash: fbDash(text, id) });
    // 1) дані, що вже є на сторінці
    let found = look([...document.scripts].map((x) => x.textContent).join('\n'));
    let title = fbTitle(document.title);
    // 2) інакше — сторінка цього відео (Facebook віддає дані лише на запит як від браузера)
    if (!found.url && !found.dash) {
      const paths = /\/reels?\//.test(location.pathname) ? [`/reel/${id}`, `/watch/?v=${id}`] : [`/watch/?v=${id}`, `/reel/${id}`];
      for (const path of paths) {
        try {
          const r = await fetch(path, { credentials: 'include', headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
          const t = r.ok ? await r.text() : '';
          found = look(t);
          if (found.url || found.dash) { title = fbTitle((t.match(/<title[^>]*>([^<]*)<\/title>/) || [])[1]); break; }
        } catch {}
      }
    }
    if (!found.url && !found.dash) { fbCache.set(id, false); return false; }
    const out = { ...found, title: /^facebook$/i.test(title) ? '' : title };
    fbCache.set(id, out);
    return out;
  }
  // Підпис під відео (Reels): перший рядок тексту біля плеєра
  function fbCaption(v) {
    for (let el = v, i = 0; el && i < 12; el = el.parentElement, i++) {
      const t = [...(el.querySelectorAll?.('[dir="auto"]') || [])].filter((x) => !x.closest('a')).map((x) => (x.innerText || '').trim()).find((x) => x.length > 15 && !/^\d/.test(x));
      if (t) return t.split('\n')[0];
    }
    return '';
  }
  async function facebook() {
    const v = bigPlayingVideo();
    if (!v || !(v.duration > 0)) return;
    const id = fbVideoId(v);
    if (!id) return;
    const d = await fbMedia(id);
    if (!d) return;
    const item = d.url
      ? { url: d.url, kind: 'direct', ext: 'mp4' }
      : { url: d.dash.video, audio: d.dash.audio, kind: 'pair', ext: 'mp4', label: d.dash.h ? d.dash.h + 'p' : 'MP4' };
    const key = location.href + '|' + item.url;
    if (key === fbSent) return;
    fbSent = key;
    const name = cut(d.title || fbCaption(v) || '', 90) || `Facebook video ${id}`;
    send({ type: 'foundMain', pageUrl: location.href, name, aliases: [], item });
  }
  if (window.top === window && /(^|\.)facebook\.com$/i.test(location.hostname)) {
    loop(() => { facebook().catch(() => {}); }, 1000);
  }
  if (window.top === window && /(^|\.)pinterest\.[a-z.]+$/i.test(location.hostname)) {
    pinterest();
    loop(pinterest, 1000); // Pinterest переходить між пінами без перезавантаження сторінки
  }
  {
    // Будь-який інший сайт: яке відео зараз відкрите — найбільше видиме, а з однакових — те, що грає.
    let playSent = '';
    const watchPlayer = () => {
      const best = [...document.querySelectorAll('video')]
        .map((v) => ({ v, r: v.getBoundingClientRect() }))
        .filter((x) => x.r.width >= 200 && x.r.height >= 120 && x.r.bottom > 0 && x.r.top < innerHeight)
        .sort((a, b) => (a.v.paused - b.v.paused) || (b.r.width * b.r.height - a.r.width * a.r.height))[0];
      if (!best) return;
      const v = best.v;
      const src = /^https?:/.test(v.currentSrc || '') ? v.currentSrc : '';
      const hash = (HEX32.exec(v.poster || '') || [])[1] || '';
      const dur = Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : 0;
      if (!src && !hash && !dur) return;
      const area = Math.round(best.r.width * best.r.height);
      const k = [src, hash, dur, location.href].join('|');
      if (k === playSent) return;
      playSent = k;
      send({ type: 'playing', src, hash, dur, area, playing: !v.paused });
    };
    loop(watchPlayer, 1000);
  }

  const schedule = () => { if (dead) return; if (!alive()) return shutdown(); clearTimeout(timer); timer = setTimeout(collect, 700); };
  collect();
  observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['src', 'href', 'playback-id', 'data-src']
  });
  document.addEventListener('play', schedule, true);
  document.addEventListener('loadedmetadata', schedule, true);
  window.addEventListener('load', schedule);
})();
