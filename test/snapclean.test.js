// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { sniffFormat, inspect, clean, parseTiff } from '../src/snapclean.js';

/* --------------------------------------------------------------- fixtures */

function be16(n) { return [(n >> 8) & 0xff, n & 0xff]; }

function jpegSegment(marker, payload) {
  const len = payload.length + 2;
  return [0xff, marker, ...be16(len), ...payload];
}

function buildTiff({
  make = 'TestCam', model = 'X100', date = '2024:05:01 12:00:00',
  latDms = [[36, 1], [45, 1], [30, 1]], lonDms = [[3, 1], [4, 1], [12, 1]], orientation = 1,
} = {}) {
  const makeB = Buffer.from(`${make}\0`, 'latin1');
  const modelB = Buffer.from(`${model}\0`, 'latin1');
  const dateB = Buffer.from(`${date}\0`, 'latin1');
  const ifd0Count = 5;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const ifd0Off = 8;
  let dataOff = ifd0Off + ifd0Size;
  const makeOff = dataOff; dataOff += makeB.length;
  const modelOff = dataOff; dataOff += modelB.length;
  const dateOff = dataOff; dataOff += dateB.length;
  const gpsOff = dataOff;
  const gpsCount = 4;
  const gpsSize = 2 + gpsCount * 12 + 4;
  const latOff = gpsOff + gpsSize;
  const lonOff = latOff + 24;
  const total = lonOff + 24;
  const b = Buffer.alloc(total);

  b.write('II', 0, 'latin1');
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(ifd0Off, 4);

  let p = ifd0Off;
  b.writeUInt16LE(ifd0Count, p); p += 2;
  const entry = (tag, type, count, value) => {
    b.writeUInt16LE(tag, p); b.writeUInt16LE(type, p + 2);
    b.writeUInt32LE(count, p + 4); b.writeUInt32LE(value, p + 8);
    p += 12;
  };
  entry(0x010f, 2, makeB.length, makeOff);
  entry(0x0110, 2, modelB.length, modelOff);
  entry(0x0132, 2, dateB.length, dateOff);
  b.writeUInt16LE(0x0112, p); b.writeUInt16LE(3, p + 2);
  b.writeUInt32LE(1, p + 4); b.writeUInt16LE(orientation, p + 8); p += 12;
  entry(0x8825, 4, 1, gpsOff);
  b.writeUInt32LE(0, p); p += 4;

  p = gpsOff;
  b.writeUInt16LE(gpsCount, p); p += 2;
  const gpsEntry = (tag, type, count, value, inline) => {
    b.writeUInt16LE(tag, p); b.writeUInt16LE(type, p + 2);
    b.writeUInt32LE(count, p + 4);
    if (inline) inline(p + 8); else b.writeUInt32LE(value, p + 8);
    p += 12;
  };
  gpsEntry(1, 2, 2, 0, (o) => { b[o] = 0x4e; b[o + 1] = 0; });
  gpsEntry(2, 5, 3, latOff);
  gpsEntry(3, 2, 2, 0, (o) => { b[o] = 0x45; b[o + 1] = 0; });
  gpsEntry(4, 5, 3, lonOff);
  b.writeUInt32LE(0, p); p += 4;

  makeB.copy(b, makeOff);
  modelB.copy(b, modelOff);
  dateB.copy(b, dateOff);
  for (let i = 0; i < 3; i++) {
    b.writeUInt32LE(latDms[i][0], latOff + i * 8);
    b.writeUInt32LE(latDms[i][1], latOff + i * 8 + 4);
    b.writeUInt32LE(lonDms[i][0], lonOff + i * 8);
    b.writeUInt32LE(lonDms[i][1], lonOff + i * 8 + 4);
  }
  return b;
}

const ICC = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([1, 1]), Buffer.alloc(20, 7)]);
const XMP = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1');
const PIXELS = Buffer.from([0xff, 0xda, 0x00, 0x02, 9, 8, 7, 6, 5, 0xff, 0xd9]);

