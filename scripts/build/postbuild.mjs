// postbuild.mjs -- after `vite build`: pre-render the page's first frame into
// dist/index.html, and write /llms.txt, /sizing.md, /params.json, /presets.json.
import { build } from 'vite';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { sizingMarkdown, llmsTxt } from '../../src/sizing.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = join(root, 'dist'), ssrOut = join(root, 'node_modules', '.ssr-build');

await build({ root, logLevel: 'warn', build: { ssr: 'src/entry-server.jsx', outDir: ssrOut, emptyOutDir: true } });
const { render } = await import(pathToFileURL(join(ssrOut, 'entry-server.js')).href);
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const marker = '<div id="root"></div>';
if (!html.includes(marker)) throw new Error('postbuild: empty #root not found in dist/index.html');
writeFileSync(join(dist, 'index.html'), html.replace(marker, `<div id="root">${render()}</div>`));
rmSync(ssrOut, { recursive: true, force: true });

const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
writeFileSync(join(dist, 'params.json'), JSON.stringify(params, null, 2) + '\n');
writeFileSync(join(dist, 'presets.json'), JSON.stringify(presets, null, 2) + '\n');
writeFileSync(join(dist, 'sizing.md'), sizingMarkdown(params, presets));
writeFileSync(join(dist, 'llms.txt'), llmsTxt(params));
console.log('postbuild: pre-rendered index.html; wrote llms.txt, sizing.md, params.json, presets.json');
