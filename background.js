// Обрізає текст, не розриваючи емодзі навпіл
const cut = (s, n) => Array.from(s || '').slice(0, n).join('');
// Service worker: перехоплює мережеві відповіді, визначає медіа та зберігає список по вкладках.

const EXT_BY_CT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'video/x-matroska': 'mkv', 'video/x-flv': 'flv', 'video/ogg': 'ogv',
  'video/x-m4v': 'm4v', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/webm': 'weba',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/opus': 'opus'
};
const FILE_EXT_RE = /\.(mp4|webm|m4v|mov|mkv|flv|avi|ogv|mp3|m4a|aac|ogg|opus|wav)$/;
const MIN_DIRECT_SIZE = 50 * 1024;
// YouTube віддає розрізані шматки та використовує DRM/ToS-обмеження — не чіпаємо.
const IGNORED_HOSTS = /(^|\.)(googlevideo\.com|youtube\.com)$/;
// Службові файли самих Facebook/Instagram (звуки сповіщень, ресурси інтерфейсу) — це не відео.
const STATIC_HOSTS = /^static\.(xx\.fbcdn\.net|cdninstagram\.com)$/;

function classify(url, contentType = '') {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (ct.includes('mpegurl') || path.endsWith('.m3u8')) return { kind: 'hls', ext: 'm3u8' };
  if (ct === 'application/dash+xml' || path.endsWith('.mpd')) return { kind: 'dash', ext: 'mpd' };
  if (ct === 'video/mp2t' || /\.(ts|m4s)$/.test(path)) return null; // сегменти
  const m = path.match(FILE_EXT_RE);
  const mediaCt = ct.startsWith('video/') || ct.startsWith('audio/');
  if (mediaCt) return { kind: 'direct', ext: EXT_BY_CT[ct] || (m && m[1]) || ct.split('/')[1] };
  if (m && (ct === '' || ct === 'application/octet-stream' || ct === 'binary/octet-stream')) {
    return { kind: 'direct', ext: m[1] };
  }
  return null;
}

// Instagram і Facebook (сервери fbcdn) віддають відео шматками: окремо картинку й звук,
// діапазонами байтів. Самі по собі ці шматки непридатні, тож їх не показуємо.
function isFbDashPiece(url, host) {
  if (!/(^|\.)fbcdn\.net$/.test(host)) return false;
  try {
    const u = new URL(url);
    if (u.searchParams.has('bytestart') || u.searchParams.has('byteend')) return true;
    const tag = (JSON.parse(atob(decodeURIComponent(u.searchParams.get('efg') || ''))).vencode_tag || '').toLowerCase();
    return /dash/.test(tag) && !/progressive/.test(tag);
  } catch { return false; }
}

function dedupeKey(url) {
  try {
    const u = new URL(url);
    ['range', 'bytestart', 'byteend', 'rn', 'rbuf'].forEach((p) => u.searchParams.delete(p));
    u.hash = '';
    return u.href;
  } catch { return url; }
}

function headerValue(headers, name) {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : '';
}

// ---- значок: під час завантаження показує відсоток, інакше — кількість знайдених відео ----
let progressText = ''; // напр. «42%», поки щось качається
function paintBadge(tabId, count) {
  const text = progressText || (count ? String(count) : '');
  chrome.action.setBadgeBackgroundColor({ tabId, color: progressText ? '#16a34a' : '#2563eb' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}
async function refreshProgress() {
  const all = await chrome.storage.session.get(null);
  const running = Object.entries(all).filter(([k, v]) => k.startsWith('job:') && v.status === 'run').map(([, v]) => v);
  const text = running.length
    ? Math.round(running.reduce((s, j) => s + (j.pct || 0), 0) / running.length) + '%'
    : '';
  if (text === progressText) return;
  progressText = text;
  for (const tab of await chrome.tabs.query({})) paintBadge(tab.id, (all['tab:' + tab.id] || []).length);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && Object.keys(changes).some((k) => k.startsWith('job:'))) refreshProgress();
});

// Ім'я файлу, яким сервер сам пропонує його зберегти.
function dispositionName(value) {
  if (!value) return '';
  let name = '';
  const star = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(value);
  if (star) { try { name = decodeURIComponent(star[1].trim()); } catch {} }
  if (!name) { const m = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(value); if (m) name = (m[2] ?? m[1]).trim(); }
  name = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_+]+/g, ' ').trim();
  if (name.length < 3 || /^[0-9a-f-]{12,}$/i.test(name) || !/\p{L}{2}/u.test(name)) return '';
  if (/^(video|download|file|source|original|master|index|low|medium|high|output|untitled|playlist)\d*$/i.test(name)) return '';
  return cut(name, 160);
}

