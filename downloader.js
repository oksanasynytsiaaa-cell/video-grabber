// Завантажувач HLS: тягне сегменти, за потреби розшифровує AES-128 і збирає один файл.
// Два режими:
//  - фоновий (є параметр job): якість уже обрано в меню, прогрес пишемо в storage, вкладка закривається сама;
//  - ручний: показуємо вибір якості на цій сторінці.
// Розбір плейлистів — у hls.js.

const params = new URLSearchParams(location.search);
const playlistUrl = params.get('url');
const baseName = params.get('title') || 'video';
const referer = params.get('referer') || '';
const jobId = params.get('job');
const jobLabel = params.get('label') || 'video';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const abort = new AbortController();
let cancelled = false;
let myTabId = null;
let ruleId = null;

$('title').textContent = baseName;
$('cancel').onclick = () => { cancelled = true; abort.abort(); statusEl.textContent = t('cancelled'); };

function warn(t) { $('warn').hidden = false; $('warn').textContent = t; }

// ---- звіт про прогрес для меню розширення ----
let jobState = null, lastWrite = 0, writing = Promise.resolve();
function report(patch, force) {
  if (!jobId) return writing;
  jobState = { ...jobState, ...patch };
  const now = Date.now();
  if (!force && now - lastWrite < 600) return writing;
  lastWrite = now;
  const snapshot = jobState;
  writing = writing.then(() => chrome.storage.session.set({ ['job:' + jobId]: snapshot })).catch(() => {});
  return writing;
}

async function setup() {
  const tab = await chrome.tabs.getCurrent();
  myTabId = tab ? tab.id : null;
  if (referer && myTabId != null) {
    const { ruleSeq = 9100 } = await chrome.storage.session.get('ruleSeq');
    await chrome.storage.session.set({ ruleSeq: ruleSeq + 1 });
    ruleId = ruleSeq;
    await setHeaderRule(ruleId, referer, myTabId).catch(() => { ruleId = null; });
  }
  if (jobId) {
    const k = 'job:' + jobId;
    jobState = (await chrome.storage.session.get(k))[k] || { id: jobId, src: playlistUrl, label: jobLabel, pct: 0, status: 'run' };
    await report({ tabId: myTabId, ruleId }, true);
  }
}

async function fetchRetry(url, as = 'buffer', tries = 5, range = null) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    if (cancelled) throw new Error('cancelled');
    try {
      const headers = range ? { Range: `bytes=${range[0]}-${range[0] + range[1] - 1}` } : undefined;
      const r = await fetch(url, { signal: abort.signal, headers });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (as === 'text') return await r.text();
      const buf = await r.arrayBuffer();
      // сервер проігнорував Range і віддав увесь файл — вирізаємо потрібний шматок самі
      return range && r.status !== 206 ? buf.slice(range[0], range[0] + range[1]) : buf;
    } catch (e) { lastErr = e; if (cancelled) throw e; await new Promise((res) => setTimeout(res, 600 * (i + 1))); }
  }
  throw lastErr;
}

const keyCache = new Map();
async function getKey(k) {
  if (!keyCache.has(k.uri)) {
    keyCache.set(k.uri, fetchRetry(k.uri).then((buf) =>
      crypto.subtle.importKey('raw', buf, 'AES-CBC', false, ['decrypt'])));
  }
  return keyCache.get(k.uri);
}
function ivFor(seg) {
  const iv = new Uint8Array(16);
  if (seg.key.iv) {
    const hex = seg.key.iv.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.substr(i * 2, 2), 16);
  } else {
    new DataView(iv.buffer).setUint32(12, seg.seq);
  }
  return iv;
}
async function loadSegment(seg) {
  let buf = await fetchRetry(seg.url, 'buffer', 5, seg.range);
  if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
    const key = await getKey(seg.key);
    buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivFor(seg) }, key, buf);
  } else if (seg.key && seg.key.method && seg.key.method !== 'AES-128') {
    throw new Error(t('errDrm', { m: seg.key.method }));
  }
  return new Blob([buf]);
}

let downloadId = null; // для значка папки в меню (перший збережений файл — відео)
const unsavedErr = () => Object.assign(new Error(t('cancelled')), { unsaved: true });

