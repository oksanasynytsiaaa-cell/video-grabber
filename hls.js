// Спільний розбір HLS-плейлистів (popup + завантажувач).

function parseAttrs(s) {
  const out = {};
  for (const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}
// Деякі сервіси (напр. Loom) підписують адресу плейлиста параметрами після «?»,
// а всередині дають адреси без них — плеєр дописує їх сам. Робимо так само.
const abs = (u, base) => {
  const r = new URL(u, base);
  if (!r.search) {
    try { const b = new URL(base); if (b.search && b.origin === r.origin) r.search = b.search; } catch {}
  }
  return r.href;
};

// Master-плейлист: варіанти якості + окремі аудіодоріжки (EXT-X-MEDIA).
function parseMaster(text, base) {
  const lines = text.split(/\r?\n/);
  const variants = [];
  const audio = {}; // groupId -> url
  let title = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('#EXT-X-SESSION-DATA:')) {
      const a = parseAttrs(l.slice(20));
      if (/title/i.test(a['DATA-ID'] || '') && a.VALUE && !title) title = a.VALUE.trim();
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrs(l.slice(13));
      if (a.TYPE === 'AUDIO' && a.URI && (!audio[a['GROUP-ID']] || a.DEFAULT === 'YES')) {
        audio[a['GROUP-ID']] = abs(a.URI, base);
      }
    } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttrs(l.slice(18));
      const uri = lines.slice(i + 1).find((x) => x.trim() && !x.trim().startsWith('#'));
      if (!uri) continue;
      const bandwidth = parseInt(a.BANDWIDTH || '0', 10);
      variants.push({
        url: abs(uri.trim(), base),
        bandwidth,
        avg: parseInt(a['AVERAGE-BANDWIDTH'] || '0', 10) || bandwidth,
        resolution: a.RESOLUTION || '',
        codecs: a.CODECS || '',
        audioGroup: a.AUDIO || ''
      });
    }
  }
  variants.sort((x, y) => y.bandwidth - x.bandwidth);
  return { variants, audio, title };
}

// Media-плейлист: список сегментів. Сегмент може бути шматком спільного файлу
// (EXT-X-BYTERANGE) — тоді в нього є range: [початок, довжина].
function parseRange(v, prevEnd) {
  const m = /^(\d+)(?:@(\d+))?$/.exec(String(v || '').trim());
  if (!m) return null;
  return [m[2] != null ? +m[2] : prevEnd, +m[1]];
}
function parseMedia(text, base) {
  const lines = text.split(/\r?\n/);
  let seq = 0, key = null, map = null, dur = 0, live = true, range = null;
  const ends = {}; // адреса -> де закінчився попередній шматок
  const segs = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.split(':')[1], 10) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(l.slice(11));
      key = a.METHOD === 'NONE' ? null : { method: a.METHOD, uri: a.URI && abs(a.URI, base), iv: a.IV };
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(l.slice(11));
      map = { url: abs(a.URI, base), range: a.BYTERANGE ? parseRange(a.BYTERANGE, 0) : null };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      range = l.slice(17);
    } else if (l.startsWith('#EXTINF:')) {
      dur += parseFloat(l.slice(8)) || 0;
    } else if (l === '#EXT-X-ENDLIST') live = false;
    else if (l && !l.startsWith('#')) {
      const url = abs(l, base);
      const r = range != null ? parseRange(range, ends[url] || 0) : null;
      if (r) ends[url] = r[0] + r[1];
      segs.push({ url, seq: seq + segs.length, key, range: r });
      range = null;
    }
  }
  return { segs, map, duration: dur, live };
}

function heightLabel(resolution) {
  const m = /x(\d+)/i.exec(resolution || '');
  return m ? m[1] + 'p' : '';
}

// Деякі CDN віддають відео лише із «рідними» Referer/Origin сторінки.
// Правило діє тільки на запити самого розширення з указаної вкладки (-1 = popup).
async function setHeaderRule(ruleId, pageUrl, tabId) {
  let origin;
  try { origin = new URL(pageUrl).origin; } catch { return; }
  if (!/^https?:/.test(origin)) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId, priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Referer', operation: 'set', value: origin + '/' },
          { header: 'Origin', operation: 'set', value: origin }
        ]
      },
      condition: { initiatorDomains: [chrome.runtime.id], tabIds: [tabId], resourceTypes: ['xmlhttprequest'] }
    }]
  });
}

// Куди зберігати: 'downloads' — у «Завантаження», 'sub' — у підпапку в них, 'ask' — питати щоразу.
// Усе йде через завантаження браузера, тому файл завжди можна показати у Finder.
async function saveSettings() {
  const s = await chrome.storage.local.get(['saveMode', 'subdir', 'askWhere']);
  return { mode: s.saveMode || (s.askWhere ? 'ask' : 'downloads'), subdir: s.subdir ?? 'Video Grabber' };
}
function cleanSubdir(v) {
  return String(v || '').split(/[\\/]+/)
    .map((p) => p.replace(/[:*?"<>|\u0000-\u001f]+/g, '_').trim().replace(/^\.+$/, ''))
    .filter(Boolean).join('/');
}
function withSubdir(filename, st) {
  const dir = st.mode === 'sub' ? cleanSubdir(st.subdir) : '';
  return dir ? dir + '/' + filename : filename;
}
