#!/usr/bin/env node
// The GitHub Pages demo must ship the same library as the CLI.
import { readFileSync } from 'node:fs';
const a = readFileSync(new URL('../src/snapclean.js', import.meta.url));
const b = readFileSync(new URL('../docs/snapclean.js', import.meta.url));
if (!a.equals(b)) {
  console.error('docs/snapclean.js is out of date. Run: npm run sync-web');
  process.exit(1);
}
console.log('docs/snapclean.js is in sync with src/snapclean.js');
