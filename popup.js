// Обрізає текст, не розриваючи емодзі навпіл
const cut = (s, n) => Array.from(s || '').slice(0, n).join('');
const list = document.getElementById('list');
const empty = document.getElementById('empty');

const POPUP_RULE = 9001;
let othersOpen = false; // чи розгорнуто «Інші відео на сторінці»
let saveSt = { mode: 'downloads', subdir: 'Video Grabber' };
const hlsInfo = new Map(); // url -> { master, ... } | null (не вдалося прочитати)
const COPY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1"/></svg>';
const FOLDER_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12V4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.5 1.7h4.9A1.5 1.5 0 0 1 14 6.2V12a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5"/></svg>';

function sanitize(name) {
  return cut((name || 'video').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim(), 120) || 'video';
}
// у назві файлу двокрапка заборонена: «4:34» → «4-34»
const fileBase = (name) => sanitize(String(name || '').replace(/(\d):(\d)/g, '$1-$2'));
function fmtDur(s) {
  if (!s) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

async function fetchText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

// Читаємо плейлист, щоб одразу показати якості, тривалість і приблизний розмір.
async function inspectHls(url) {
  const text = await fetchText(url);
  if (text.includes('#EXT-X-STREAM-INF')) {
    const { variants, audio, title } = parseMaster(text, url);
    if (!variants.length) return null;
    let duration = 0;
    try { duration = parseMedia(await fetchText(variants[0].url), variants[0].url).duration; } catch {}
    return { master: true, variants, audio, duration, title };
  }
  if (!text.includes('#EXTINF')) return null;
  return { master: false, duration: parseMedia(text, url).duration };
}

const norm = (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u; } };
const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