// Loom, Vimeo та Wistia самі повідомляють назву відео за його адресою.
async function serviceTitle(urls) {
  for (const u of urls) {
    let api = '';
    let m;
    if ((m = /^https:\/\/(?:www\.)?loom\.com\/(?:embed|share)\/([0-9a-f]{16,})/i.exec(u))) {
      api = 'https://www.loom.com/v1/oembed?url=' + encodeURIComponent('https://www.loom.com/share/' + m[1]);
    } else if ((m = /^https:\/\/player\.vimeo\.com\/video\/(\d+)/i.exec(u))) {
      let h = '';
      try { h = new URL(u).searchParams.get('h') || ''; } catch {}
      api = 'https://vimeo.com/api/oembed.json?url=' + encodeURIComponent('https://vimeo.com/' + m[1] + (h ? '/' + h : ''));
    } else if ((m = /^https:\/\/fast\.wistia\.(?:net|com)\/embed\/(?:iframe|medias)\/([a-z0-9]+)/i.exec(u))) {
      api = 'https://fast.wistia.com/oembed?url=' + encodeURIComponent('https://home.wistia.com/medias/' + m[1]);
    }
    if (!api) continue;
    try {
      const r = await fetch(api, { credentials: 'omit' });
      if (!r.ok) continue;
      const title = String((await r.json()).title || '').replace(/\s+/g, ' ').trim();
      if (title.length >= 3) return cut(title, 160);
    } catch {}
  }
  return '';
}

// ---- назва кожного відео: з його власного плеєра або найближчого заголовка ----
// Визначаємо одразу після знахідки, поки відкрита саме та сторінка (урок), і запам'ятовуємо.
const nameTimers = {};
function scheduleNames(tabId, delay = 1500) {
  clearTimeout(nameTimers[tabId]);
  nameTimers[tabId] = setTimeout(() => resolveNames(tabId), delay);
}
async function askFrame(tabId, frameId, msg) {
  try { return await chrome.tabs.sendMessage(tabId, msg, { frameId }); } catch { return null; }
}
async function resolveNames(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { return; }
  const key = 'tab:' + tabId;
  const items = (await chrome.storage.session.get(key))[key] || [];
  const todo = items.filter((i) => (!i.name || i.nameWeak) && i.pageUrl === tab.url);
  if (!todo.length) return;
  let frames = [];
  try { frames = (await chrome.webNavigation.getAllFrames({ tabId })) || []; } catch {}
  const byId = new Map(frames.map((f) => [f.frameId, f]));
  const found = {};
  for (const it of todo) {
    let name = '', weak = false, frameUrl = '';
    if (it.frameId > 0) {
      const chain = [];
      let f = byId.get(it.frameId);
      for (; f; f = f.parentFrameId >= 0 ? byId.get(f.parentFrameId) : null) {
        chain.push(f.url);
        if (f.parentFrameId <= 0) { if (f.frameId !== 0) frameUrl = f.url || ''; break; }
      }
      name = await serviceTitle(chain);
      if (!name) name = (await askFrame(tabId, it.frameId, { type: 'frameTitle' }))?.title || '';
    } else {
      name = await serviceTitle([tab.url]);
    }
    if (!name) {
      const r = await askFrame(tabId, 0, { type: 'titleFor', frameUrl, mediaUrl: it.url });
      name = r?.title || '';
      weak = !r?.near;
    }
    if (name) found[it.key] = { name, weak };
  }
  queue = queue.then(async () => {
    const cur = (await chrome.storage.session.get(key))[key] || [];
    let changed = false;
    for (const i of cur) {
      const f = found[i.key];
      if (!f || (i.name && !i.nameWeak) || (i.name === f.name && !!i.nameWeak === f.weak)) continue;
      i.name = f.name; i.nameWeak = f.weak; changed = true;
    }
    if (changed) await chrome.storage.session.set({ [key]: cur });
  }).catch((e) => console.warn('names failed', e));
}

// Серіалізуємо записи, щоб паралельні події не затирали одне одного.
let queue = Promise.resolve();
// Позначка головного відео за «відбитком» (Pinterest): лишається, доки відео не з'явиться в списку.
const pendingMain = new Map();
const pagePathOf = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, ''); } catch { return u; } };
function applyMark(items, mark) {
  const hit = items.filter((i) => i.url.toLowerCase().includes(mark.hash));
  if (!hit.length) return false;
  for (const i of items) if (i.main && !hit.includes(i) && pagePathOf(i.pageUrl) === pagePathOf(mark.pageUrl)) i.main = false;
  for (const i of hit) Object.assign(i, { main: true, aliases: [mark.hash], pageUrl: mark.pageUrl, ...(mark.name ? { name: mark.name, nameWeak: false } : {}) });
  return true;
}

