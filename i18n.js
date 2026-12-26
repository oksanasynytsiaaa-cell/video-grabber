// Переклади інтерфейсу (українська / англійська). Мову обирає користувач у меню.
const I18N = {
  uk: {
    units: ['Б', 'КБ', 'МБ', 'ГБ'],
    empty: 'На цій сторінці відео поки не знайдено. Деякі сайти видають адресу відео лише після натискання Play — запустіть його на секунду, і воно з’явиться тут.',
    downloads: 'Завантаження',
    saveTo: 'Куди зберігати',
    optDownloads: 'У «Завантаження»',
    optSub: 'У підпапку:',
    optAsk: 'Питати щоразу (будь-яка папка)',
    unsaved: 'Скачано, але не збережено',
    others: 'Інші відео на сторінці ({n})',
    saveBtn: 'Зберегти',
    busy: 'качається…',
    converting: 'Перетворення в MP4…',
    askAtEnd: 'Вікно вибору папки з’явиться, коли відео докачається.',
    defaultDownloads: '«Завантаження» (стандартно)',
    choose: 'Вибрати…',
    reset: 'Скинути',
    askWhere: 'Питати місце щоразу',
    settingsHint: 'Разово вибрати інше місце: клік по кнопці завантаження з затиснутою клавішею Alt (Windows) або ⌥ Option (Mac).',
    pickTitle: 'Папка для відео',
    pickHint: 'Виберіть папку, куди Video Grabber зберігатиме файли. Самі «Завантаження», «Документи» чи «Робочий стіл» браузер вибрати не дає — створіть у них підпапку або виберіть будь-яку іншу.',
    pickBtn: 'Вибрати папку',
    pickDone: '✓ Папку вибрано: {n}',
    noteFallback: 'немає доступу до папки, збережено в «Завантаження»',
    reading: 'читаємо…',
    stream: 'потік',
    download: 'Завантажити',
    copyUrl: 'Скопіювати адресу',
    copied: 'Скопійовано',
    cancel: 'Скасувати',
    video: 'відео',
    saved: '{q} збережено',
    inFolder: 'у «{n}»',
    showInFinder: 'Показати у папці',
    noteTs: 'формат .ts',
    noteTwo: 'два файли: відео і звук',
    jobError: 'Помилка ({q}): {e}',
    dashNote: 'DASH поки не підтримується — скопіюйте команду',
    copyYtdlp: 'Копіювати yt-dlp',
    pageTitle: 'Завантаження відео',
    readingPlaylist: 'Читаємо плейлист…',
    loading: 'Завантажуємо {q}…',
    chooseQuality: 'Оберіть якість:',
    best: 'найкраща',
    unknown: 'невідомо',
    mbps: 'Мбіт/с',
    cancelled: 'Скасовано',
    segments: 'Сегменти',
    videoPart: 'Відео',
    audioPart: 'Звук',
    minutes: 'відео ~{n} хв',
    saving: 'Зберігаємо файл…',
    doneOne: 'Готово: {f}',
    doneTwo: 'Готово. Звук у цьому потоці йде окремою доріжкою, тому збережено два файли: «{v}» і «{a}».',
    mergeHint: 'Об’єднати в один файл: ffmpeg -i "{v}" -i "{a}" -c copy "result.mp4"',
    tsHint: ' (відкривається у VLC/IINA; для .mp4: ffmpeg -i file.ts -c copy file.mp4)',
    liveWarn: 'Це пряма трансляція — буде завантажено лише наявні сегменти.',
    errPrefix: 'Помилка: ',
    errNoUrl: 'Не передано адресу плейлиста',
    errNotHls: 'Це не HLS-плейлист',
    errNoSegs: 'У плейлисті немає сегментів',
    errDrm: 'Шифрування {m} (DRM) не підтримується',
    errInterrupted: 'Браузер перервав збереження файлу'
  },
  en: {
    units: ['B', 'KB', 'MB', 'GB'],
    empty: 'No video found on this page yet. Some sites reveal the video address only after you press Play — start it for a second and it will show up here.',
    downloads: 'Downloads',
    saveTo: 'Save to',
    optDownloads: 'Downloads',
    optSub: 'Subfolder:',
    optAsk: 'Ask every time (any folder)',
    unsaved: 'Downloaded but not saved',
    others: 'Other videos on this page ({n})',
    saveBtn: 'Save',
    busy: 'downloading…',
    converting: 'Converting to MP4…',
    askAtEnd: 'The folder dialog will appear once the video has finished downloading.',
    defaultDownloads: 'Downloads (default)',
    choose: 'Choose…',
    reset: 'Reset',
    askWhere: 'Ask where to save every time',
    settingsHint: 'To pick another place just once, hold Alt (Windows) or ⌥ Option (Mac) while clicking a download button.',
    pickTitle: 'Folder for videos',
    pickHint: 'Choose the folder where Video Grabber will save files. The browser does not allow Downloads, Documents or Desktop themselves — create a subfolder there or pick any other folder.',
    pickBtn: 'Choose folder',
    pickDone: '✓ Folder selected: {n}',
    noteFallback: 'no access to the folder, saved to Downloads',
    reading: 'reading…',
    stream: 'stream',
    download: 'Download',
    copyUrl: 'Copy address',
    copied: 'Copied',
    cancel: 'Cancel',
    video: 'video',
    saved: '{q} saved',
    inFolder: 'to “{n}”',
    showInFinder: 'Show in folder',
    noteTs: '.ts format',
    noteTwo: 'two files: video and audio',
    jobError: 'Error ({q}): {e}',
    dashNote: 'DASH is not supported yet — copy the command',
    copyYtdlp: 'Copy yt-dlp',
    pageTitle: 'Downloading video',
    readingPlaylist: 'Reading playlist…',
    loading: 'Downloading {q}…',
    chooseQuality: 'Choose quality:',
    best: 'best',
    unknown: 'unknown',
    mbps: 'Mbps',
    cancelled: 'Cancelled',
    segments: 'Segments',
    videoPart: 'Video',
    audioPart: 'Audio',
    minutes: 'video ~{n} min',
    saving: 'Saving file…',
    doneOne: 'Done: {f}',
    doneTwo: 'Done. This stream carries audio as a separate track, so two files were saved: “{v}” and “{a}”.',
    mergeHint: 'Merge into one file: ffmpeg -i "{v}" -i "{a}" -c copy "result.mp4"',
    tsHint: ' (plays in VLC/IINA; for .mp4: ffmpeg -i file.ts -c copy file.mp4)',
    liveWarn: 'This is a live stream — only the segments available now will be downloaded.',
    errPrefix: 'Error: ',
    errNoUrl: 'No playlist address given',
    errNotHls: 'This is not an HLS playlist',
    errNoSegs: 'The playlist has no segments',
    errDrm: '{m} encryption (DRM) is not supported',
    errInterrupted: 'The browser interrupted saving the file'
  }
};

let LANG = 'en';

async function initLang() {
  const { lang } = await chrome.storage.local.get('lang');
  LANG = I18N[lang] ? lang : ((navigator.language || '').toLowerCase().startsWith('uk') ? 'uk' : 'en');
  applyI18n();
}
async function setLang(lang) {
  LANG = lang;
  await chrome.storage.local.set({ lang });
  applyI18n();
}
function t(key, vars) {
  let s = I18N[LANG][key] ?? I18N.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', v);
  return s;
}
function applyI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-i18n]').forEach((e) => { e.textContent = t(e.dataset.i18n); });
}
function fmtSize(b) {
  if (!b) return '';
  const u = I18N[LANG].units;
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i === 3 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i];
}