// Одне відео = один рядок.
function visibleItems(items) {
  // 1. Плеєр окремо запитує головний плейлист і плейлисти кожної якості/звуку —
  //    якщо головний є у списку, його складові ховаємо.
  const paths = new Set(), hosts = new Set();
  for (const it of items) {
    const info = hlsInfo.get(it.url);
    if (!info?.master) continue;
    for (const u of [...info.variants.map((v) => v.url), ...Object.values(info.audio)]) {
      paths.add(norm(u));
      hosts.add(host(u));
    }
  }
  const hasStream = items.some((it) => it.kind === 'hls' && hlsInfo.get(it.url));
  const streamHosts = new Set(items.filter((it) => it.kind === 'hls' && hlsInfo.get(it.url)).map((it) => host(it.url)));
  // DASH розширення само не качає: показуємо його лише тоді, коли на сторінці
  // немає того ж у вигляді MP4 чи HLS, які воно вміє.
  const AUDIO = /^(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
  const hasPlayable = items.some((it) => it.kind === 'hls' || (it.kind === 'direct' && !AUDIO.test(it.ext || '')));
  const shown = items.filter((it) => {
    if (it.main) return true;
    if (it.kind === 'dash') return !hasPlayable;
    // коротке прев'ю (кілька МБ), яке плеєр крутить до натискання Play, — це не саме відео
    if (it.kind === 'direct' && hasStream && it.size && it.size < 5 * 1048576) return false;
    if (it.kind === 'direct' && streamHosts.has(host(it.url))) return false; // той самий сервер уже дає повний потік
    if (it.kind !== 'hls') return true;
    const info = hlsInfo.get(it.url);
    if (!info || info.master) return true;
    return !(paths.has(norm(it.url)) || hosts.has(host(it.url)));
  });

  // 2. Те саме відео буває знайдене двічі (у коді сторінки і в мережі) з різними
  //    параметрами адреси — лишаємо найкращий варіант: той, що читається.
  const rank = (it) => {
    if (it.kind !== 'hls') return it.size ? 1 : 0;
    if (!hlsInfo.has(it.url)) return 1;
    const info = hlsInfo.get(it.url);
    return !info ? 0 : info.master ? 3 : 2;
  };
  const best = new Map();
  for (const it of shown) {
    const k = norm(it.url), b = best.get(k);
    if (!b || rank(it) > rank(b) || (rank(it) === rank(b) && it.ts > b.ts)) best.set(k, it);
  }
  const uniq = shown.filter((it) => best.get(norm(it.url)) === it);

  // 3. Одне відео в кількох кодуваннях (H.264, HEVC, AV1) — лишаємо одну картку, з H.264:
  //    його відкривають усі монтажні програми. Однакове — це той самий «відбиток» в адресі
  //    або та сама тривалість і набір якостей при різних кодеках.
  const codecOf = (it) => (hlsInfo.get(it.url)?.variants || []).map((v) => v.codecs).join(' ');
  const avcRank = (it) => (/avc1/i.test(codecOf(it)) ? 2 : codecOf(it) ? 1 : 0);
  const resSet = (it) => (hlsInfo.get(it.url)?.variants || []).map((v) => (v.resolution.split('x')[1] || '')).sort().join(',');
  const hashOf = (it) => (/([0-9a-f]{32})/i.exec(it.url) || [])[1]?.toLowerCase() || '';
  const sameVideo = (a, b) => {
    const ia = hlsInfo.get(a.url), ib = hlsInfo.get(b.url);
    if (!ia?.master || !ib?.master) return false;
    if (hashOf(a) && hashOf(a) === hashOf(b)) return true;
    return host(a.url) === host(b.url) && Math.abs((ia.duration || 0) - (ib.duration || 0)) < 0.2 && ia.duration > 0
      && resSet(a) === resSet(b) && codecOf(a) && codecOf(b) && codecOf(a) !== codecOf(b);
  };
  const out = [];
  for (const it of uniq) {
    const twin = out.findIndex((o) => sameVideo(o, it));
    if (twin < 0) { out.push(it); continue; }
    if (out[twin].main) continue; // головне не підміняємо
    if (it.main || avcRank(it) > avcRank(out[twin])) out[twin] = it;
  }
  return out;
}

function subText(item) {
  const parts = [];
  if (item.kind === 'hls') {
    const info = hlsInfo.get(item.url);
    parts.push('HLS');
    if (!hlsInfo.has(item.url)) parts.push(t('reading'));
    else if (info?.duration) parts.push(fmtDur(info.duration));
  } else {
    parts.push(item.kind === 'dash' ? 'DASH' : item.ext.toUpperCase());
    if (item.size) parts.push(fmtSize(item.size));
  }
  parts.push(host(item.url));
  return parts.join(' · ');
}

// Завантаження іде у фоновій вкладці; прогрес вона пише в storage (ключ job:<id>).
function startJob(item, name, label, extra, ask) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const q = new URLSearchParams({
    url: item.url, title: fileBase(name),
    referer: item.origin || item.pageUrl || '', job: id, label, ...extra
  });
  if (ask) q.set('ask', '1');
  chrome.runtime.sendMessage({
    type: 'startJob', query: q.toString(),
    job: { id, src: item.url, label, title: name, pct: 0, status: 'run', ask: !!ask || saveSt.mode === 'ask' }
  });
}

function openDownloader(item, name) {
  const q = new URLSearchParams({ url: item.url, title: fileBase(name), referer: item.origin || item.pageUrl || '' });
  chrome.tabs.create({ url: chrome.runtime.getURL('downloader.html?' + q) });
}

function dismissJob(job, closeTab) {
  if (job.dl && job.status === 'run') chrome.downloads.cancel(job.downloadId).catch(() => {});
  chrome.storage.session.remove(['job:' + job.id, 'save:' + job.id]);
  if (closeTab && job.tabId) chrome.tabs.remove(job.tabId).catch(() => {});
}

function folderBtn(job) {
  const f = el('button', 'icon');
  f.innerHTML = FOLDER_ICON;
  f.title = t('showInFinder');
  f.onclick = () => chrome.downloads.show(job.downloadId);
  return f;
}