function addItem(tabId, item) {
  queue = queue.then(async () => {
    const key = 'tab:' + tabId;
    const items = (await chrome.storage.session.get(key))[key] || [];
    const dk = dedupeKey(item.url);
    const existing = items.find((i) => i.key === dk);
    if (item.main) {
      // на сторінці лише одне головне відео: попередній слайд перестає бути головним
      const path = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, ''); } catch { return u; } };
      for (const i of items) if (i.main && i.key !== dk && path(i.pageUrl) === path(item.pageUrl)) i.main = false;
    }
    if (existing) {
      // доповнюємо відсутні дані (напр. розмір)
      if (!existing.size && item.size) existing.size = item.size;
      if (item.main) Object.assign(existing, { main: true, aliases: item.aliases, pageUrl: item.pageUrl, ...(item.name ? { name: item.name, nameWeak: false } : {}) });
    } else {
      if (items.length >= 100) items.shift();
      items.push({ ...item, key: dk, ts: Date.now() });
      const mark = pendingMain.get(tabId);
      if (mark && !item.main) applyMark(items, mark);
      scheduleNames(tabId);
    }
    await chrome.storage.session.set({ [key]: items });
    paintBadge(tabId, items.length);
  }).catch((e) => console.warn('addItem failed', e));
}

async function tabInfo(tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    return { pageUrl: t.url || '', title: t.title || '' };
  } catch { return { pageUrl: '', title: '' }; }
}

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (d.tabId < 0 || d.statusCode >= 400) return;
    if (d.initiator && d.initiator.startsWith('chrome-extension://')) return; // власні запити розширення
    let host;
    try { host = new URL(d.url).hostname; } catch { return; }
    if (IGNORED_HOSTS.test(host) || STATIC_HOSTS.test(host)) return;
    if (isFbDashPiece(d.url, host)) return;

    const ct = headerValue(d.responseHeaders, 'content-type');
    const cls = classify(d.url, ct);
    if (!cls) return;

    let size = parseInt(headerValue(d.responseHeaders, 'content-length'), 10) || 0;
    const range = headerValue(d.responseHeaders, 'content-range'); // bytes 0-1/12345
    const total = range.match(/\/(\d+)$/);
    if (total) size = parseInt(total[1], 10);
    if (cls.kind === 'direct' && size && size < MIN_DIRECT_SIZE) return;
    if (cls.kind !== 'direct') size = 0; // це вага плейлиста, а не відео

    const fileName = cls.kind === 'direct' ? dispositionName(headerValue(d.responseHeaders, 'content-disposition')) : '';
    tabInfo(d.tabId).then((info) =>
      addItem(d.tabId, { ...(fileName ? { name: fileName } : {}), url: d.url, kind: cls.kind, ext: cls.ext, contentType: ct, size, origin: /^https?:/.test(d.initiator || '') ? d.initiator : '', frameId: d.frameId, ...info })
    );
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

