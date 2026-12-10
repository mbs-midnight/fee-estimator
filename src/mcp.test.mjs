// The MCP server: remote (/mcp, streamable HTTP) and local (packages/mcp-stdio),
// both driven by a real MCP client against a local HTTP server that serves the
// same handlers Vercel runs. The tool's answer must equal /api/estimate's for the
// same inputs, and its input schema must be openapi.json's parameters.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import mcpHandler from '../api/mcp.js';
import estimateHandler, { respond } from '../api/estimate.js';
import { estimateNightTool, TOOL_NAME } from './mcp.js';
import { openapiSpec } from './openapi.js';
import { guideQuestions, GUIDE_WHEN, sizingMarkdown, llmsTxt } from './sizing.js';
import { MCP_URL, MCP_PACKAGE, MCP_README } from './estimate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const params = JSON.parse(readFileSync(join(root, 'src', 'params.json'), 'utf8'));
const presets = JSON.parse(readFileSync(join(root, 'src', 'presets.json'), 'utf8'));
const tool = JSON.parse(JSON.stringify(estimateNightTool(params, presets)));
const ids = presets.presets.map((p) => p.id);

// The URL a developer would write for the same inputs, built independently of
// the tool's own argsToQuery.
const urlFor = (args) => `/api/estimate?${Object.entries(args).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}=${encodeURIComponent(x)}`)).join('&')}`;

// Hand-picked cases (every status, fractions, aliases, regimes) and a seeded
// random sweep.
const CASES = [
  {}, { tx: ['call_light:200'] }, { tx: ['call_light:0'] },
  { tx: ['call_light:300', 'shielded_transfer_2:200'], peakTxPerHour: 600, peakHours: 3, peakCountPerDay: '1/14', peakDayTx: 5000 },
  { tx: ['call_heavy_state:5000'], peakTxPerHour: 2000, peakHours: 2, utxoCountPerWallet: 100000, priceMultiple: 3 },
  { tx: ['deploy:2', 'call_event:900'], regime: params.scenarios.at(-1).id },
  { tx: ['call_light:150'], peakTxPerHour: 300 }, // 422
  { tx: ['call_light:30'], peakCountPerDay: '1/14', peakDayTx: 5 }, // 422 with a note
  { tx: ['nope:5'] }, { bufferPct: -1 }, { regime: 'x' }, // 400
  ...ids.map((id) => ({ tx: [`${id}:100`], inflightSeconds: 5, bufferPct: 10 })),
];
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rnd() * a.length)];
for (let i = 0; i < 40; i++) {
  const args = { tx: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => `${pick(ids)}:${pick([1, 20, 150, 1000, 7500])}`) };
  if (rnd() < 0.5) args.peakTxPerHour = pick([10, 100, 400, 2500]);
  if (rnd() < 0.5) args.peakHours = pick([0.5, 1, 2, 4]);
  if (rnd() < 0.4) args.peakCountPerDay = pick([1, 2, '1/7', '1/14', 0.5]);
  if (rnd() < 0.2) args.peakDayTx = pick([100, 2000, 20000]);
  if (rnd() < 0.3) args.inflightSeconds = pick([5, 30, 120]);
  if (rnd() < 0.3) args.utxoCountPerWallet = pick([1, 4, 50]);
  if (rnd() < 0.3) args.bufferPct = pick([0, 10, 50]);
  if (rnd() < 0.3) args.priceMultiple = pick([1, 2, 5]);
  if (rnd() < 0.2) args.regime = pick(params.scenarios.map((s) => s.id));
  CASES.push(args);
}

let http, base;
before(async () => {
  const toolJson = JSON.stringify(tool);
  http = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/mcp') return mcpHandler(req, res);
    if (path === '/api/estimate') return estimateHandler(req, res);
    if (path === '/mcp-tool.json') { res.setHeader('Content-Type', 'application/json'); return res.end(toolJson); }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${http.address().port}`;
});
after(() => http.close());

async function connect(transport) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return client;
}

test('the tool\'s input schema is openapi.json\'s query parameters: same names, types, units, defaults', () => {
  const spec = openapiSpec(params, presets);
  const current = spec.paths['/api/estimate'].get.parameters.filter((p) => !p.deprecated);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), current.map((p) => p.name));
  for (const p of current) {
    assert.deepEqual(tool.inputSchema.properties[p.name], { description: p.description, ...p.schema }, p.name);
    assert.ok(p.description.includes(`Unit: ${p['x-unit']}.`));
  }
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.equal(tool.annotations.readOnlyHint, true);
});

test('the tool\'s description is one paragraph from sizing.md\'s guide: when to use it, what to ask first', () => {
  assert.ok(!tool.description.includes('\n'));
  assert.ok(tool.description.startsWith(GUIDE_WHEN));
  for (const q of guideQuestions(params, presets)) assert.ok(tool.description.includes(q.ask), q.ask);
  assert.match(tool.description, /sizing\.md/);
});

test('the sweep is made of valid tool inputs (bar the deliberate 400s)', () => {
  const validate = new Ajv2020({ strict: false }).compile(tool.inputSchema);
  const statuses = CASES.map((a) => respond(urlFor(a)).status);
  for (const [i, a] of CASES.entries()) if (statuses[i] !== 400) assert.ok(validate(a), `${JSON.stringify(a)}: ${JSON.stringify(validate.errors)}`);
  assert.ok(validate({ tx: ['deploy:1'] }) && !validate({ tx: ['nope:1'] }) && !validate({ txPerDay: 5 }));
  assert.deepEqual([...new Set(statuses)].sort(), [200, 400, 422]);
});

