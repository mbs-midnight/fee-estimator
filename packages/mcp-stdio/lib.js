// lib.js -- what the remote MCP endpoint (/mcp, api/mcp.js) and this stdio
// package share: the server wiring, how tool arguments become an /api/estimate
// query, and how an answer becomes a tool result. The tool definition itself
// (name, description, input schema) is built in the estimator's src/mcp.js and
// published at /mcp-tool.json.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';

export const SITE = 'https://night-fee-estimator.vercel.app';

// Tool arguments -> the query string /api/estimate reads: the same names, `tx`
// repeated once per entry, numbers and fractions ("1/7") as written.
export function argsToQuery(args = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(args)) {
    if (v == null) continue;
    if (Array.isArray(v)) for (const x of v) q.append(k, String(x));
    else q.set(k, String(v));
  }
  return q;
}

// An /api/estimate answer (status, JSON body) -> an MCP tool result: the JSON,
// then the page link. 400 and 422 are tool errors, so the model fixes its inputs.
export function toolResult(status, body) {
  const link = body.pageUrl ? `Open this estimate on the page: ${body.pageUrl}` : `${(body.errors ?? []).join(' ')} Parameters and defaults: ${body.docs ?? `${SITE}/sizing.md`}`.trim();
  return {
    content: [{ type: 'text', text: JSON.stringify(body, null, 2) }, { type: 'text', text: link }],
    structuredContent: body,
    isError: status !== 200,
  };
}

// A read-only MCP server with the one tool. getTool() returns its definition;
// call(args) returns { status, body } from /api/estimate or the same code.
export function createServer({ getTool, call, version }) {
  const server = new Server(
    { name: 'night-estimator', title: 'NIGHT Estimator', version, websiteUrl: SITE },
    { capabilities: { tools: {} }, instructions: `Sizes the NIGHT a DApp must hold so the DUST it generates pays its users' fees on Midnight mainnet. Method: ${SITE}/sizing.md` },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [await getTool()] }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = await getTool();
    if (req.params.name !== tool.name) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${req.params.name}`);
    const { status, body } = await call(req.params.arguments ?? {});
    return toolResult(status, body);
  });
  return server;
}
