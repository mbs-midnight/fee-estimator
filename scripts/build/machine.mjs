// machine.mjs -- the machine-readable files the build publishes: /sizing.md,
// /llms.txt, /openapi.json, /mcp-tool.json, /params.json, /presets.json. Used by postbuild.mjs and by the tests,
// so the tests read exactly what gets deployed.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sizingMarkdown, llmsTxt } from '../../src/sizing.js';
import { openapiSpec } from '../../src/openapi.js';
import { estimateNightTool } from '../../src/mcp.js';

export const GUIDE_HEADING = '## Answering this question (for AI assistants)';

export function writeMachineFiles(root, outDir) {
  const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
  const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
  const md = sizingMarkdown(params, presets);
  // The guide for AI assistants must be the first section, right under the title.
  const firstSection = md.split('\n').find((l) => l.startsWith('## '));
  if (firstSection !== GUIDE_HEADING) throw new Error(`sizing.md must start with "${GUIDE_HEADING}", starts with "${firstSection}"`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'params.json'), JSON.stringify(params, null, 2) + '\n');
  writeFileSync(join(outDir, 'presets.json'), JSON.stringify(presets, null, 2) + '\n');
  writeFileSync(join(outDir, 'sizing.md'), md);
  writeFileSync(join(outDir, 'llms.txt'), llmsTxt(params, presets));
  writeFileSync(join(outDir, 'mcp-tool.json'), JSON.stringify(estimateNightTool(params, presets), null, 2) + '\n');
  writeFileSync(join(outDir, 'openapi.json'), JSON.stringify(openapiSpec(params, presets), null, 2) + '\n');
}
