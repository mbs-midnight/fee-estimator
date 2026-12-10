// openapi.js -- /openapi.json (OpenAPI 3.1) for GET /api/estimate, generated at
// build time from the definitions sizing.md uses: apiParameters() for the query
// parameters, responseFields() for the response, readyMadeCalls() for the
// examples. A test checks the parameters against what parseQuery reads and the
// schemas against real responses.
import { SITE, API_VERSION, MODEL_VERSION, ALIASES, PRESET_ALIASES, apiParameters, answer } from './estimate.js';
import { responseFields, readyMadeCalls } from './sizing.js';

// Shared by the 200 and 422 answers; everything else in responseFields() is the
// 200's, except the fields marked "HTTP 422 only" or "HTTP 400 only".
const BASE = new Set(['ok', 'notes[]', 'nextSteps[]', 'inputs', 'parameters', 'modelVersion', 'apiVersion', 'pageUrl', 'method', 'commit']);
const IN_400 = new Set(['ok', 'errors[]', 'nextSteps[]', 'apiVersion', 'docs']);
// Numbers that are always finite. Every other computed number is null when it
// isn't (for example the runway with no burn).
const NEVER_NULL = new Set(['wallets.txInFlightAtPeak', 'wallets.walletCount', 'wallets.utxoCountPerWallet', 'wallets.utxoCount', 'constraints.bufferPct', 'feePerTransaction[].txPerDay']);
const OPTIONAL = new Set(['commit']); // only on the live site

const top = (path) => path.split(/[.[]/)[0] + (/^[^.[]+\[\]$/.test(path) ? '[]' : '');
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const only = (meaning) => /^HTTP (\d+) only/.exec(meaning)?.[1];

function leafSchema([path, unit, meaning], status) {
  const description = `${cap(meaning.replace(/^HTTP \d+ only: /, ''))}${/[.)]$/.test(meaning) ? '' : '.'} Unit: ${unit}.`;
  const s = { description, 'x-unit': unit };
  if (path === 'ok') return { ...s, const: status === 200 };
  if (unit === 'true/false') return { ...s, type: 'boolean' };
  if (unit === 'URL') return { ...s, type: 'string', format: 'uri' };
  if (unit === 'ISO 8601') return { ...s, type: 'string', format: 'date-time' };
  if (unit === 'text') return { ...s, type: 'string' };
  const nullable = path === 'inputs.peakDayTx' || (!BASE.has(top(path)) && !NEVER_NULL.has(path));
  return { ...s, type: nullable ? ['number', 'null'] : 'number' };
}

// A nested object schema from dotted paths ("a.b", "a[].c", "notes[]").
function objectSchema(fields, status) {
  const root = { type: 'object', properties: {}, required: [], additionalProperties: false };
  for (const f of fields) {
    const parts = f[0].split('.');
    let node = root;
    parts.forEach((part, i) => {
      const isArray = part.endsWith('[]'), key = part.replace(/\[\]$/, ''), last = i === parts.length - 1;
      if (!node.properties[key]) {
        if (!OPTIONAL.has(f[0])) node.required.push(key);
        const obj = () => ({ type: 'object', properties: {}, required: [], additionalProperties: false });
        node.properties[key] = last ? (isArray ? { type: 'array', items: leafSchema(f, status) } : leafSchema(f, status)) : isArray ? { type: 'array', items: obj() } : obj();
      }
      if (!last) node = isArray ? node.properties[key].items : node.properties[key];
    });
  }
  return root;
}

// The query parameters as OpenAPI parameter objects, the old names last and
// marked deprecated. The MCP tool's input schema is built from these too.
export function queryParameters(params, presets) {
  const parameters = apiParameters(params, presets).map((p) => ({
    name: p.name, in: 'query', required: !!p.required,
    description: `${cap(p.meaning)}.${p.name === 'tx' ? ` Types: ${presets.presets.map((x) => `\`${x.id}\` (${x.what})`).join('; ')}; ${Object.entries(PRESET_ALIASES).map(([o, n]) => `\`${o}\` is read as \`${n}\``).join(', ')}.` : ''} Unit: ${p.unit}. Default: ${p.default.replace(/`/g, '').replace(' (see below)', ' (see sizing.md)')}.`,
    ...(p.name === 'tx' ? { style: 'form', explode: true } : {}),
    schema: { ...p.schema, ...(p.defaultValue != null ? { default: p.defaultValue } : {}) },
    'x-unit': p.unit,
  }));
  const byName = Object.fromEntries(parameters.map((p) => [p.name, p]));
  for (const [old, now] of Object.entries(ALIASES)) {
    parameters.push({ name: old, in: 'query', required: false, deprecated: true, description: `Old name of \`${now}\` (API version 1), still read. Giving both is an error (400). Unit: ${byName[now]['x-unit']}.`, schema: byName[now].schema, 'x-unit': byName[now]['x-unit'] });
  }
  return parameters;
}