function jobRow(job) {
  const row = el('div', 'job ' + job.status);
  if (job.title) row.append(el('div', 'jobtitle', job.title));
  const line = el('div', 'jobline');
  if (job.status === 'run') {
    const bar = el('div', 'bar');
    const fill = el('div');
    fill.style.width = (job.pct || 0) + '%';
    bar.append(fill);
    line.append(el('span', null, `${job.label} · ${Math.round(job.pct || 0)}%` + (job.bytes ? ` · ${fmtSize(job.bytes)}` : '')));
    const x = el('button', 'link', t('cancel'));
    x.onclick = () => dismissJob(job, true);
    if (job.downloadId != null) line.append(folderBtn(job));
    line.append(x);
    row.append(bar, line);
    if (job.ask && !job.dl) row.append(el('div', 'jobnote', t('askAtEnd')));
    return row;
  }
  if (job.status === 'unsaved') {
    line.append(el('span', null, t('unsaved')));
    const s = el('button', 'chip', t('saveBtn'));
    s.onclick = () => { s.disabled = true; chrome.storage.session.set({ ['save:' + job.id]: Date.now() }); };
    line.append(s);
  } else if (job.status === 'done') {
    const note = { ts: t('noteTs'), two: t('noteTwo'), fallback: t('noteFallback') }[job.note] || '';
    line.append(el('span', null, '✓ ' + t('saved', { q: job.label }) + (note ? ` — ${note}` : '')));
    line.firstChild.title = job.file || '';
    if (job.downloadId != null) line.append(folderBtn(job));
  } else {
    line.append(el('span', null, t('jobError', { q: job.label, e: job.error || '?' })));
  }
  const x = el('button', 'link', '×');
  x.onclick = () => dismissJob(job, job.status !== 'done');
  line.append(x);
  row.append(line);
  return row;
}

// Яке зі знайдених відео зараз відкрите у плеєрі: за адресою файлу, за «відбитком»
// з обкладинки або за тривалістю. Якщо однозначно сказати не можна — нічого не вгадуємо.
function playingItems(items, play, tab, pagePath) {
  if (!play || items.length < 2 || pagePath(play.pageUrl) !== pagePath(tab.url)) return [];
  let hit = [];
  if (play.src) hit = items.filter((it) => norm(it.url) === norm(play.src));
  if (!hit.length && play.hash) hit = items.filter((it) => it.url.toLowerCase().includes(play.hash));
  if (!hit.length && play.dur > 1) {
    const near = items.filter((it) => {
      const d = it.kind === 'hls' ? hlsInfo.get(it.url)?.duration : 0;
      return d && Math.abs(d - play.dur) < 1;
    });
    if (near.length === 1) hit = near;
  }
  return hit.length && hit.length < items.length ? hit : [];
}

