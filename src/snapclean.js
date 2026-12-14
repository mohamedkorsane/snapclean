// SPDX-License-Identifier: MIT
// snapclean — strip EXIF/GPS/XMP metadata from JPEG, PNG and WebP without
// re-encoding pixels. Zero dependencies. Works in Node.js and browsers.

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

const TAG_NAMES = {
  // IFD0 / IFD1
  0x010e: 'ImageDescription',
  0x010f: 'Make',
  0x0110: 'Model',
  0x0112: 'Orientation',
  0x011a: 'XResolution',
  0x011b: 'YResolution',
  0x0128: 'ResolutionUnit',
  0x0131: 'Software',
  0x0132: 'DateTime',
  0x013b: 'Artist',
  0x8298: 'Copyright',
  0x8769: 'ExifIFDPointer',
  0x8825: 'GPSInfoIFDPointer',
  // Exif IFD
  0x829a: 'ExposureTime',
  0x829d: 'FNumber',
  0x8827: 'ISOSpeedRatings',
  0x9003: 'DateTimeOriginal',
  0x9004: 'DateTimeDigitized',
  0x920a: 'FocalLength',
  0x9286: 'UserComment',
  0x9291: 'SubSecTimeOriginal',
  0xa002: 'PixelXDimension',
  0xa003: 'PixelYDimension',
  0xa431: 'BodySerialNumber',
  0xa434: 'LensModel',
  0xa435: 'LensSerialNumber',
  // GPS IFD
  0x0000: 'GPSVersionID',
  0x0001: 'GPSLatitudeRef',
  0x0002: 'GPSLatitude',
  0x0003: 'GPSLongitudeRef',
  0x0004: 'GPSLongitude',
  0x0005: 'GPSAltitudeRef',
  0x0006: 'GPSAltitude',
  0x0007: 'GPSTimeStamp',
  0x0012: 'GPSMapDatum',
  0x001d: 'GPSDateStamp',
};

const GPS_TAGS = new Set([0x0000, 0x0001, 0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x0012, 0x001d]);

function ascii(bytes, start, end) {
  let s = '';
  for (let i = start; i < end && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function startsWith(bytes, str, offset = 0) {
  if (bytes.length < offset + str.length) return false;
  for (let i = 0; i < str.length; i++) if (bytes[offset + i] !== str.charCodeAt(i)) return false;
  return true;
}

function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function concat(chunks, total) {
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0+$/, '').trim();
  } catch {
    return ascii(bytes, 0, bytes.length).replace(/\0+$/, '').trim();
  }
}

export function sniffFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 8 && PNG_SIG.every((v, i) => bytes[i] === v)) return 'png';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) return 'gif';
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (['heic', 'heix', 'mif1', 'msf1', 'avif', 'avis'].includes(brand)) return brand.startsWith('av') ? 'avif' : 'heic';
    return 'isobmff';
  }
  return null;
}

/* ------------------------------------------------------------------ JPEG */

function parseJpeg(bytes) {
  const segs = [{ kind: 'soi', start: 0, end: 2 }];
  let pos = 2;
  while (pos + 2 <= bytes.length) {
    if (bytes[pos] !== 0xff) break;
    let m = pos + 1;
    while (m < bytes.length && bytes[m] === 0xff) m++;
    if (m >= bytes.length) break;
    const marker = bytes[m];
    if (marker === 0xd9) { segs.push({ kind: 'rest', start: pos, end: bytes.length }); break; }
    if (marker === 0xda) { segs.push({ kind: 'rest', start: pos, end: bytes.length }); break; }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      segs.push({ kind: 'standalone', marker, start: pos, end: m + 1 });
      pos = m + 1;
      continue;
    }
    if (m + 3 > bytes.length) break;
    const len = u16be(bytes, m + 1);
    const end = m + 1 + len;
    if (len < 2 || end > bytes.length) break;
    segs.push({
      kind: 'segment',
      marker,
      start: pos,
      payloadStart: m + 3,
      end,
      payload: bytes.subarray(m + 3, end),
    });
    pos = end;
  }
  if (pos < bytes.length && segs.length && segs[segs.length - 1].kind !== 'rest') {
    segs.push({ kind: 'rest', start: pos, end: bytes.length });
  }
  return segs;
}

