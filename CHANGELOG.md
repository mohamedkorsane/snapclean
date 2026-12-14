# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-14

### Added
- Byte-level metadata removal for **JPEG** (EXIF, XMP, Extended XMP, IPTC, comments, APPn), **PNG** (`tEXt`, `iTXt`, `zTXt`, `eXIf`, `tIME`) and **WebP** (`EXIF`, `XMP `) with no re-encoding.
- EXIF/TIFF parser that extracts GPS coordinates (with altitude and date), camera make/model, lens, timestamps, software, serial numbers and descriptions.
- Orientation-aware cleaning: a minimal EXIF block with only the Orientation tag is written when the original relied on it (`--strip-orientation` opts out).
- CLI with `report`, `clean` and `check` commands, directory recursion, `--json`, safe-by-default output (`--in-place` requires `--yes`), and a CI-friendly exit code.
- Offline browser app (GitHub Pages, installable PWA) with drag-and-drop, clipboard paste, GPS warning with map link, and per-file download.
- Library API: `inspect`, `clean`, `sniffFormat`, `parseTiff`, `buildOrientationSegment`.
- 15 tests using Node's built-in test runner (no dev dependencies), including synthetic JPEG/PNG/WebP fixtures with GPS and orientation and end-to-end CLI checks.
- GitHub Actions CI across Node 20/22/24, web-demo sync check, and an npm pack smoke test.

[1.0.0]: https://github.com/mohamedkorsane/snapclean/releases/tag/v1.0.0
