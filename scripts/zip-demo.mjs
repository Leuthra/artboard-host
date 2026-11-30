// Builds examples/demo.zip from examples/demo so you can try the upload flow.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';

const root = new URL('../examples/demo/', import.meta.url).pathname;
const files = {};
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else files[relative(root, full)] = readFileSync(full);
  }
};
walk(root);
const out = new URL('../examples/demo.zip', import.meta.url).pathname;
writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`examples/demo.zip · ${Object.keys(files).length} files`);