// Зберігає blob через завантаження браузера і чекає, поки файл справді запишеться на диск.
async function saveBlob(blob, name, forceAsk) {
  const st = await saveSettings();
  const ask = forceAsk || st.mode === 'ask' || params.get('ask') === '1';
  const url = URL.createObjectURL(blob);
  try {
    let id;
    try {
      id = await chrome.downloads.download({ url, filename: withSubdir(name, st), saveAs: ask });
    } catch (e) {
      if (/cancel/i.test(e.message || '')) throw unsavedErr();
      // браузеру не сподобалась назва файлу — пробуємо безпечну
      name = 'video-' + Date.now().toString(36) + name.slice(name.lastIndexOf('.'));
      try {
        id = await chrome.downloads.download({ url, filename: withSubdir(name, st), saveAs: ask });
      } catch (e2) {
        if (/cancel/i.test(e2.message || '')) throw unsavedErr();
        throw e2;
      }
    }
    if (id == null) throw unsavedErr();
    await new Promise((resolve, reject) => {
      const onChange = (d) => {
        if (d.id !== id || !d.state) return;
        if (d.state.current === 'complete') { chrome.downloads.onChanged.removeListener(onChange); resolve(); }
        else if (d.state.current === 'interrupted') {
          chrome.downloads.onChanged.removeListener(onChange);
          reject(d.error?.current === 'USER_CANCELED' ? unsavedErr() : new Error(t('errInterrupted')));
        }
      };
      chrome.downloads.onChanged.addListener(onChange);
    });
    if (downloadId == null) downloadId = id;
    return name;
  } finally { URL.revokeObjectURL(url); }
}

// Якщо збереження скасували — скачане не викидаємо: чекаємо кнопки «Зберегти» в меню.
async function saveKeeping(blob, name) {
  let force = false;
  for (;;) {
    try { return await saveBlob(blob, name, force); } catch (e) {
      if (!e.unsaved || !jobId) throw e;
      statusEl.textContent = t('unsaved');
      await report({ status: 'unsaved' }, true);
      const k = 'save:' + jobId;
      await new Promise((res) => {
        const f = (ch, area) => {
          if (area === 'session' && ch[k]?.newValue) { chrome.storage.onChanged.removeListener(f); res(); }
        };
        chrome.storage.onChanged.addListener(f);
      });
      await chrome.storage.session.remove(k);
      await report({ status: 'run' }, true);
      statusEl.textContent = t('saving');
      force = true;
    }
  }
}

// Перепаковує шматки TS (або звук AAC) у фрагментований MP4 — щоб далі зібрати звичайний MP4.
async function tsToFmp4(parts) {
  const tm = new muxjs.mp4.Transmuxer();
  const out = [];
  let init = null;
  tm.on('data', (s) => {
    if (!init || s.initSegment.length > init.length) init = s.initSegment;
    out.push(new Blob([s.data]));
  });
  for (let i = 0; i < parts.length; i++) {
    if (cancelled) throw new Error('cancelled');
    tm.push(new Uint8Array(await parts[i].arrayBuffer()));
    tm.flush();
    if (i % 10 === 0) await new Promise((r) => setTimeout(r)); // даємо сторінці «подихати»
  }
  if (!init || !out.length) throw new Error('transmux produced nothing');
  return { init, parts: out };
}

// Готує доріжку до збирання: { init, parts } у форматі фрагментованого MP4.
async function asFmp4(track) {
  if (track.fmp4) {
    if (!track.initBlob) throw new Error('no init segment');
    return { init: new Uint8Array(await track.initBlob.arrayBuffer()), parts: track.parts };
  }
  if (!window.muxjs) throw new Error('no muxjs');
  const head = new Uint8Array(await track.parts[0].slice(0, 2).arrayBuffer());
  const ts = head[0] === 0x47, adts = head[0] === 0xff && (head[1] & 0xf0) === 0xf0;
  if (!ts && !adts) throw new Error('unknown segment format');
  return tsToFmp4(track.parts);
}

