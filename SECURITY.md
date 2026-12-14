# Security Policy

snapclean is a privacy tool, so bugs that leak data matter.

## Supported versions

Only the latest release (currently `1.0.x`) receives fixes.

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Use GitHub's private reporting:
**Security → Report a vulnerability** on <https://github.com/mohamedkorsane/snapclean/security/advisories/new>.

You can expect an acknowledgement within a few days. Please include:

- the affected version (`snapclean --version`),
- a minimal sample file that reproduces the issue (never send a real private photo),
- what metadata survived cleaning or how the tool failed.

## Scope

In scope:
- metadata that remains after `clean` (GPS, EXIF, XMP, IPTC, PNG text, WebP EXIF),
- corruption or truncation of pixel data,
- the web app making network requests or executing injected content.

Out of scope:
- formats listed as unsupported (HEIC/HEIF, AVIF, GIF),
- metadata that was already absent before cleaning,
- denial of service through enormous crafted files (please report if it is easy to trigger).
