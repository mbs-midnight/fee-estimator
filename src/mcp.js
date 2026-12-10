// mcp.js -- the estimate_night MCP tool. Its input schema is built from the same
// parameter objects as /openapi.json (queryParameters), its description from
// sizing.md's guide (GUIDE_WHEN, guideQuestions), and it answers with answer(),
// the code behind GET /api/estimate. Served remotely at /mcp (api/mcp.js) and
// published at /mcp-tool.json for the stdio package (packages/mcp-stdio).
import { SITE, MODEL_VERSION, answer, defaults } from './estimate.js';
import { queryParameters } from './openapi.js';
import { GUIDE_WHEN, UNKNOWN_TYPE, guideQuestions } from './sizing.js';
import { createServer, argsToQuery } from '../packages/mcp-stdio/lib.js';

export const TOOL_NAME = 'estimate_night';

export function toolDescription(params, presets) {
  const qs = guideQuestions(params, presets).map((q, k) => `(${k + 1}) ${q.ask}${q.ask.endsWith(':') ? ` ${q.brief}` : ` (${q.brief})`}`).join('; ');
  return `${GUIDE_WHEN} Use this tool to answer it, rather than computing by hand: it runs the same code as ${SITE}/ and GET ${SITE}/api/estimate, on today's mainnet parameters, so every assistant gives the same answer. Ask the user first, in order, and where they don't know, use the default and say you did: ${qs}. ${UNKNOWN_TYPE} Then answer with recommendedNight and what sized it (sizedBy; a ${defaults(params).bufferPct}% buffer is on top), wallets × NIGHT UTXOs, what each transaction type is (feePerTransaction[].what), any notes and warnings, the nextSteps in order, and the pageUrl link; the full method and what the answer must include are at ${SITE}/sizing.md.`;
}

export function estimateNightTool(params, presets) {
  const properties = Object.fromEntries(queryParameters(params, presets).filter((p) => !p.deprecated).map((p) => [p.name, { description: p.description, ...p.schema }]));
  return {
    name: TOOL_NAME,
    title: 'Estimate the NIGHT to hold for sponsored DUST fees',
    description: toolDescription(params, presets),
    inputSchema: { type: 'object', properties, required: queryParameters(params, presets).filter((p) => p.required).map((p) => p.name), additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

// The tool's answer for a set of arguments: exactly GET /api/estimate's, commit
// included on the live site.
export function callTool(args, ctx) {
  const { status, body } = answer(argsToQuery(args), ctx);
  if (status !== 400 && process.env.VERCEL_GIT_COMMIT_SHA) body.commit = process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  return { status, body };
}

export function mcpServer(ctx) {
  const tool = estimateNightTool(ctx.params, ctx.presets);
  return createServer({ getTool: () => tool, call: (args) => callTool(args, ctx), version: MODEL_VERSION });
}
