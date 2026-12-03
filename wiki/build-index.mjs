#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const pagesDir = path.resolve(import.meta.dirname, 'pages');
const outFile = path.resolve(import.meta.dirname, 'index.json');

const files = fs.readdirSync(pagesDir)
  .filter(name => /\.(wiki|wikitext)$/i.test(name))
  .sort((a, b) => a.localeCompare(b));

fs.writeFileSync(outFile, JSON.stringify(files, null, 2) + '\n');
console.log(`indexed ${files.length} pages -> ${path.relative(process.cwd(), outFile)}`);