function classifyJpegSegment(seg) {
  if (seg.kind !== 'segment') return null;
  const p = seg.payload;
  const marker = seg.marker;
  if (marker === 0xe0) return null; // JFIF / JFXX: kept
  if (marker === 0xe1) {
    if (startsWith(p, 'Exif\0\0')) {
      const parsed = parseTiff(p.subarray(6));
      if (parsed && parsed.raw.length && parsed.raw.every((f) => f.tag === 0x0112)) {
        return { type: 'orientation', label: 'Orientation tag only', keepByDefault: true };
      }
      return { type: 'exif', label: 'EXIF (camera, GPS, timestamps)' };
    }
    if (startsWith(p, 'http://ns.adobe.com/xap/1.0/\0')) return { type: 'xmp', label: 'XMP' };
    if (startsWith(p, 'http://ns.adobe.com/xmp/extension/\0')) return { type: 'xmp', label: 'Extended XMP' };
    return { type: 'app1', label: 'APP1' };
  }
  if (marker === 0xe2 && startsWith(p, 'ICC_PROFILE\0')) return { type: 'icc', label: 'ICC color profile', keepByDefault: true };
  if (marker === 0xed && startsWith(p, 'Photoshop 3.0\0')) return { type: 'iptc', label: 'IPTC (Photoshop captions)' };
  if (marker === 0xee && startsWith(p, 'Adobe')) return null; // Adobe APP14: kept, affects color decode
  if (marker >= 0xe1 && marker <= 0xef) return { type: 'appn', label: `APP${marker - 0xe0}` };
  if (marker === 0xfe) return { type: 'comment', label: 'Comment' };
  return null;
}

/* ------------------------------------------------------------------- PNG */

function parsePng(bytes) {
  const chunks = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = u32be(bytes, pos);
    const type = ascii(bytes, pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    const end = dataEnd + 4;
    if (end > bytes.length) break;
    chunks.push({ type, start: pos, dataStart, dataEnd, end, data: bytes.subarray(dataStart, dataEnd) });
    pos = end;
    if (type === 'IEND') break;
  }
  return { chunks, tail: bytes.subarray(pos) };
}

const PNG_META_TYPES = {
  tEXt: 'PNG text chunk',
  zTXt: 'PNG compressed text chunk',
  iTXt: 'PNG international text chunk',
  eXIf: 'PNG EXIF block',
  tIME: 'PNG last-modified time',
};

/* ------------------------------------------------------------------ WebP */

function parseWebp(bytes) {
  const chunks = [];
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const fourcc = ascii(bytes, pos, pos + 4);
    const size = u32le(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    const end = Math.min(dataEnd + (size & 1), bytes.length);
    if (dataEnd > bytes.length) break;
    chunks.push({ fourcc, start: pos, dataStart, dataEnd, end, data: bytes.subarray(dataStart, dataEnd) });
    pos = end;
  }
  return { chunks, tail: bytes.subarray(pos) };
}

const WEBP_META_CC = { EXIF: 'EXIF block', 'XMP ': 'XMP', ICCP: null };

/* ------------------------------------------------------------------ EXIF */

function formatRational(r) {
  if (!r) return '';
  return r[1] === 1 ? String(r[0]) : `${r[0]}/${r[1]}`;
}

function readTiffValue(tiff, type, count, off, get16, get32) {
  const size = TYPE_SIZES[type] || 1;
  const total = size * count;
  if (off < 0 || off + total > tiff.length) return null;
  if (type === 2) {
    const raw = tiff.subarray(off, off + count);
    return decodeText(raw);
  }
  if (type === 7) return tiff.subarray(off, off + count);
  if (type === 1 || type === 6) return Array.from(tiff.subarray(off, off + count));
  if (type === 3 || type === 8) {
    const out = [];
    for (let i = 0; i < count; i++) out.push(get16(off + i * 2));
    return count === 1 ? out[0] : out;
  }
  if (type === 4 || type === 9) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const v = get32(off + i * 4);
      out.push(type === 9 ? (v | 0) : v);
    }
    return count === 1 ? out[0] : out;
  }
  if (type === 5 || type === 10) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const n = get32(off + i * 8);
      const d = get32(off + i * 8 + 4);
      out.push(type === 10 ? [n | 0, d | 0] : [n, d]);
    }
    return out;
  }
  return null;
}

