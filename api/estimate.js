// GET /api/estimate -- the estimator's answer as JSON. Same code as the page:
// parseQuery/estimate in src/estimate.js call budget() in src/model.js, on the
// same params.json and presets.json the page is built with. No auth.
import { createRequire } from 'node:module';
import { parseQuery, estimate, API_VERSION } from '../src/estimate.js';

const require = createRequire(import.meta.url);
const params = require('../src/params.json');
const presets = require('../src/presets.json');

export function respond(url) {
  const query = new URL(url, 'https://local.invalid').searchParams;
  const { inputs, errors, notes } = parseQuery(query, { params, presets });
  if (errors.length) return { status: 400, body: { ok: false, errors, apiVersion: API_VERSION, docs: 'https://night-fee-estimator.vercel.app/sizing.md' } };
  const body = estimate(inputs, { params, presets });
  body.notes = notes;
  if (process.env.VERCEL_GIT_COMMIT_SHA) body.commit = process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  return { status: body.ok ? 200 : 422, body };
}

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('Allow', 'GET, OPTIONS'); return res.end(); }
  const { status, body } = respond(req.url);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body, null, 2));
}
