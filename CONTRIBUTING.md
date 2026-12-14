# Contributing to snapclean

Thanks for helping make photo sharing a little more private!

## Setup

```bash
git clone https://github.com/mohamedkorsane/snapclean.git
cd snapclean
node --test            # 15 tests, no install step needed (Node >= 20)
```

There are **no dependencies and no build step**. `src/snapclean.js` runs as-is in Node and the browser.

## Project layout

```
src/snapclean.js      library (parser, inspect, clean) — shared by CLI and web app
bin/snapclean.js      CLI
docs/                 GitHub Pages app (index.html + a copy of src/snapclean.js)
test/                 node:test suite with synthetic JPEG/PNG/WebP fixtures
scripts/              repo maintenance helpers
```

After editing `src/snapclean.js`, run `npm run sync-web` to copy it to `docs/snapclean.js`; CI fails if the two drift apart.

## Adding support for a new format (e.g. HEIC/AVIF)

1. Open an issue first so we can agree on the approach.
2. Add a fixture builder in `test/snapclean.test.js` that creates a minimal valid file with metadata.
3. Add `parse`/`clean` branches and make sure `inspect(clean(file)).removable.length === 0`.
4. Update the README tables.

## Ground rules

- Keep it dependency-free unless there is a very strong reason.
- Never overwrite or drop pixel data. If a format can't be parsed safely, throw instead of guessing.
- Every behaviour change needs a test.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Good first issues

Look for the [`good first issue`](https://github.com/mohamedkorsane/snapclean/labels/good%20first%20issue) label. Ideas that don't need deep format knowledge:

- add a `--version`/`--help` translation or more CLI examples,
- improve the Arabic translation in `README.ar.md`,
- add tests for malformed/truncated files (the cleaner must never corrupt or crash),
- add a screenshot/GIF of the web app to the docs.

## Commit messages

Short imperative subject (`add WebP XMP test`), optional body explaining the *why*.