export function openapiSpec(params, presets) {
  const fields = responseFields(params, presets);
  const of = (status) => fields.filter(([path, , meaning]) => {
    const o = only(meaning);
    if (status === 400) return IN_400.has(top(path)) && (!o || o === '400') && path !== 'notes[]';
    if (o) return o === String(status);
    return status === 200 || BASE.has(top(path));
  });
  const calls = readyMadeCalls(params, presets);
  const strip = ({ commit, ...b }) => b; // eslint-disable-line no-unused-vars
  const examples = () => Object.fromEntries(calls.map((c) => [c.id, { summary: c.title, description: `GET ${c.url}`, value: strip(c.body) }]));
  const parameters = queryParameters(params, presets);
  const response = (status, description, schemaName) => ({
    description,
    content: { 'application/json': { schema: { $ref: `#/components/schemas/${schemaName}` }, examples: examples() } },
  });
  // One 400 and one 422, for the shapes.
  const shape = (path, summary) => {
    const url = `${SITE}${path}`, { body } = answer(new URL(url).searchParams, { params, presets });
    return { [summary.split(':')[0]]: { summary, description: `GET ${url}`, value: body } };
  };
  const bad = shape('/api/estimate?tx=nope:5&bufferPct=-1', 'unreadable: an unknown transaction type and a negative buffer');
  const inconsistent = shape('/api/estimate?tx=call_light:150&peakTxPerHour=300', 'inconsistent: a peak larger than the daily total');
  return {
    openapi: '3.1.0',
    info: {
      title: 'NIGHT Estimator API',
      version: API_VERSION,
      summary: 'How much NIGHT a DApp must hold so the DUST it generates pays its users\' fees on Midnight mainnet.',
      description: `The same code as the page at ${SITE}/. Read ${SITE}/sizing.md first: its first section says what to ask the developer, the defaults, and what an answer must include. Every numeric response field's name says its unit (Night, Dust, Tx, Seconds, Hours, Days, Pct, Count, PerFullBlock). Generated from mainnet parameters as of block ${params.height} (${params.timestamp}); model version ${MODEL_VERSION}.`,
      'x-model-version': MODEL_VERSION,
    },
    servers: [{ url: SITE }],
    externalDocs: { description: 'Sizing method, what to ask, and ready-made calls', url: `${SITE}/sizing.md` },
    paths: {
      '/api/estimate': {
        get: {
          operationId: 'estimateNight',
          summary: 'The NIGHT to hold to sponsor DUST fees for a transaction mix',
          description: 'Every parameter is optional. No auth, CORS open, cached 5 minutes. Unreadable inputs get 400 listing every problem; readable but inconsistent peak inputs get 422 with the reason.',
          parameters,
          responses: {
            200: response(200, 'The estimate. Each example is one of the ready-made calls in sizing.md, with today\'s answer.', 'Estimate'),
            400: { description: 'Unreadable inputs, every problem listed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/BadRequest' }, examples: bad } } },
            422: { description: 'Readable but inconsistent inputs (for example peaks that add up to more than the daily total), with the reason in `error`.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Inconsistent' }, examples: inconsistent } } },
          },
        },
      },
    },
    components: {
      schemas: {
        Estimate: { title: 'Estimate (200)', ...objectSchema(of(200), 200) },
        Inconsistent: { title: 'Inconsistent inputs (422)', ...objectSchema(of(422), 422) },
        BadRequest: { title: 'Unreadable inputs (400)', ...objectSchema(of(400), 400) },
      },
    },
  };
}