// Знахідки з content script (<video>, <source>, og:video)
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'startJob') {
    // Завдання стартує тут, а не в меню: меню може закритися будь-якої миті.
    (async () => {
      await chrome.storage.session.set({ ['job:' + msg.job.id]: msg.job });
      await chrome.tabs.create({ url: chrome.runtime.getURL('downloader.html?' + msg.query), active: false });
    })();
    return;
  }
  if (msg?.type === 'names') { resolveNames(msg.tabId); return; }
  if (msg?.type === 'foundMain' && sender.tab && msg.item?.url) {
    // головне відео сторінки (напр. відкритий пін на Pinterest)
    pendingMain.delete(sender.tab.id);
    addItem(sender.tab.id, {
      ...msg.item, contentType: '', size: 0, main: true, aliases: msg.aliases || [],
      origin: /^https?:/.test(sender.origin || '') ? sender.origin : '', frameId: 0,
      pageUrl: msg.pageUrl || sender.tab.url || '', title: sender.tab.title || '',
      ...(msg.name ? { name: msg.name } : {})
    });
    return;
  }
  if (msg?.type === 'markMain' && sender.tab && /^[0-9a-f]{32}$/i.test(msg.hash || '')) {
    // головне відео за «відбитком» з обкладинки плеєра; якщо ще не знайдене — чекаємо його
    const tabId = sender.tab.id;
    const mark = { hash: msg.hash.toLowerCase(), pageUrl: msg.pageUrl || sender.tab.url || '', name: msg.name || '' };
    pendingMain.set(tabId, mark);
    queue = queue.then(async () => {
      const key = 'tab:' + tabId;
      const items = (await chrome.storage.session.get(key))[key] || [];
      if (!applyMark(items, mark)) {
        // потрібне відео ще не підвантажилось — принаймні знімаємо позначку з невірного
        for (const i of items) if (i.main && pagePathOf(i.pageUrl) === pagePathOf(mark.pageUrl)) i.main = false;
      }
      await chrome.storage.session.set({ [key]: items });
    }).catch(() => {});
    return;
  }
  if (msg?.type === 'playing' && sender.tab) {
    // що зараз відкрите у плеєрі; з кількох рамок сторінки беремо найбільший плеєр
    const tabId = sender.tab.id, key = 'play:' + tabId;
    queue = queue.then(async () => {
      const cur = (await chrome.storage.session.get(key))[key];
      const rec = { src: msg.src || '', hash: (msg.hash || '').toLowerCase(), dur: msg.dur || 0, area: msg.area || 0,
        playing: !!msg.playing, frameId: sender.frameId, pageUrl: sender.tab.url || '', ts: Date.now() };
      const keep = cur && cur.frameId !== rec.frameId && cur.area > rec.area && Date.now() - cur.ts < 15000
        && pagePathOf(cur.pageUrl) === pagePathOf(rec.pageUrl);
      if (!keep) await chrome.storage.session.set({ [key]: rec });
    }).catch(() => {});
    return;
  }
  if (msg?.type === 'directJob') {
    (async () => {
      let id;
      try { id = await chrome.downloads.download({ url: msg.url, filename: msg.filename, saveAs: !!msg.saveAs }); } catch { return; }
      if (id == null) return;
      await chrome.storage.session.set({ ['job:' + msg.job.id]: { ...msg.job, downloadId: id } });
      pollDirect();
    })();
    return;
  }
  if (msg?.type !== 'found' || !sender.tab) return;
  const tabId = sender.tab.id;
  for (const url of msg.urls || []) {
    let host;
    try { host = new URL(url).hostname; } catch { continue; }
    if (IGNORED_HOSTS.test(host) || STATIC_HOSTS.test(host) || isFbDashPiece(url, host)) continue;
    const cls = classify(url) || { kind: 'direct', ext: 'mp4' };
    addItem(tabId, {
      url, kind: cls.kind, ext: cls.ext, contentType: '', size: 0, origin: /^https?:/.test(sender.origin || '') ? sender.origin : '', frameId: sender.frameId || 0,
      pageUrl: sender.tab.url || '', title: sender.tab.title || ''
    });
  }
});

// Новий документ у вкладці — скидаємо список
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  chrome.storage.session.remove(['tab:' + d.tabId, 'play:' + d.tabId]);
  pendingMain.delete(d.tabId);
  paintBadge(d.tabId, 0);
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  chrome.storage.session.remove(['tab:' + tabId, 'play:' + tabId]);
  pendingMain.delete(tabId);
  // Якщо закрили вкладку-завантажувач — прибираємо її завдання та правило заголовків.
  const all = await chrome.storage.session.get(null);
  for (const [k, job] of Object.entries(all)) {
    if (!k.startsWith('job:') || job.tabId !== tabId) continue;
    if (job.ruleId) chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [job.ruleId] }).catch(() => {});
    if (job.status === 'run' || job.status === 'unsaved') chrome.storage.session.remove([k, 'save:' + job.id]);
  }
});

// ---- звичайні файли (mp4/mp3…): качає сам браузер, ми лише показуємо прогрес у меню ----
async function directJobs() {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all).filter(([k, v]) => k.startsWith('job:') && v.dl && v.status === 'run');
}
let polling = false;
async function pollDirect() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const jobs = await directJobs();
      if (!jobs.length) break;
      for (const [k, job] of jobs) {
        const [d] = await chrome.downloads.search({ id: job.downloadId });
        if (!d || (d.state === 'interrupted' && d.error === 'USER_CANCELED')) { await chrome.storage.session.remove(k); continue; }
        if (d.state === 'interrupted' && job.fallback) {
          // сайт відмовив браузеру (часто перевіряє, з якої сторінки запит) — качаємо власним завантажувачем
          const { fallback, downloadId, dl, ...rest } = job;
          await chrome.storage.session.set({ [k]: { ...rest, pct: 0, bytes: 0 } });
          chrome.downloads.erase({ id: downloadId }).catch(() => {});
          await chrome.tabs.create({ url: chrome.runtime.getURL('downloader.html?' + fallback), active: false });
          continue;
        }
        const patch = d.state === 'complete' ? { status: 'done', pct: 100 }
          : d.state === 'interrupted' ? { status: 'error', error: d.error || '?' }
          : { pct: d.totalBytes > 0 ? (d.bytesReceived / d.totalBytes) * 100 : 0 };
        await chrome.storage.session.set({ [k]: { ...job, ...patch, bytes: d.bytesReceived } });
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  } finally { polling = false; }
}
chrome.downloads.onChanged.addListener((d) => { if (d.state) pollDirect(); });
pollDirect();
