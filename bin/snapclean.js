#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { inspect, clean, VERSION } from '../src/snapclean.js';

const HELP = `snapclean ${VERSION} — remove EXIF/GPS/XMP metadata from photos without re-encoding

Usage:
  snapclean report <file|dir...>        Show what metadata a photo is hiding
  snapclean clean  <file|dir...>        Write cleaned copies (never touches originals)
  snapclean check  <file|dir...>        Exit 1 if any file contains metadata (for CI)

Options:
  -o, --out <dir>        Output directory (clean only, default: ./cleaned)
      --in-place         Overwrite files (requires --yes)
      --yes              Confirm --in-place
      --suffix <text>    Suffix for output names when not using --out (default: .clean)
  -r, --recursive        Recurse into directories
      --strip-icc        Also remove ICC color profiles
      --strip-orientation  Do not keep the Orientation tag (photos may appear rotated)
      --json             Machine-readable output
  -q, --quiet            Only errors
  -h, --help             Show this help
  -v, --version          Show version

Examples:
  snapclean report ~/DCIM/Camera/IMG_0001.jpg
  snapclean clean photos/ -o cleaned/
  snapclean check public/ -r --json
`;

function parseArgs(argv) {
  const opts = { _: [], out: null, inPlace: false, yes: false, suffix: '.clean', recursive: false, stripICC: false, stripOrientation: false, json: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '-o' || a === '--out') opts.out = argv[++i];
    else if (a === '--in-place') opts.inPlace = true;
    else if (a === '--yes') opts.yes = true;
    else if (a === '--suffix') opts.suffix = argv[++i] ?? '.clean';
    else if (a === '-r' || a === '--recursive') opts.recursive = true;
    else if (a === '--strip-icc') opts.stripICC = true;
    else if (a === '--strip-orientation') opts.stripOrientation = true;
    else if (a === '--json') opts.json = true;
    else if (a === '-q' || a === '--quiet') opts.quiet = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else opts._.push(a);
  }
  return opts;
}

const IMAGE_RE = /\.(jpe?g|png|webp)$/i;

async function expand(inputs, recursive) {
  const files = [];
  for (const input of inputs) {
    let st;
    try { st = await stat(input); } catch { throw new Error(`No such file or directory: ${input}`); }
    if (st.isDirectory()) {
      for (const entry of await readdir(input, { withFileTypes: true })) {
        const full = path.join(input, entry.name);
        if (entry.isDirectory()) {
          if (recursive) files.push(...await expand([full], true));
        } else if (entry.isFile() && IMAGE_RE.test(entry.name) && !/\.clean\.[a-z]+$/i.test(entry.name)) {
          files.push(full);
        }
      }
    } else {
      files.push(input);
    }
  }
  return files;
}