test('remote /mcp: the tool\'s answer equals /api/estimate\'s for the same inputs, across the sweep', async () => {
  const client = await connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools, [tool]);
    for (const args of CASES) {
      const api = respond(urlFor(args));
      const r = await client.callTool({ name: TOOL_NAME, arguments: args });
      assert.deepEqual(r.structuredContent, api.body, JSON.stringify(args));
      assert.deepEqual(JSON.parse(r.content[0].text), api.body);
      assert.equal(r.isError, api.status !== 200);
      if (api.body.pageUrl) assert.equal(r.content[1].text, `Open this estimate on the page: ${api.body.pageUrl}`);
    }
    await assert.rejects(client.callTool({ name: 'other', arguments: {} }), /Unknown tool/);
  } finally { await client.close(); }
});

test('remote /mcp is stateless and POST-only: GET answers 405, no session id is issued', async () => {
  const get = await fetch(`${base}/mcp`);
  assert.equal(get.status, 405);
  const init = await fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
  });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('mcp-session-id'), null);
  const body = await init.json();
  assert.equal(body.result.serverInfo.name, 'night-estimator');
  assert.deepEqual(body.result.capabilities, { tools: {} });
});

test('stdio package: same tool, same answers, through the public API', async () => {
  const client = await connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'packages', 'mcp-stdio', 'index.js')],
    env: { ...process.env, NIGHT_ESTIMATOR_URL: base }, stderr: 'pipe',
  }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools, [tool]);
    for (const args of CASES.slice(0, 25)) {
      const api = respond(urlFor(args));
      const r = await client.callTool({ name: TOOL_NAME, arguments: args });
      assert.deepEqual(r.structuredContent, api.body, JSON.stringify(args));
      assert.equal(r.isError, api.status !== 200);
    }
  } finally { await client.close(); }
});

test('sizing.md, llms.txt and the README link the MCP server and the package', () => {
  const md = sizingMarkdown(params, presets), llms = llmsTxt(params, presets);
  for (const doc of [md, llms]) for (const s of [MCP_URL, MCP_PACKAGE, MCP_README]) assert.ok(doc.includes(s), s);
  const readme = readFileSync(join(root, 'packages', 'mcp-stdio', 'README.md'), 'utf8');
  for (const s of ['Claude Desktop', 'Claude Code', 'Cursor', 'claude.ai', 'ChatGPT', MCP_URL, `npx -y ${MCP_PACKAGE}`]) assert.ok(readme.includes(s), s);
  const pkg = JSON.parse(readFileSync(join(root, 'packages', 'mcp-stdio', 'package.json'), 'utf8'));
  const server = JSON.parse(readFileSync(join(root, 'packages', 'mcp-stdio', 'server.json'), 'utf8'));
  assert.equal(pkg.name, MCP_PACKAGE);
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  assert.deepEqual(server.packages.map((p) => [p.registryType, p.identifier, p.version, p.transport.type]), [['npm', MCP_PACKAGE, pkg.version, 'stdio']]);
  assert.deepEqual(server.remotes, [{ type: 'streamable-http', url: MCP_URL }]);
  assert.ok(server.description.length <= 100);
});

test('tx is required, with no default, in the tool schema and in openapi.json', () => {
  assert.deepEqual(tool.inputSchema.required, ['tx']);
  assert.equal('default' in tool.inputSchema.properties.tx, false);
  const tx = openapiSpec(params, presets).paths['/api/estimate'].get.parameters.find((p) => p.name === 'tx');
  assert.equal(tx.required, true);
  assert.equal('default' in tx.schema, false);
  assert.doesNotMatch(tx.description, /call_typical:1000/);
  for (const [name, p] of Object.entries(tool.inputSchema.properties)) if (name !== 'tx') assert.ok('default' in p || name === 'peakDayTx', `${name} keeps its default`);
});

// A refused call: a tool error whose text tells the model to ask the user.
function assertAsksForTx(r) {
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.ok, false);
  const ask = /tx is required: ask the user which transaction types their app sends and how many of each per day/;
  assert.match(r.structuredContent.errors[0], ask);
  assert.match(r.content[1].text, ask);
}

test('tools/call without tx is refused, telling the model to ask the user (remote /mcp)', async () => {
  const client = await connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  try {
    for (const args of [{}, { peakTxPerHour: 300, bufferPct: 10 }, { tx: [] }]) {
      assertAsksForTx(await client.callTool({ name: TOOL_NAME, arguments: args }));
    }
    // Arguments left out entirely.
    assertAsksForTx(await client.callTool({ name: TOOL_NAME }));
  } finally { await client.close(); }
});

test('tools/call without tx is refused, telling the model to ask the user (stdio)', async () => {
  const client = await connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'packages', 'mcp-stdio', 'index.js')],
    env: { ...process.env, NIGHT_ESTIMATOR_URL: base }, stderr: 'pipe',
  }));
  try {
    assertAsksForTx(await client.callTool({ name: TOOL_NAME, arguments: {} }));
  } finally { await client.close(); }
});