export function parseTiff(tiff) {
  if (!tiff || tiff.length < 8) return null;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return null;
  const get16 = (o) => (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
  const get32 = (o) => (le
    ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0
    : ((tiff[o] << 24) | (tiff[o + 1] << 16) | (tiff[o + 2] << 8) | tiff[o + 3]) >>> 0);
  if (get16(2) !== 42) return null;
  const first = get32(4);
  const raw = [];
  const seen = new Set();

  function readIfd(offset, group, depth = 0) {
    if (depth > 4 || offset < 8 || offset + 2 > tiff.length || seen.has(offset)) return;
    seen.add(offset);
    const count = get16(offset);
    let p = offset + 2;
    for (let i = 0; i < count && p + 12 <= tiff.length; i++, p += 12) {
      const tag = get16(p);
      const type = get16(p + 2);
      const n = get32(p + 4);
      if (n > 1_000_000) continue;
      const total = (TYPE_SIZES[type] || 1) * n;
      const valueOff = total <= 4 ? p + 8 : get32(p + 8);
      const value = readTiffValue(tiff, type, n, valueOff, get16, get32);
      const name = TAG_NAMES[tag] || `0x${tag.toString(16).padStart(4, '0')}`;
      const g = tag === 0x8825 ? 'GPS' : group;
      if (value !== undefined && value !== null && tag !== 0x8769 && tag !== 0x8825) {
        raw.push({ group: g, tag, name, type, value });
      }
      if (tag === 0x8769 && typeof value === 'number') readIfd(value, 'ExifIFD', depth + 1);
      if (tag === 0x8825 && typeof value === 'number') readIfd(value, 'GPS', depth + 1);
    }
    if (p + 4 <= tiff.length) {
      const next = get32(p);
      if (next) readIfd(next, group === 'IFD0' ? 'IFD1' : group, depth + 1);
    }
  }
  readIfd(first, 'IFD0');

  const byName = {};
  for (const f of raw) if (!(f.name in byName)) byName[f.name] = f.value;

  const dms = (vals) => {
    if (!Array.isArray(vals) || vals.length !== 3) return null;
    return vals.map((r) => (Array.isArray(r) ? r[0] / (r[1] || 1) : Number(r) || 0));
  };
  let gps = null;
  if (byName.GPSLatitude && byName.GPSLongitude) {
    const lat = dms(byName.GPSLatitude);
    const lon = dms(byName.GPSLongitude);
    if (lat && lon) {
      const latRef = String(byName.GPSLatitudeRef || 'N').toUpperCase().startsWith('S') ? -1 : 1;
      const lonRef = String(byName.GPSLongitudeRef || 'E').toUpperCase().startsWith('W') ? -1 : 1;
      const dec = (d) => d[0] + d[1] / 60 + d[2] / 3600;
      gps = {
        latitude: +(latRef * dec(lat)).toFixed(6),
        longitude: +(lonRef * dec(lon)).toFixed(6),
        altitude: byName.GPSAltitude && Array.isArray(byName.GPSAltitude)
          ? +(byName.GPSAltitude[0] / (byName.GPSAltitude[1] || 1)).toFixed(2)
          : null,
      };
      if (byName.GPSDateStamp) gps.date = String(byName.GPSDateStamp).replace(/^(\d{4}):(\d{2}):(\d{2})$/, '$1-$2-$3');
    }
  }

  const human = [];
  if (byName.Make || byName.Model) human.push({ name: 'Camera', value: [byName.Make, byName.Model].filter(Boolean).join(' ') });
  if (byName.LensModel) human.push({ name: 'Lens', value: String(byName.LensModel) });
  if (byName.DateTimeOriginal || byName.DateTime) human.push({ name: 'Date taken', value: String(byName.DateTimeOriginal || byName.DateTime) });
  if (byName.Software) human.push({ name: 'Software', value: String(byName.Software) });
  if (byName.Artist) human.push({ name: 'Artist', value: String(byName.Artist) });
  if (byName.Copyright) human.push({ name: 'Copyright', value: String(byName.Copyright) });
  if (byName.BodySerialNumber) human.push({ name: 'Body serial', value: String(byName.BodySerialNumber) });
  if (byName.ImageDescription) human.push({ name: 'Description', value: String(byName.ImageDescription) });
  if (byName.Orientation !== undefined && byName.Orientation !== 1) human.push({ name: 'Orientation', value: String(byName.Orientation) });
  if (gps) human.push({ name: 'GPS', value: `${gps.latitude}, ${gps.longitude}${gps.altitude != null ? ` (±${gps.altitude}m)` : ''}` });

  return { raw, byName, gps, human };
}

function exifFromPayload(payload) {
  if (!payload) return null;
  let tiff = payload;
  if (startsWith(payload, 'Exif\0\0')) tiff = payload.subarray(6);
  return parseTiff(tiff);
}

function orientationFromExif(payload) {
  const parsed = exifFromPayload(payload);
  const o = parsed && parsed.byName && parsed.byName.Orientation;
  return typeof o === 'number' && o >= 2 && o <= 8 ? o : null;
}

// Minimal EXIF block that carries nothing but the Orientation tag, so photos
// stay upright after the real metadata is stripped.
export function buildOrientationSegment(orientation) {
  const tiff = new Uint8Array(26);
  tiff.set([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08], 0); // "MM", 42, IFD0 at 8
  tiff.set([0x00, 0x01], 8); // 1 entry
  tiff.set([0x01, 0x12], 10); // Orientation
  tiff.set([0x00, 0x03], 12); // SHORT
  tiff.set([0x00, 0x00, 0x00, 0x01], 14); // count = 1
  tiff.set([0x00, orientation & 0xff, 0x00, 0x00], 18); // inline value
  tiff.set([0x00, 0x00, 0x00, 0x00], 22); // no next IFD
  const len = 2 + 6 + tiff.length;
  const out = new Uint8Array(2 + len);
  out.set([0xff, 0xe1, (len >> 8) & 0xff, len & 0xff], 0);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4); // "Exif\0\0"
  out.set(tiff, 10);
  return out;
}

