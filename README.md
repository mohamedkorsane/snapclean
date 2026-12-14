# snapclean

**Remove EXIF, GPS and hidden metadata from your photos — without re-compressing them.**

[![CI](https://github.com/mohamedkorsane/snapclean/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedkorsane/snapclean/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-146c43.svg)](LICENSE)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-146c43.svg)](#)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-informational.svg)](package.json)

**[▶ Open the web app](https://mohamedkorsane.github.io/snapclean/)** — works offline, nothing is uploaded.
**⌨ CLI** — `npx github:mohamedkorsane/snapclean clean photo.jpg`
**📚 Library** — one dependency-free ES module, works in browsers and Node.js.

<sub>اقرأ [النسخة العربية](README.ar.md)</sub>

---

## Why

A photo taken with your phone can secretly contain:

- the **exact GPS coordinates** of where you stood (often down to a few metres),
- your camera's **make, model and body serial number**,
- the **date and time down to the second**,
- software, lens serial, edit history (XMP), captions and author name (IPTC), PNG text chunks…

People post those photos every day. Deleting the location from a post's UI does **not** delete it from the file. Most "EXIF remover" websites upload your photos to a server — which is a strange way to protect your privacy.

snapclean does it **on your device**, at the byte level, so your pixels are not touched and nothing leaves your machine.

## What it removes

| Format | Removed | Kept |
| --- | --- | --- |
| **JPEG** | EXIF (GPS, camera, timestamps, serials…), XMP, Extended XMP, IPTC, comments, other APPn blocks | compressed pixel data, JFIF header, Adobe APP14 colour marker, ICC colour profile¹, Orientation tag² |
| **PNG** | `tEXt`, `iTXt`, `zTXt`, `eXIf`, `tIME` | `IHDR`, `IDAT`, `PLTE`, ICCP, gamma/sRGB and all other chunks |
| **WebP** | `EXIF`, `XMP ` | `VP8`/`VP8L`/`VP8X`/`ANIM`, ICCP, other chunks |

¹ `--strip-icc` removes the colour profile too. ² The orientation flag (a number 1–8, no personal data) is kept so portrait photos don't flip; `--strip-orientation` removes it.

## Try it in the browser

Open **<https://mohamedkorsane.github.io/snapclean/>**, drop photos in, and you'll immediately see what each file is hiding — including an OpenStreetMap link if it contains GPS coordinates — then download clean versions.

- Everything runs in the tab. After the page loads there are **zero network requests** (check the network tab).
- Works offline after the first visit (installable PWA).
- Multiple files, drag-and-drop, paste from clipboard.

## CLI

No install needed:

```bash
# 1. See what a photo is hiding (nothing is modified)
npx github:mohamedkorsane/snapclean report photo.jpg

# 2. Write cleaned copies to ./cleaned/ (originals are never touched)
npx github:mohamedkorsane/snapclean clean photo.jpg

# 3. Clean a whole folder recursively
npx github:mohamedkorsane/snapclean clean ~/DCIM/Camera -r -o ~/Pictures/clean

# 4. CI guard: exits 1 if any image in public/ still carries metadata
npx github:mohamedkorsane/snapclean check public/ -r
```

Example report:

```
IMG_20240501_120000.jpg  [JPEG]  4.82 MB
  removable: EXIF (camera, GPS, timestamps) (18.4 KB), XMP (3.1 KB)
  Camera: Apple iPhone 12
  Date taken: 2024:05:01 12:00:00
  Software: 17.4.1
  ⚠ location: https://www.openstreetmap.org/?mlat=36.7538&mlon=3.0588#map=15/36.7538/3.0588
```

Install globally from git:

```bash
npm install -g github:mohamedkorsane/snapclean
snapclean report photo.jpg
```

### Use it as a CI guard / pre-commit hook

```yaml
# .github/workflows/privacy.yml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with: { node-version: 24 }
- run: npx github:mohamedkorsane/snapclean check public/ -r
```

```bash
# .git/hooks/pre-commit
npx github:mohamedkorsane/snapclean check assets/ -r -q || {
  echo "Photos in assets/ still contain metadata. Run: npx github:mohamedkorsane/snapclean clean assets/ -o assets/"
  exit 1
}
```

### Command reference

```
snapclean report <file|dir...>     Show metadata (read-only)
snapclean clean  <file|dir...>     Write cleaned copies to ./cleaned/ by default
snapclean check  <file|dir...>     Exit 1 if metadata is found

  -o, --out <dir>        Output directory (clean, default: ./cleaned)
      --in-place         Overwrite originals (requires --yes)
      --yes              Confirm --in-place
      --suffix <text>    Suffix when writing next to inputs (default: .clean)
  -r, --recursive        Recurse into directories
      --strip-icc        Also remove ICC colour profiles
      --strip-orientation  Also remove the Orientation tag
      --json             Machine-readable output
  -q, --quiet            Only print errors
```

Exit codes: `0` success/clean, `1` metadata found or processing error, `2` usage error.

## Library

Zero dependencies, Web-standard `Uint8Array` in / `Uint8Array` out — the same file powers the web app and the CLI.

```js
import { inspect, clean } from 'snapclean'; // or './src/snapclean.js'

const bytes = new Uint8Array(await file.arrayBuffer());
const info = inspect(bytes);
console.log(info.gps, info.human, info.removable);

const { bytes: cleanBytes, removed, savedBytes } = clean(bytes, {
  stripICC: false,
  keepOrientation: true,
});
```

### API

| Function | Description |
| --- | --- |
| `inspect(bytes)` | Detects the format, parses EXIF/GPS/text chunks and lists removable blocks. Never throws on unknown input. |
| `clean(bytes, options?)` | Returns `{ format, bytes, removed, savedBytes, orientation }`. Throws on unsupported formats instead of guessing. |
| `sniffFormat(bytes)` | Returns `'jpeg' \| 'png' \| 'webp' \| 'gif' \| 'heic' \| 'avif' \| 'isobmff' \| null`. |
| `parseTiff(bytes)` | Low-level TIFF/EXIF parser used by `inspect`. |

## How it works

- **No re-encoding.** Images are parsed as container formats (JPEG segments, PNG chunks, RIFF chunks for WebP). Metadata blocks are dropped and the remaining bytes are copied verbatim — the compressed pixel data is byte-identical.
- **Orientation-aware.** If the EXIF block carried an Orientation value other than 1, snapclean replaces it with a minimal EXIF block containing *only* that number, so viewers still rotate the photo correctly. No other tag survives.
- **Safe by default.** `clean` never overwrites inputs unless you pass `--in-place --yes`. Unsupported formats fail loudly and are never rewritten.
- **Tested.** 15 tests build synthetic JPEG/PNG/WebP files with known EXIF, GPS and orientation values and verify byte-for-byte behaviour, plus end-to-end CLI tests. Run them with `node --test` (Node's built-in runner, no dev dependencies).

## Limitations & roadmap

- **HEIC/HEIF and AVIF are not supported yet.** Browsers cannot safely rewrite them and container parsing is more involved. Convert to JPEG first (iPhone: *Settings → Camera → Formats → Most Compatible*).
- GIF is recognised but not modified.
- XMP is removed as a whole block; there is no per-field editing (by design — you normally want all of it gone).
- Roadmap: HEIC/AVIF, `--strip-xmp-only` / keep-camera presets, a `pre-commit` hook package, GitHub Action wrapper, and a before/after gallery for the docs.
- Ideas and bug reports are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [`good first issue`](https://github.com/mohamedkorsane/snapclean/labels/good%20first%20issue) label.

## FAQ

**Is it really offline?** Yes. The web page has no backend and makes no requests after load. Save `docs/index.html` + `docs/snapclean.js` and open it from disk if you like.

**Does cleaning change quality or file size?** Quality: no. Size: it only shrinks by the size of the removed metadata blocks.

**Why keep the Orientation tag?** Without it, portrait photos taken on many phones display sideways. It's a single number (1–8), not personal data. Use `--strip-orientation` to drop it and accept the rotation.

**Does it strip metadata from my screenshot too?** Run `snapclean report` or open it in the web app — if there is no metadata, the file is reported as already clean and passed through unchanged.

**Can I use it to check a whole repository?** Yes: `snapclean check . -r` exits non-zero if any image still carries metadata, which makes it easy to wire into CI.

## License

[MIT](LICENSE) © mohamedkorsane — free for personal and commercial use. If snapclean helped you, a ⭐ helps others find it.