function render(allItems, jobs, tab, play) {
  const items = visibleItems(allItems);
  list.textContent = '';
  empty.hidden = items.length > 0 || jobs.length > 0;
  // Усі завантаження (з будь-якої вкладки) — зверху окремим блоком
  if (jobs.length) {
    const box = el('div', 'item jobs');
    box.append(el('div', 'boxtitle', t('downloads')));
    const order = { unsaved: 0, run: 1, error: 2, done: 3 };
    [...jobs].sort((a, b) => order[a.status] - order[b.status]).forEach((j) => box.append(jobRow(j)));
    list.append(box);
  }
  // Назва кожного відео — своя; однакові розрізняємо тривалістю.
  const baseName = (it) => hlsInfo.get(it.url)?.title || it.name || it.title || tab.title || host(it.url);
  const counts = new Map();
  items.forEach((it) => counts.set(baseName(it), (counts.get(baseName(it)) || 0) + 1));
  const nameOf = (it) => {
    const dur = hlsInfo.get(it.url)?.duration;
    return baseName(it) + (counts.get(baseName(it)) > 1 && dur ? ` · ${fmtDur(dur)}` : '');
  };
  const busy = (it, label) => jobs.some((j) => j.status === 'run' && j.src === it.url && j.label === label);

  const makeCard = (item) => {
    const name = nameOf(item);
    const card = el('div', 'item');

    const head = el('div', 'head');
    const titles = el('div', 'titles');
    titles.append(el('div', 'title', name), el('div', 'sub', subText(item)));
    titles.title = item.url;
    const copyBtn = el('button', 'icon');
    copyBtn.innerHTML = COPY_ICON;
    copyBtn.title = t('copyUrl');
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(item.url);
      copyBtn.innerHTML = CHECK_ICON;
      setTimeout(() => (copyBtn.innerHTML = COPY_ICON), 1200);
    };
    head.append(titles, copyBtn);
    card.append(head);

    const info = hlsInfo.get(item.url);
    if (item.kind === 'hls' && info?.master) {
      // Кнопка на кожну якість — завантаження стартує одразу
      const grid = el('div', 'grid');
      info.variants.forEach((v, i) => {
        const q = heightLabel(v.resolution) || `${(v.bandwidth / 1e6).toFixed(1)} ${t('mbps')}`;
        const b = el('button', 'q' + (i === 0 ? ' best' : ''));
        b.append(el('b', null, q));
        if (busy(item, q)) { b.disabled = true; b.append(el('small', null, t('busy'))); }
        else if (info.duration) b.append(el('small', null, '≈ ' + fmtSize((v.avg * info.duration) / 8)));
        b.title = `${t('download')} ${q}`;
        b.onclick = (e) => {
          b.disabled = true;
          const audio = info.audio[v.audioGroup];
          startJob(item, name, q, { variant: v.url, ...(audio ? { audio } : {}) }, e.altKey);
        };
        grid.append(b);
      });
      card.append(grid);
    } else if (item.kind === 'dash') {
      card.append(el('div', 'note', t('dashNote')));
      const b = el('button', 'wide', t('copyYtdlp'));
      b.onclick = async () => {
        await navigator.clipboard.writeText(`yt-dlp "${item.pageUrl || item.url}"`);
        b.textContent = t('copied');
      };
      card.append(b);
    } else {
      const b = el('button', 'wide best', t('download'));
      if (item.kind === 'hls' && info) {
        if (busy(item, t('video'))) { b.disabled = true; b.textContent = t('busy'); }
        b.onclick = (e) => { b.disabled = true; startJob(item, name, t('video'), { variant: item.url }, e.altKey); };
      } else if (item.kind === 'hls') {
        // плейлист не прочитався з меню — на сторінці завантаження буде видно причину
        b.disabled = !hlsInfo.has(item.url);
        b.onclick = () => openDownloader(item, name);
      } else if (item.kind === 'pair') {
        // окремі доріжки картинки й звуку (Facebook) — качаємо обидві й склеюємо в один MP4
        const label = item.label || 'MP4';
        if (busy(item, label)) { b.disabled = true; b.textContent = t('busy'); }
        b.onclick = (e) => { b.disabled = true; startJob(item, name, label, { pair: item.url, ...(item.audio ? { audio: item.audio } : {}) }, e.altKey); };
      } else {
        const label = item.ext.toUpperCase();
        if (busy(item, label)) { b.disabled = true; b.textContent = t('busy'); }
        b.onclick = (e) => {
          b.disabled = true;
          const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          const fallback = new URLSearchParams({
            url: item.url, title: fileBase(name), referer: item.origin || item.pageUrl || '',
            job: id, label, kind: 'direct', ext: item.ext
          }).toString();
          chrome.runtime.sendMessage({
            type: 'directJob', url: item.url, saveAs: saveSt.mode === 'ask' || e.altKey,
            filename: withSubdir(`${fileBase(name)}.${item.ext}`, saveSt),
            job: { id, src: item.url, label, title: name, pct: 0, status: 'run', dl: true, fallback }
          });
        };
      }
      card.append(b);
    }

    return card;
  };

  // Головне відео сторінки (напр. відкритий пін) — зверху; решта згорнута.
  // та сама сторінка, навіть якщо сайт дописав щось після «?» чи «#»
  const pagePath = (u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, ''); } catch { return u; } };
  let mains = items.filter((it) => it.main && pagePath(it.pageUrl) === pagePath(tab.url));
  if (!mains.length) mains = playingItems(items, play, tab, pagePath);
  if (!mains.length) {
    [...items].reverse().forEach((it) => list.append(makeCard(it)));
    return;
  }
  const aliases = mains.flatMap((m) => m.aliases || []);
  const rest = items.filter((it) => !mains.includes(it) && !aliases.some((x) => it.url.includes(x)));
  mains.forEach((it) => list.append(makeCard(it)));
  if (rest.length) {
    const det = el('details', 'others');
    det.open = othersOpen;
    det.ontoggle = () => { othersOpen = det.open; };
    det.append(el('summary', null, t('others', { n: rest.length })));
    [...rest].reverse().forEach((it) => det.append(makeCard(it)));
    list.append(det);
  }
}

