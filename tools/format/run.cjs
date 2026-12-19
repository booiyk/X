const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');

const root = resolve(__dirname, '../..');
const mode = process.argv[2];
if (!['--write', '--check'].includes(mode)) throw new Error('Use --write or --check.');
const write = mode === '--write';
const files = [
  '*.{html,js,json,md}',
  '{api,lib,scripts,public,tests,tools}/**/*.{html,js,cjs,json}',
  'public/*.webmanifest',
  'docs/*.md',
  '.github/workflows/*.yml',
];
const cli = resolve(dirname(require.resolve('prettier/package.json')), 'bin/prettier.cjs');
const result = spawnSync(process.execPath, [cli, mode, ...files], {
  cwd: root,
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

// Keep CSP locked to the exact source. Do not relax its allowed sources.
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const configPath = resolve(root, 'vercel.json');
const config = readFileSync(configPath, 'utf8');
let updated = config;
for (const tag of ['script', 'style']) {
  const blocks = [...html.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g'))];
  if (blocks.length !== 1) throw new Error('Expected one inline ' + tag + ' block.');
  const hash = createHash('sha256').update(blocks[0][1]).digest('base64');
  const directive = new RegExp('(;? ?' + tag + "-src [^;\\n]*?)'sha256-[^']+'");
  if (!directive.test(updated)) throw new Error('Missing CSP hash for ' + tag + '.');
  updated = updated.replace(directive, (_, prefix) => prefix + "'sha256-" + hash + "'");
}
if (write && updated !== config) writeFileSync(configPath, updated);
if (!write && updated !== config) {
  console.error('CSP hashes do not match index.html. Run the write command and review the diff.');
  process.exitCode = 1;
}
