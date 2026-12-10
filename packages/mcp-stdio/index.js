#!/usr/bin/env node
// night-estimator-mcp -- the NIGHT Estimator as a local (stdio) MCP server. Its
// one tool, estimate_night, calls the public API (GET /api/estimate); the tool's
// definition comes from the site's /mcp-tool.json, so it always matches the API.
// Set NIGHT_ESTIMATOR_URL to use another deployment.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync } from 'node:fs';
import { createServer, argsToQuery, SITE } from './lib.js';

const base = (process.env.NIGHT_ESTIMATOR_URL || SITE).replace(/\/+$/, '');
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const headers = { 'User-Agent': `night-estimator-mcp/${version}`, Accept: 'application/json' };

let tool;
async function getTool() {
  if (!tool) {
    const r = await fetch(`${base}/mcp-tool.json`, { headers });
    if (!r.ok) throw new Error(`${base}/mcp-tool.json: HTTP ${r.status}`);
    tool = await r.json();
  }
  return tool;
}

async function call(args) {
  const q = argsToQuery(args).toString();
  const r = await fetch(`${base}/api/estimate${q ? `?${q}` : ''}`, { headers });
  return { status: r.status, body: await r.json() };
}

await createServer({ getTool, call, version }).connect(new StdioServerTransport());