function buildJpeg(tiff = buildTiff()) {
  return Buffer.from([
    0xff, 0xd8,
    ...jpegSegment(0xe0, [...Buffer.from('JFIF\0', 'latin1'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...jpegSegment(0xe1, [...Buffer.from('Exif\0\0', 'latin1'), ...tiff]),
    ...jpegSegment(0xe2, [...ICC]),
    ...jpegSegment(0xe1, [...XMP]),
    ...PIXELS,
  ]);
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0, 0);
  return Buffer.concat([len, t, data, crc]);
}

function buildPng(tiff = buildTiff()) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from('Author\0Alice', 'latin1')),
    pngChunk('eXIf', tiff),
    pngChunk('IDAT', Buffer.from([1, 2, 3, 4])),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildWebp(tiff = buildTiff()) {
  const vp8x = Buffer.alloc(10);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const chunk = (cc, data) => {
    const head = Buffer.alloc(8);
    head.write(cc, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
  };
  const body = Buffer.concat([chunk('VP8X', vp8x), chunk('EXIF', exif), chunk('XMP ', Buffer.from('<x/>')), chunk('VP8 ', Buffer.from([1, 2, 3, 4, 5]))]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/* ------------------------------------------------------------------ tests */

test('sniffFormat detects jpeg, png, webp and refuses others', () => {
  assert.equal(sniffFormat(buildJpeg()), 'jpeg');
  assert.equal(sniffFormat(buildPng()), 'png');
  assert.equal(sniffFormat(buildWebp()), 'webp');
  assert.equal(sniffFormat(Buffer.from('GIF89a....')), 'gif');
  assert.equal(sniffFormat(Buffer.from('not an image at all')), null);
});

test('parseTiff reads the GPS IFD', () => {
  const parsed = parseTiff(buildTiff());
  assert.equal(parsed.byName.Make, 'TestCam');
  assert.equal(parsed.byName.Model, 'X100');
  assert.ok(Math.abs(parsed.gps.latitude - 36.758333) < 0.00001);
  assert.ok(Math.abs(parsed.gps.longitude - 3.07) < 0.00001);
});

test('inspect reports EXIF, XMP, GPS and camera details from JPEG', () => {
  const info = inspect(buildJpeg());
  assert.equal(info.format, 'jpeg');
  assert.equal(info.supported, true);
  assert.ok(info.removable.some((r) => r.type === 'exif'));
  assert.ok(info.removable.some((r) => r.type === 'xmp'));
  assert.equal(info.gps.latitude, 36.758333);
  assert.ok(info.human.some((f) => f.name === 'Camera' && f.value === 'TestCam X100'));
});

test('clean strips EXIF/XMP from JPEG but keeps pixels, JFIF and ICC intact', () => {
  const input = buildJpeg();
  const res = clean(input);
  const out = Buffer.from(res.bytes);
  assert.equal(res.format, 'jpeg');
  assert.ok(res.removed.some((r) => r.type === 'exif'));
  assert.ok(!out.includes(Buffer.from('Exif\0\0', 'latin1')));
  assert.ok(!out.includes(Buffer.from('xmpmeta', 'latin1')));
  assert.ok(out.includes(Buffer.from('JFIF\0', 'latin1')));
  assert.ok(out.includes(Buffer.from('ICC_PROFILE\0', 'latin1')));
  assert.deepEqual(out.subarray(out.length - PIXELS.length), PIXELS);
  assert.equal(out[0], 0xff);
  assert.equal(out[1], 0xd8);
  assert.ok(out.length < input.length);
});

test('clean --strip-icc drops the colour profile on request', () => {
  const out = Buffer.from(clean(buildJpeg(), { stripICC: true }).bytes);
  assert.ok(!out.includes(Buffer.from('ICC_PROFILE\0', 'latin1')));
});

test('clean strips PNG text and eXIf chunks, keeps IDAT bytes', () => {
  const input = buildPng();
  const out = Buffer.from(clean(input).bytes);
  assert.ok(!out.includes(Buffer.from('Author\0Alice', 'latin1')));
  assert.ok(!out.includes(Buffer.from('eXIf', 'latin1')));
  assert.ok(out.includes(Buffer.from('IDAT', 'latin1')));
  assert.ok(out.includes(Buffer.from([1, 2, 3, 4])));
  assert.equal(out.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('clean strips WebP EXIF/XMP and fixes the RIFF size field', () => {
  const input = buildWebp();
  const out = Buffer.from(clean(input).bytes);
  assert.ok(!out.includes(Buffer.from('Exif\0\0', 'latin1')));
  assert.ok(!out.includes(Buffer.from('<x/>', 'latin1')));
  assert.equal(out.readUInt32LE(4), out.length - 8);
  assert.equal(out.subarray(0, 4).toString(), 'RIFF');
  assert.equal(out.subarray(8, 12).toString(), 'WEBP');
  assert.ok(out.includes(Buffer.from('VP8 ', 'latin1')));
});

test('cleaned files report no removable metadata', () => {
  for (const build of [buildJpeg, buildPng, buildWebp]) {
    const out = clean(build()).bytes;
    assert.equal(inspect(out).removable.length, 0);
  }
});

test('cleaning keeps only the Orientation tag when the photo relied on it', () => {
  const input = buildJpeg(buildTiff({ orientation: 6 }));
  const res = clean(input);
  const out = Buffer.from(res.bytes);
  const info = inspect(out);
  assert.equal(res.orientation, 6);
  assert.equal(info.removable.length, 0);
  assert.equal(info.gps, null);
  assert.equal(info.exif.length, 1);
  assert.equal(info.exif[0].tag, 0x0112);
  assert.equal(info.exif[0].value, 6);
  assert.ok(!out.includes(Buffer.from('TestCam', 'latin1')));
});

test('--strip-orientation removes the EXIF block completely', () => {
  const input = buildJpeg(buildTiff({ orientation: 6 }));
  const out = Buffer.from(clean(input, { keepOrientation: false }).bytes);
  assert.ok(!out.includes(Buffer.from('Exif\0\0', 'latin1')));
});

test('unsupported formats fail loudly instead of corrupting data', () => {
  assert.throws(() => clean(Buffer.from('GIF89a....')), /Unsupported format/);
  assert.throws(() => clean(Buffer.from('hello')), /Unrecognized/);
});

/* -------------------------------------------------------------------- CLI */

const CLI = path.resolve(import.meta.dirname, '../bin/snapclean.js');
const tmp = mkdtempSync(path.join(tmpdir(), 'snapclean-'));

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

test('CLI report --json emits GPS findings', () => {
  const f = path.join(tmp, 'photo.jpg');
  writeFileSync(f, buildJpeg());
  const r = run(['report', f, '--json']);
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(r.stdout);
  assert.equal(data.reports[0].gps.latitude, 36.758333);
});

test('CLI check exits 1 on metadata and 0 on clean files', () => {
  const dirty = path.join(tmp, 'dirty.png');
  writeFileSync(dirty, buildPng());
  assert.equal(run(['check', dirty]).status, 1);
  const cleanFile = path.join(tmp, 'clean.png');
  writeFileSync(cleanFile, clean(buildPng()).bytes);
  assert.equal(run(['check', cleanFile]).status, 0);
});

test('CLI clean writes to --out and refuses unsafe --in-place', () => {
  const f = path.join(tmp, 'pic.webp');
  writeFileSync(f, buildWebp());
  const outDir = path.join(tmp, 'out');
  const r = run(['clean', f, '-o', outDir]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(path.join(outDir, 'pic.clean.webp')));

  const unsafe = run(['clean', f, '--in-place']);
  assert.equal(unsafe.status, 2);
  assert.match(unsafe.stderr, /--yes/);
});

test('CLI check stays clean after cleaning in place with --yes', () => {
  const f = path.join(tmp, 'inplace.jpg');
  writeFileSync(f, buildJpeg());
  assert.equal(run(['clean', f, '--in-place', '--yes']).status, 0);
  assert.equal(run(['check', f]).status, 0);
  assert.equal(readFileSync(f).includes(Buffer.from('Exif\0\0', 'latin1')), false);
});
