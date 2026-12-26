// Збирає доріжки (відео й звук) з фрагментованих MP4 в один звичайний MP4.
// Без перекодування: лише переписує «зміст» файлу, тому швидко і без втрати якості.
// Вхід: [{ init: Uint8Array (ftyp+moov), parts: Blob[] (moof+mdat…) }, …]
const MP4 = (() => {
  const u32 = (b, o) => b[o] * 16777216 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const i32 = (b, o) => u32(b, o) | 0;
  const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

  function* boxes(b, start = 0, end = b.length) {
    let o = start;
    while (o + 8 <= end) {
      let size = u32(b, o), hdr = 8;
      const type = fourcc(b, o + 4);
      if (size === 1) { size = u64(b, o + 8); hdr = 16; } else if (size === 0) size = end - o;
      if (size < hdr || o + size > end) throw new Error('bad mp4 box ' + type);
      yield { type, start: o, end: o + size, body: o + hdr };
      o += size;
    }
  }
  const child = (b, box, type) => { for (const c of boxes(b, box.body, box.end)) if (c.type === type) return c; return null; };
  const root = (b) => ({ body: 0, end: b.length });

  // ---- запис ----
  class W {
    constructor() { this.a = []; }
    u8(v) { this.a.push(v & 255); return this; }
    u16(v) { this.a.push((v >>> 8) & 255, v & 255); return this; }
    u32(v) { v = Math.max(0, Math.min(4294967295, Math.round(v))); this.a.push(Math.floor(v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return this; }
    i32(v) { return this.u32((v | 0) >>> 0); }
    u64(v) { this.u32(Math.floor(v / 4294967296)); return this.u32(v % 4294967296); }
    str(s) { for (const ch of s) this.a.push(ch.charCodeAt(0)); return this; }
    get bytes() { return Uint8Array.from(this.a); }
  }
  function cat(list) {
    const out = new Uint8Array(list.reduce((s, x) => s + x.length, 0));
    let o = 0; for (const x of list) { out.set(x, o); o += x.length; }
    return out;
  }
  function mk(type, ...kids) {
    const body = cat(kids);
    return cat([new W().u32(body.length + 8).str(type).bytes, body]);
  }
  const fullbox = (type, version, flags, body) => mk(type, new W().u8(version).u8(flags >>> 16).u16(flags & 65535).bytes, body);
  const setU32 = (c, o, v) => { v = Math.max(0, Math.min(4294967295, Math.round(v))); c[o] = Math.floor(v / 16777216) & 255; c[o + 1] = (v >>> 16) & 255; c[o + 2] = (v >>> 8) & 255; c[o + 3] = v & 255; };
  const setU64 = (c, o, v) => { setU32(c, o, Math.floor(v / 4294967296)); setU32(c, o + 4, v % 4294967296); };

  // ---- читання init (ftyp+moov) ----
  function parseInit(b) {
    const moov = child(b, root(b), 'moov');
    if (!moov) throw new Error('no moov');
    const mvhd = child(b, moov, 'mvhd');
    const mvTs = u32(b, mvhd.body + (b[mvhd.body] ? 20 : 12));
    const trex = {};
    const mvex = child(b, moov, 'mvex');
    if (mvex) for (const c of boxes(b, mvex.body, mvex.end)) {
      if (c.type !== 'trex') continue;
      const o = c.body + 4;
      trex[u32(b, o)] = { dur: u32(b, o + 8), size: u32(b, o + 12), flags: u32(b, o + 16) };
    }
    const tracks = [];
    for (const t of boxes(b, moov.body, moov.end)) {
      if (t.type !== 'trak') continue;
      const tkhd = child(b, t, 'tkhd');
      const id = u32(b, tkhd.body + (b[tkhd.body] ? 20 : 12));
      const mdia = child(b, t, 'mdia');
      const mdhd = child(b, mdia, 'mdhd');
      const ts = u32(b, mdhd.body + (b[mdhd.body] ? 20 : 12));
      let mediaTime = 0;
      const edts = child(b, t, 'edts');
      const elst = edts && child(b, edts, 'elst');
      if (elst) {
        const v = b[elst.body];
        let o = elst.body + 8;
        for (let i = 0, n = u32(b, elst.body + 4); i < n; i++, o += v ? 20 : 12) {
          const mt = v ? i32(b, o + 8) * 4294967296 + u32(b, o + 12) : i32(b, o + 4);
          if (mt >= 0) { mediaTime = mt; break; }
        }
      }
      tracks.push({
        id, ts, mediaTime, trak: b.slice(t.start, t.end),
        trex: trex[id] || { dur: 0, size: 0, flags: 0 },
        samples: [], chunks: [], decode: 0, start: null
      });
    }
    return { mvhd: b.slice(mvhd.start, mvhd.end), mvTs, tracks };
  }

  // ---- читання фрагментів (moof+mdat) однієї частини ----
  function readPart(b, partIdx, byId) {
    for (const moof of boxes(b)) {
      if (moof.type !== 'moof') continue;
      for (const traf of boxes(b, moof.body, moof.end)) {
        if (traf.type !== 'traf') continue;
        const tfhd = child(b, traf, 'tfhd');
        const fl = u32(b, tfhd.body) & 0xffffff;
        let o = tfhd.body + 4;
        const tr = byId[u32(b, o)]; o += 4;
        if (!tr) continue;
        let base = moof.start;
        if (fl & 1) { base = u64(b, o); o += 8; }
        if (fl & 2) o += 4;
        let dDur = tr.trex.dur, dSize = tr.trex.size, dFlags = tr.trex.flags;
        if (fl & 8) { dDur = u32(b, o); o += 4; }
        if (fl & 0x10) { dSize = u32(b, o); o += 4; }
        if (fl & 0x20) { dFlags = u32(b, o); o += 4; }
        const tfdt = child(b, traf, 'tfdt');
        if (tfdt) tr.decode = b[tfdt.body] ? u64(b, tfdt.body + 4) : u32(b, tfdt.body + 4);
        if (tr.start == null) tr.start = tr.decode;
        let pos = base;
        for (const trun of boxes(b, traf.body, traf.end)) {
          if (trun.type !== 'trun') continue;
          const v = b[trun.body], tf = u32(b, trun.body) & 0xffffff;
          let p = trun.body + 4;
          const n = u32(b, p); p += 4;
          if (tf & 1) { pos = base + i32(b, p); p += 4; }
          let first = null;
          if (tf & 4) { first = u32(b, p); p += 4; }
          const chunk = { tr, part: partIdx, time: tr.decode / tr.ts, first: tr.samples.length, n: 0, ranges: [] };
          for (let i = 0; i < n; i++) {
            let dur = dDur, size = dSize, flags = i === 0 && first != null ? first : dFlags, cto = 0;
            if (tf & 0x100) { dur = u32(b, p); p += 4; }
            if (tf & 0x200) { size = u32(b, p); p += 4; }
            if (tf & 0x400) { flags = u32(b, p); p += 4; }
            if (tf & 0x800) { cto = v ? i32(b, p) : u32(b, p); p += 4; }
            if (pos + size > b.length) throw new Error('sample outside data');
            tr.samples.push({ size, dur, sync: !(flags & 0x10000), cto });
            const last = chunk.ranges[chunk.ranges.length - 1];
            if (last && last[1] === pos) last[1] = pos + size; else chunk.ranges.push([pos, pos + size]);
            pos += size;
            tr.decode += dur;
            chunk.n++;
          }
          if (chunk.n) tr.chunks.push(chunk);
        }
      }
    }
  }

  // ---- таблиці stbl ----
  function stbl(tr, stsd, base) {
    const s = tr.samples;
    const runs = (get) => { const r = []; for (const x of s) { const v = get(x); const l = r[r.length - 1]; if (l && l[1] === v) l[0]++; else r.push([1, v]); } return r; };
    const stts = runs((x) => x.dur);
    let w = new W().u32(stts.length); stts.forEach(([n, d]) => w.u32(n).u32(d));
    const kids = [stsd, fullbox('stts', 0, 0, w.bytes)];
    if (s.some((x) => x.cto)) {
      const neg = s.some((x) => x.cto < 0);
      const ctts = runs((x) => x.cto);
      w = new W().u32(ctts.length); ctts.forEach(([n, c]) => (neg ? w.u32(n).i32(c) : w.u32(n).u32(c)));
      kids.push(fullbox('ctts', neg ? 1 : 0, 0, w.bytes));
    }
    if (s.some((x) => !x.sync)) {
      const sync = []; s.forEach((x, i) => x.sync && sync.push(i + 1));
      w = new W().u32(sync.length); sync.forEach((i) => w.u32(i));
      kids.push(fullbox('stss', 0, 0, w.bytes));
    }
    const stsc = [];
    tr.chunks.forEach((c, i) => { const l = stsc[stsc.length - 1]; if (!l || l[1] !== c.n) stsc.push([i + 1, c.n]); });
    w = new W().u32(stsc.length); stsc.forEach(([f, n]) => w.u32(f).u32(n).u32(1));
    kids.push(fullbox('stsc', 0, 0, w.bytes));
    w = new W().u32(0).u32(s.length); s.forEach((x) => w.u32(x.size));
    kids.push(fullbox('stsz', 0, 0, w.bytes));
    w = new W().u32(tr.chunks.length); tr.chunks.forEach((c) => w.u64(base + c.offset));
    kids.push(fullbox('co64', 0, 0, w.bytes));
    return mk('stbl', ...kids);
  }

  function trak(tr, newId, mvTs, offsetMovie, base) {
    const b = tr.trak;
    const mediaDur = tr.samples.reduce((x, y) => x + y.dur, 0);
    const durMovie = Math.round(((mediaDur - tr.mediaTime) / tr.ts) * mvTs);
    let w = new W().u32(offsetMovie > 0 ? 2 : 1);
    if (offsetMovie > 0) w.u32(offsetMovie).i32(-1).u32(0x10000);
    w.u32(durMovie).i32(tr.mediaTime).u32(0x10000);
    const edts = mk('edts', fullbox('elst', 0, 0, w.bytes));
    const rewrite = (box) => {
      const raw = () => b.slice(box.start, box.end);
      switch (box.type) {
        case 'trak': case 'mdia': case 'minf': {
          const kids = [];
          for (const c of boxes(b, box.body, box.end)) { const x = rewrite(c); if (x) kids.push(x); }
          return mk(box.type, ...kids);
        }
        case 'tkhd': {
          const c = raw(), v = c[8], o = 8;
          c[o + 3] |= 3; // увімкнена доріжка
          setU32(c, o + (v ? 20 : 12), newId);
          if (v) setU64(c, o + 28, offsetMovie + durMovie); else setU32(c, o + 20, offsetMovie + durMovie);
          return cat([c, edts]);
        }
        case 'edts': return null;
        case 'mdhd': {
          const c = raw(), v = c[8];
          if (v) setU64(c, 8 + 24, mediaDur); else setU32(c, 8 + 16, mediaDur);
          return c;
        }
        case 'stbl': {
          const stsd = child(b, box, 'stsd');
          return stbl(tr, b.slice(stsd.start, stsd.end), base);
        }
        default: return raw();
      }
    };
    return { box: rewrite({ type: 'trak', start: 0, end: b.length, body: 8 }), end: offsetMovie + durMovie };
  }

  async function flatten(inputs, onProgress) {
    let mvhd = null, mvTs = 1000;
    const tracks = [];
    const totalParts = inputs.reduce((s, x) => s + x.parts.length, 0);
    let doneParts = 0;
    for (const input of inputs) {
      const info = parseInit(input.init);
      if (!mvhd) { mvhd = info.mvhd; mvTs = info.mvTs || 1000; }
      const byId = {};
      for (const tr of info.tracks) { tr.parts = input.parts; byId[tr.id] = tr; }
      for (let i = 0; i < input.parts.length; i++) {
        readPart(new Uint8Array(await input.parts[i].arrayBuffer()), i, byId);
        if (onProgress && ++doneParts % 20 === 0) onProgress(doneParts / totalParts);
      }
      tracks.push(...info.tracks.filter((t) => t.samples.length));
    }
    if (!tracks.length) throw new Error('no samples');

    // шматки відео й звуку чергуємо за часом — так файл легше відтворювати
    const order = tracks.flatMap((tr) => tr.chunks).sort((a, b) => a.time - b.time);
    let off = 0;
    for (const c of order) { c.offset = off; off += c.ranges.reduce((s, [a, z]) => s + (z - a), 0); }
    const dataLen = off;

    const minStart = Math.min(...tracks.map((t) => t.start / t.ts));
    const build = (base) => {
      let maxEnd = 0;
      const traks = tracks.map((tr, i) => {
        const offsetMovie = Math.round((tr.start / tr.ts - minStart) * mvTs);
        const r = trak(tr, i + 1, mvTs, offsetMovie, base);
        maxEnd = Math.max(maxEnd, r.end);
        return r.box;
      });
      const mv = mvhd.slice();
      const v = mv[8];
      if (v) setU64(mv, 8 + 24, maxEnd); else setU32(mv, 8 + 16, maxEnd);
      setU32(mv, mv.length - 4, tracks.length + 1);
      return mk('moov', mv, ...traks);
    };
    const ftyp = mk('ftyp', new W().str('isom').u32(512).str('isomiso2avc1mp41').bytes);
    const big = dataLen + 8 > 4294967295;
    const mdatHdr = big ? new W().u32(1).str('mdat').u64(dataLen + 16).bytes : new W().u32(dataLen + 8).str('mdat').bytes;
    const moovLen = build(0).length;
    const moov = build(ftyp.length + moovLen + mdatHdr.length);

    const out = [ftyp, moov, mdatHdr];
    for (const c of order) for (const [a, z] of c.ranges) out.push(c.tr.parts[c.part].slice(a, z));
    return new Blob(out, { type: 'video/mp4' });
  }

  return { flatten, parseInit };
})();