/* -------------------------------------------------------------- Inspect */

export function inspect(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const format = sniffFormat(bytes);
  const result = {
    format: format || 'unknown',
    supported: ['jpeg', 'png', 'webp'].includes(format),
    size: bytes.length,
    removable: [],
    human: [],
    gps: null,
    exif: null,
    text: [],
  };

  if (format === 'jpeg') {
    for (const seg of parseJpeg(bytes)) {
      const info = classifyJpegSegment(seg);
      if (!info) continue;
      if (!info.keepByDefault) {
        result.removable.push({ type: info.type, label: info.label, bytes: seg.end - seg.start });
      }
      if ((info.type === 'exif' || info.type === 'orientation') && !result.exif) {
        const ex = exifFromPayload(seg.payload);
        if (ex) {
          result.exif = ex.raw;
          result.gps = ex.gps;
          result.human.push(...ex.human);
        }
      }
    }
  } else if (format === 'png') {
    for (const ch of parsePng(bytes).chunks) {
      const label = PNG_META_TYPES[ch.type];
      if (!label) continue;
      result.removable.push({ type: ch.type, label, bytes: ch.data.length + 12 });
      if (ch.type === 'tEXt') {
        const raw = decodeText(ch.data);
        const z = raw.indexOf('\0');
        if (z > 0) result.text.push({ key: raw.slice(0, z), value: raw.slice(z + 1) });
      } else if (ch.type === 'iTXt') {
        const raw = decodeText(ch.data);
        const parts = raw.split('\0');
        if (parts.length >= 5 && parts[4]) result.text.push({ key: parts[0], value: parts.slice(4).join('\0') });
      } else if (ch.type === 'eXIf' && !result.exif) {
        const ex = exifFromPayload(ch.data);
        if (ex) {
          result.exif = ex.raw;
          result.gps = ex.gps;
          result.human.push(...ex.human);
        }
      }
    }
  } else if (format === 'webp') {
    for (const ch of parseWebp(bytes).chunks) {
      const label = WEBP_META_CC[ch.fourcc];
      if (!label) continue;
      result.removable.push({ type: ch.fourcc.trim(), label, bytes: ch.end - ch.start });
      if (ch.fourcc === 'EXIF' && !result.exif) {
        const ex = exifFromPayload(ch.data);
        if (ex) {
          result.exif = ex.raw;
          result.gps = ex.gps;
          result.human.push(...ex.human);
        }
      }
    }
  }

  for (const t of result.text) result.human.push({ name: `PNG ${t.key}`, value: t.value });
  result.removableBytes = result.removable.reduce((a, b) => a + b.bytes, 0);
  result.clean = result.removable.length > 0;
  return result;
}