function kb(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function mapUrl(gps) {
  return `https://www.openstreetmap.org/?mlat=${gps.latitude}&mlon=${gps.longitude}#map=15/${gps.latitude}/${gps.longitude}`;
}

function printHuman(file, info, opts) {
  const rel = path.relative(process.cwd(), file) || file;
  if (!info.supported) {
    console.log(`${rel}  [${info.format}]  unsupported — convert to JPEG/PNG/WebP first`);
    return;
  }
  const parts = [`${rel}  [${info.format.toUpperCase()}]  ${kb(info.size)}`];
  if (!info.removable.length) {
    parts.push('  clean — no removable metadata');
  } else {
    parts.push(`  removable: ${info.removable.map((r) => `${r.label} (${kb(r.bytes)})`).join(', ')}`);
    for (const f of info.human) parts.push(`  ${f.name}: ${f.value}`);
    if (info.gps) parts.push(`  ⚠ location: ${mapUrl(info.gps)}`);
  }
  console.log(parts.join('\n'));
}

async function readAsBytes(file) {
  const buf = await readFile(file);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`snapclean: ${e.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) { console.log(HELP); return; }
  if (opts.version) { console.log(VERSION); return; }

  const [command, ...inputs] = opts._;
  if (!command || !['report', 'clean', 'check', 'inspect'].includes(command)) {
    console.error(HELP);
    process.exit(2);
  }
  if (!inputs.length) {
    console.error('snapclean: no input files\n');
    console.error(HELP);
    process.exit(2);
  }
  if (opts.inPlace && !opts.yes) {
    console.error('snapclean: refusing --in-place without --yes (originals are never modified by default)');
    process.exit(2);
  }

  const files = await expand(inputs, opts.recursive);
  if (!files.length) {
    console.error('snapclean: no supported images found');
    process.exit(1);
  }

  if (command === 'clean') {
    const outDir = opts.inPlace ? null : (opts.out || 'cleaned');
    if (outDir && !existsSync(outDir)) await mkdir(outDir, { recursive: true });
    const results = [];
    let failures = 0;
    for (const file of files) {
      try {
        const before = await readAsBytes(file);
        const info = inspect(before);
        if (!info.supported) {
          failures++;
          console.error(`snapclean: ${file}: unsupported format (${info.format})`);
          continue;
        }
        const res = clean(before, { stripICC: opts.stripICC, keepOrientation: !opts.stripOrientation });
        let target;
        if (opts.inPlace) target = file;
        else {
          const base = path.basename(file);
          const ext = path.extname(base);
          target = path.join(outDir, `${base.slice(0, -ext.length)}${opts.suffix}${ext}`);
        }
        await writeFile(target, res.bytes);
        results.push({ file, output: target, format: res.format, removed: res.removed, savedBytes: res.savedBytes, size: res.bytes.length });
        if (!opts.json && !opts.quiet) {
          const labels = res.removed.map((r) => r.label).join(', ') || 'nothing';
          console.log(`${file} -> ${target}  removed ${kb(res.savedBytes)} (${labels})`);
        }
      } catch (e) {
        failures++;
        console.error(`snapclean: ${file}: ${e.message}`);
      }
    }
    if (opts.json) console.log(JSON.stringify({ command, results, failures }, null, 2));
    process.exitCode = failures ? 1 : 0;
    return;
  }

  if (command === 'check') {
    const findings = [];
    for (const file of files) {
      try {
        const info = inspect(await readAsBytes(file));
        findings.push({ file, ...info });
      } catch (e) {
        findings.push({ file, error: e.message });
      }
    }
    const dirty = findings.filter((f) => f.error || f.removable.length);
    if (opts.json) {
      console.log(JSON.stringify({ command, dirty: dirty.length, findings }, null, 2));
    } else if (!opts.quiet) {
      for (const f of dirty) {
        if (f.error) { console.log(`${f.file}: ${f.error}`); continue; }
        const labels = f.removable.map((r) => r.label).join(', ');
        console.log(`${f.file}: ${labels}${f.gps ? `  ⚠ GPS ${f.gps.latitude},${f.gps.longitude}` : ''}`);
      }
      if (!dirty.length) console.log(`clean — ${findings.length} file(s) contain no removable metadata`);
      else console.log(`\n${dirty.length} of ${findings.length} file(s) carry metadata. Run: snapclean clean <files>`);
    }
    process.exitCode = dirty.length ? 1 : 0;
    return;
  }

  // report / inspect
  const reports = [];
  for (const file of files) {
    try {
      const info = inspect(await readAsBytes(file));
      reports.push({ file, ...info });
      if (!opts.json && !opts.quiet) printHuman(file, info, opts);
    } catch (e) {
      console.error(`snapclean: ${file}: ${e.message}`);
      reports.push({ file, error: e.message });
    }
  }
  if (opts.json) console.log(JSON.stringify({ command: 'report', reports }, null, 2));
}

main().catch((e) => {
  console.error(`snapclean: ${e.message}`);
  process.exit(1);
});