(async () => {
  await initLang();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const key = tab ? 'tab:' + tab.id : '';
  let last = { items: [], jobs: [] };
  const rerender = () => render(last.items, last.jobs, tab || {}, last.play);

  const langBox = document.getElementById('lang');
  const markLang = () => langBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.lang === LANG));
  langBox.onclick = async (e) => {
    const lang = e.target.dataset?.lang;
    if (!lang) return;
    await setLang(lang);
    markLang();
    rerender();
  };
  markLang();

  // налаштування збереження
  const settings = document.getElementById('settings');
  const gear = document.getElementById('gear');
  const subInput = document.getElementById('subdir');
  const modes = [...document.querySelectorAll('input[name="mode"]')];
  gear.onclick = () => { settings.hidden = !settings.hidden; gear.classList.toggle('on', !settings.hidden); };
  saveSt = await saveSettings();
  subInput.value = saveSt.subdir;
  modes.forEach((r) => {
    r.checked = r.value === saveSt.mode;
    r.onchange = () => { saveSt.mode = r.value; chrome.storage.local.set({ saveMode: r.value }); };
  });
  subInput.oninput = () => { saveSt.subdir = subInput.value; chrome.storage.local.set({ subdir: subInput.value }); };
  subInput.onfocus = () => { const r = modes.find((m) => m.value === 'sub'); if (!r.checked) { r.checked = true; r.onchange(); } };
  subInput.onblur = () => { subInput.value = saveSt.subdir = cleanSubdir(subInput.value); chrome.storage.local.set({ subdir: saveSt.subdir }); };

  if (!tab) return rerender();
  // назви відео визначає фон (з плеєра або найближчого заголовка); просимо оновити для цієї сторінки
  chrome.runtime.sendMessage({ type: 'names', tabId: tab.id });
  const headers = setHeaderRule(POPUP_RULE, tab.url, chrome.tabs.TAB_ID_NONE).catch(() => {});

  const load = async () => {
    const all = await chrome.storage.session.get(null);
    last = {
      items: all[key] || [],
      play: tab ? all['play:' + tab.id] : null,
      jobs: Object.entries(all).filter(([k]) => k.startsWith('job:')).map(([, v]) => v)
    };
  };
  const refresh = async () => {
    await load();
    rerender();
    const pending = last.items.filter((i) => i.kind === 'hls' && !hlsInfo.has(i.url));
    if (!pending.length) return;
    await headers;
    await Promise.all(pending.map(async (i) => {
      hlsInfo.set(i.url, await inspectHls(i.url).catch(() => null));
    }));
    await load();
    rerender();
  };
  await refresh();
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'session') return;
    if (ch[key] || (tab && ch['play:' + tab.id]) || Object.keys(ch).some((k) => k.startsWith('job:'))) refresh();
  });
})();