// Завантажує всі шматки одного media-плейлиста (відео або звук).
async function fetchTrack(url, { label = t('segments'), from = 0, to = 100 } = {}) {
  $('variants').textContent = '';
  statusEl.textContent = t('readingPlaylist');
  const text = await fetchRetry(url, 'text');
  const { segs, map, duration, live } = parseMedia(text, url);
  if (!segs.length) throw new Error(t('errNoSegs'));
  if (live) warn(t('liveWarn'));

  $('barWrap').hidden = false;
  $('cancel').hidden = false;

  const parts = new Array(segs.length);
  let done = 0, next = 0, bytes = 0;
  const base = jobState?.baseBytes || 0;
  const update = () => {
    const frac = done / segs.length;
    $('bar').style.width = (frac * 100).toFixed(1) + '%';
    statusEl.textContent = `${label}: ${done} / ${segs.length} · ${fmtSize(bytes)}`
      + (duration ? ` · ${t('minutes', { n: Math.round(duration / 60) })}` : '');
    report({ pct: from + frac * (to - from), bytes: base + bytes });
  };
  update();

  const initBlob = map ? new Blob([await fetchRetry(map.url, 'buffer', 5, map.range)]) : null;

  // Перша справжня помилка зупиняє решту потоків; саме її (а не наслідкові
  // «aborted») показуємо користувачу.
  let firstError = null;
  async function worker() {
    while (!cancelled && !firstError) {
      const i = next++;
      if (i >= segs.length) return;
      try {
        parts[i] = await loadSegment(segs[i]);
      } catch (e) {
        if (!firstError && e.name !== 'AbortError') firstError = new Error(`${e.message || e} (#${i + 1}/${segs.length})`);
        throw e;
      }
      bytes += parts[i].size;
      done++; update();
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 6 }, worker));
  const rejected = results.find((r) => r.status === 'rejected');
  if (firstError) throw firstError;
  if (rejected) throw rejected.reason;
  if (cancelled) throw new Error('cancelled');
  if (jobState) jobState.baseBytes = base + bytes;

  const first = segs[0].url.split(/[?#]/)[0].toLowerCase();
  const fmp4 = !!map || /\.(m4s|mp4|m4v|m4a|cmfv|cmfa)$/.test(first);
  return { parts, initBlob, fmp4, first };
}

// Запасний варіант, якщо зібрати один MP4 не вдалося: зберігаємо як є.
async function saveRaw(track, audio) {
  let ext;
  if (track.fmp4) ext = audio ? 'm4a' : 'mp4';
  else ext = audio && track.first.endsWith('.aac') ? 'aac' : 'ts';
  const blob = new Blob([...(track.initBlob ? [track.initBlob] : []), ...track.parts], { type: track.fmp4 ? 'video/mp4' : 'video/mp2t' });
  return saveKeeping(blob, `${baseName}${audio ? ' (audio)' : ''}.${ext}`);
}

async function run(videoUrl, audioUrl) {
  const video = await fetchTrack(videoUrl, { label: audioUrl ? t('videoPart') : t('segments'), to: audioUrl ? 75 : 90 });
  const audio = audioUrl ? await fetchTrack(audioUrl, { label: t('audioPart'), from: 75, to: 90 }) : null;

  // Відео і звук — в один звичайний MP4 (без перекодування).
  let blob = null;
  try {
    statusEl.textContent = t('converting');
    const inputs = [await asFmp4(video)];
    if (audio) inputs.push(await asFmp4(audio));
    blob = await MP4.flatten(inputs, (f) => {
      statusEl.textContent = `${t('converting')} ${Math.round(f * 100)}%`;
      report({ pct: 90 + f * 9 });
    });
  } catch (e) {
    if (cancelled) throw e;
    console.warn('mp4 build failed, saving as is', e);
    blob = null;
  }
  if (blob) {
    statusEl.textContent = t('saving');
    const f = await saveKeeping(blob, `${baseName}.mp4`);
    return finish(t('doneOne', { f }), f, '');
  }

  const v = await saveRaw(video, false);
  if (audio) {
    const a = await saveRaw(audio, true);
    warn(t('mergeHint', { v, a }));
    return finish(t('doneTwo', { v, a }), v, 'two');
  }
  return finish(t('doneOne', { f: v }) + (v.endsWith('.ts') ? t('tsHint') : ''), v, v.endsWith('.ts') ? 'ts' : '');
}

async function finish(msg, file, note) {
  $('cancel').hidden = true;
  statusEl.textContent = msg;
  if (ruleId) chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  if (jobId) {
    await report({ status: 'done', pct: 100, file, note, downloadId }, true);
    if (myTabId != null) chrome.tabs.remove(myTabId); // фонова вкладка більше не потрібна
  }
}

// Цілий файл з прогресом. from/to — частка загального прогресу (у відсотках).
async function fetchWhole(url, from, to, label) {
  const r = await fetch(url, { signal: abort.signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const total = parseInt(r.headers.get('content-length') || '0', 10);
  const reader = r.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); bytes += value.length;
    const pct = from + (total ? (bytes / total) * (to - from) : 0);
    $('bar').style.width = pct.toFixed(1) + '%';
    statusEl.textContent = `${label} ${fmtSize(bytes)}` + (total ? ' / ' + fmtSize(total) : '');
    report({ pct, bytes });
  }
  const out = new Uint8Array(bytes);
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// Фрагментований MP4 цілим файлом: «зміст» (ftyp+moov) і далі самі дані.
function splitFmp4(b) {
  let o = 0;
  while (o + 8 <= b.length) {
    const size = b[o] * 16777216 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    if (size < 8) break;
    o += size;
    if (type === 'moov') return { init: b.slice(0, o), parts: [new Blob([b.slice(o)])] };
  }
  throw new Error('no moov');
}

// Окремі доріжки картинки й звуку (Facebook): качаємо обидві й склеюємо в один MP4.
async function runPair(videoUrl, audioUrl) {
  $('barWrap').hidden = false;
  $('cancel').hidden = false;
  const v = await fetchWhole(videoUrl, 0, audioUrl ? 80 : 95, t('videoPart'));
  const a = audioUrl ? await fetchWhole(audioUrl, 80, 95, t('audioPart')) : null;
  let blob = null;
  try {
    statusEl.textContent = t('converting');
    const inputs = [splitFmp4(v)];
    if (a) inputs.push(splitFmp4(a));
    blob = await MP4.flatten(inputs);
  } catch (e) {
    if (cancelled) throw e;
    console.warn('mp4 build failed, saving as is', e);
  }
  if (blob) {
    statusEl.textContent = t('saving');
    const f = await saveKeeping(blob, `${baseName}.mp4`);
    return finish(t('doneOne', { f }), f, '');
  }
  const vf = await saveKeeping(new Blob([v], { type: 'video/mp4' }), `${baseName}.mp4`);
  if (!a) return finish(t('doneOne', { f: vf }), vf, '');
  const af = await saveKeeping(new Blob([a], { type: 'audio/mp4' }), `${baseName} (audio).m4a`);
  warn(t('mergeHint', { v: vf, a: af }));
  return finish(t('doneTwo', { v: vf, a: af }), vf, 'two');
}

// Звичайний файл (mp4/mp3…): качаємо сюди лише тоді, коли треба покласти його у вибрану папку.
async function runDirect() {
  const ext = params.get('ext') || 'mp4';
  $('barWrap').hidden = false;
  $('cancel').hidden = false;
  const r = await fetch(playlistUrl, { signal: abort.signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const total = parseInt(r.headers.get('content-length') || '0', 10);
  const reader = r.body.getReader();
  const parts = [];
  let buf = [], bufSize = 0, bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf.push(value); bufSize += value.length; bytes += value.length;
    if (bufSize > 16 * 1048576) { parts.push(new Blob(buf)); buf = []; bufSize = 0; }
    const pct = total ? (bytes / total) * 100 : 0;
    $('bar').style.width = pct.toFixed(1) + '%';
    statusEl.textContent = fmtSize(bytes) + (total ? ' / ' + fmtSize(total) : '');
    report({ pct, bytes });
  }
  parts.push(new Blob(buf));
  statusEl.textContent = t('saving');
  const name = await saveKeeping(new Blob(parts, { type: r.headers.get('content-type') || '' }), `${baseName}.${ext}`);
  await finish(t('doneOne', { f: name }), name, '');
}

(async () => {
  try {
    await initLang();
    if (!playlistUrl) throw new Error(t('errNoUrl'));
    await setup();

    if (params.get('kind') === 'direct') return await runDirect();
    if (params.get('pair')) return await runPair(params.get('pair'), params.get('audio') || '');

    const preset = params.get('variant');
    if (preset) {
      statusEl.textContent = t('loading', { q: jobLabel });
      return await run(preset, params.get('audio') || undefined);
    }

    const text = await fetchRetry(playlistUrl, 'text');
    if (!text.includes('#EXTM3U')) throw new Error(t('errNotHls'));

    if (text.includes('#EXT-X-STREAM-INF')) {
      const { variants, audio } = parseMaster(text, playlistUrl);
      statusEl.textContent = t('chooseQuality');
      variants.forEach((v, i) => {
        const b = document.createElement('button');
        b.className = i === 0 ? 'best' : '';
        const mbps = (v.bandwidth / 1e6).toFixed(1);
        b.textContent = `${heightLabel(v.resolution) || v.resolution || t('unknown')} · ${mbps} ${t('mbps')}` + (i === 0 ? ` (${t('best')})` : '');
        b.onclick = () => {
          $('variants').querySelectorAll('button').forEach((x) => (x.disabled = true));
          run(v.url, audio[v.audioGroup]).catch(fail);
        };
        $('variants').append(b);
      });
    } else {
      await run(playlistUrl);
    }
  } catch (e) { fail(e); }
})();

function fail(e) {
  if (cancelled && !jobId) return;
  const text = e.message || String(e);
  statusEl.textContent = t('errPrefix') + text;
  // у фоновому режимі вкладка з помилкою не має висіти: причину видно в меню
  Promise.resolve(report({ status: 'error', error: text }, true)).then(() => {
    if (!jobId) return;
    if (ruleId) chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
    if (myTabId != null) chrome.tabs.remove(myTabId).catch(() => {});
  });
}
