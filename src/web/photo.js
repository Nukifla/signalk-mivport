// SPDX-License-Identifier: GPL-2.0-only
// Ported from ../poi-testclient/photo.js; toBase64() added for the plugin's JSON upload.
// Turns a picked image into the two JPEGs the API takes (see the mivport
// README, "Photos"): the server never decodes or resizes, so all image work
// happens here.
//   view   long edge at most 1600 px, at most 2 MB
//   thumb  view scaled to a long edge of 320 px (±2 px), at most 200 KB
// Also reads the time taken and GPS position from the EXIF before the
// pixels are re-encoded (which drops all metadata).

const SIZES = { view: { edge: 1600, max: 2 << 20 }, thumb: { edge: 320, max: 200 << 10 } };

/** w x h scaled down so the long edge is at most edge; the server's own rounding. */
export function scaled(w, h, edge) {
  const long = Math.max(w, h);
  if (long <= edge) return [w, h];
  return [Math.max(1, Math.round(w * edge / long)), Math.max(1, Math.round(h * edge / long))];
}

/**
 * Prepare a picked file: {view, thumb} JPEG blobs, their size (of view),
 * and what the EXIF says: takenAt (RFC 3339) and lat/lon, each or null.
 */
export async function preparePhoto(file) {
  const exif = await readExif(file).catch(() => ({}));
  const src = await decode(file);
  const [w, h] = scaled(src.width, src.height, SIZES.view.edge);
  const viewCanvas = resize(src, w, h);
  src.close?.();
  const [tw, th] = scaled(w, h, SIZES.thumb.edge);
  const thumbCanvas = resize(viewCanvas, tw, th);
  const view = await encode(viewCanvas, SIZES.view.max, 'view');
  const thumb = await encode(thumbCanvas, SIZES.thumb.max, 'thumb');
  return { view, thumb, width: w, height: h, takenAt: exif.takenAt ?? null, lat: exif.lat ?? null, lon: exif.lon ?? null };
}

// Decoded and upright (EXIF orientation applied).
async function decode(file) {
  try {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) { if (e instanceof TypeError) return await createImageBitmap(file); throw e; }
  } catch {
    throw new Error("This browser can't read that image. Pick a JPEG or PNG (HEIC works only in Safari).");
  }
}

// Scale down in halving steps so a big reduction stays sharp, onto white
// (JPEG has no transparency).
function resize(src, w, h) {
  let cur = src, cw = src.width, ch = src.height;
  while (cw / 2 >= w && ch / 2 >= h) {
    cw = Math.round(cw / 2); ch = Math.round(ch / 2);
    cur = draw(cur, cw, ch);
  }
  const out = draw(cur, w, h);
  return out;
}

function draw(src, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, w, h);
  return c;
}

// JPEG at quality 0.82, lower if it is over the limit.
async function encode(canvas, max, name) {
  for (const q of [0.82, 0.72, 0.6, 0.45]) {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
    if (!blob) throw new Error(`Could not make the ${name} JPEG`);
    if (blob.size <= max) return blob;
  }
  throw new Error(`The ${name} image stays over ${max >> 10} KB`);
}

// ---------- EXIF (JPEG only) ----------

async function readExif(file) {
  const buf = new DataView(await file.slice(0, 256 << 10).arrayBuffer());
  if (buf.byteLength < 4 || buf.getUint16(0) !== 0xffd8) return {};
  let off = 2;
  while (off + 4 <= buf.byteLength) {
    const marker = buf.getUint16(off);
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    const len = buf.getUint16(off + 2);
    if (marker === 0xffe1 && buf.getUint32(off + 4) === 0x45786966) return parseTiff(buf, off + 10); // "Exif\0\0"
    off += 2 + len;
  }
  return {};
}

function parseTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
  // Tag -> value offset (relative to t) and type/count, per IFD.
  const ifd = at => {
    const tags = {};
    const n = u16(at);
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      const type = u16(e + 2), count = u32(e + 4);
      const size = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 10: 8 })[type] ?? 1;
      tags[u16(e)] = { type, count, at: size * count > 4 ? u32(e + 8) : e + 8 };
    }
    return tags;
  };
  const str = tag => tag && new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + t + tag.at, tag.count)).replace(/\0.*$/s, '');
  const rationals = tag => tag && Array.from({ length: tag.count }, (_, i) => u32(tag.at + i * 8) / (u32(tag.at + i * 8 + 4) || 1));

  const ifd0 = ifd(u32(4));
  const out = {};
  if (ifd0[0x8769]) {
    const ex = ifd(u32(ifd0[0x8769].at));
    out.takenAt = exifTime(str(ex[0x9003]) ?? str(ifd0[0x0132]), str(ex[0x9011]));
  }
  if (ifd0[0x8825]) {
    const gps = ifd(u32(ifd0[0x8825].at));
    const lat = rationals(gps[2]), lon = rationals(gps[4]);
    if (lat?.length === 3 && lon?.length === 3) {
      const deg = ([d, m, s]) => d + m / 60 + s / 3600;
      const y = deg(lat) * (str(gps[1]) === 'S' ? -1 : 1), x = deg(lon) * (str(gps[3]) === 'W' ? -1 : 1);
      // 0,0 is what some cameras write without a fix.
      if (Number.isFinite(y) && Number.isFinite(x) && Math.abs(y) <= 90 && Math.abs(x) <= 180 && (y || x)) {
        out.lat = +y.toFixed(6); out.lon = +x.toFixed(6);
      }
    }
  }
  return out;
}

// "2026:07:01 12:00:00" (+ "+02:00" if known) -> RFC 3339. Without an
// offset it is taken as this browser's local time.
function exifTime(s, offset) {
  const m = s?.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
  if (!m || m[1] === '0000') return null;
  const [, Y, M, D, h, mi, se] = m;
  const local = `${Y}-${M}-${D}T${h}:${mi}:${se}`;
  const d = /^[+-]\d\d:\d\d$/.test(offset ?? '') ? new Date(local + offset) : new Date(local);
  if (Number.isNaN(d.getTime()) || d > Date.now() + 864e5 || d.getFullYear() < 1900) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A Blob as base64 (no data: prefix), for POST api/places/:id/photos. */
export async function toBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