/* ---------------------------------------------------------------- Clean */

export function clean(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const format = sniffFormat(bytes);
  if (!format) throw new Error('Unrecognized image format');
  if (!['jpeg', 'png', 'webp'].includes(format)) {
    throw new Error(`Unsupported format: ${format} (supported: JPEG, PNG, WebP)`);
  }
  const stripICC = !!options.stripICC;

  if (format === 'jpeg') {
    const segs = parseJpeg(bytes);
    const keepOrientation = options.keepOrientation !== false;
    let orientation = null;
    for (const seg of segs) {
      const info = classifyJpegSegment(seg);
      if (info && info.type === 'exif') {
        const o = orientationFromExif(seg.payload);
        if (o) orientation = o;
      }
    }
    const kept = [];
    const removed = [];
    let orientationWritten = false;
    for (const seg of segs) {
      const info = classifyJpegSegment(seg);
      const drop = info && !(info.keepByDefault && !stripICC);
      if (drop) {
        removed.push({ type: info.type, label: info.label, bytes: seg.end - seg.start });
        if (info.type === 'exif' && orientation && keepOrientation && !orientationWritten) {
          kept.push(buildOrientationSegment(orientation));
          orientationWritten = true;
        }
      } else {
        kept.push(bytes.subarray(seg.start, seg.end));
      }
    }
    const out = concat(kept, kept.reduce((a, b) => a + b.length, 0));
    return { format, bytes: out, removed, savedBytes: bytes.length - out.length, orientation };
  }

  if (format === 'png') {
    const { chunks, tail } = parsePng(bytes);
    const kept = [];
    const removed = [];
    for (const ch of chunks) {
      const label = PNG_META_TYPES[ch.type];
      if (label) removed.push({ type: ch.type, label, bytes: ch.end - ch.start });
      else kept.push(bytes.subarray(ch.start, ch.end));
    }
    if (tail.length) kept.push(tail);
    const out = concat(
      [Uint8Array.from(PNG_SIG), ...kept],
      8 + kept.reduce((a, b) => a + b.length, 0),
    );
    return { format, bytes: out, removed, savedBytes: bytes.length - out.length };
  }

  // webp
  const { chunks, tail } = parseWebp(bytes);
  const kept = [];
  const removed = [];
  for (const ch of chunks) {
    const drop = (ch.fourcc === 'EXIF' || ch.fourcc === 'XMP ') || (stripICC && ch.fourcc === 'ICCP');
    if (drop) removed.push({ type: ch.fourcc.trim(), label: WEBP_META_CC[ch.fourcc] || 'ICC color profile', bytes: ch.end - ch.start });
    else kept.push(bytes.subarray(ch.start, ch.end));
  }
  const bodySize = 4 + kept.reduce((a, b) => a + b.length, 0);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  header[4] = bodySize & 0xff;
  header[5] = (bodySize >> 8) & 0xff;
  header[6] = (bodySize >> 16) & 0xff;
  header[7] = (bodySize >> 24) & 0xff;
  header.set([0x57, 0x45, 0x42, 0x50], 8);
  const out = concat([header, ...kept, tail], 12 + kept.reduce((a, b) => a + b.length, 0) + tail.length);
  return { format, bytes: out, removed, savedBytes: bytes.length - out.length };
}

export function inspectAndClean(input, options = {}) {
  const info = inspect(input);
  if (!info.supported) {
    return { info, cleaned: null, error: `Unsupported format: ${info.format}` };
  }
  const cleaned = clean(input, options);
  return { info, cleaned };
}

export const VERSION = '1.0.0';
export { formatRational };
