// postbuild.mjs -- after `vite build`: pre-render the page's first frame into
// dist/index.html, and write /llms.txt, /sizing.md, /openapi.json, /mcp-tool.json, /params.json, /presets.json.
import { build } from 'vite';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { writeMachineFiles } from './machine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = join(root, 'dist'), ssrOut = join(root, 'node_modules', '.ssr-build');

await build({ root, logLevel: 'warn', build: { ssr: 'src/entry-server.jsx', outDir: ssrOut, emptyOutDir: true } });
const { render } = await import(pathToFileURL(join(ssrOut, 'entry-server.js')).href);
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const marker = '<div id="root"></div>';
if (!html.includes(marker)) throw new Error('postbuild: empty #root not found in dist/index.html');
writeFileSync(join(dist, 'index.html'), html.replace(marker, `<div id="root">${render()}</div>`));
rmSync(ssrOut, { recursive: true, force: true });

writeMachineFiles(root, dist);
console.log('postbuild: pre-rendered index.html; wrote llms.txt, sizing.md, openapi.json, mcp-tool.json, params.json, presets.json');
