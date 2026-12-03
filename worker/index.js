import html from '../web/index.html';
import css from '../web/style.css';
import client from '../web/app.js';
import samples from '../examples/leads.csv';
import { HttpError, STATUSES, validateInput } from './validation.js';
import { checkRate, getLead, getSetting, setSetting, decodeLead } from './store.js';
import { ingest, reviewLead, retryExtraction, deliverWebhook } from './pipeline.js';
import { safeURL } from './enrichment.js';
import { createBatch, readBatch, processBatch, exportCSV } from './csv.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
async function readJSON(request, limit = 550000) {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new HttpError(415, 'Send Content-Type: application/json.');
  if (Number(request.headers.get('content-length')) > limit) throw new HttpError(413, 'Request body is too large.');
  const reader = request.body?.getReader(); if (!reader) throw new HttpError(400, 'Missing JSON body.');
  let count = 0; const decoder = new TextDecoder(); let text = '';
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    count += value.length;
    if (count > limit) { await reader.cancel(); throw new HttpError(413, 'Request body is too large.'); }
    text += decoder.decode(value, {stream: true});
  }
  let parsed;
  try { parsed = JSON.parse(text + decoder.decode()); } catch { throw new HttpError(400, 'Malformed JSON body.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Expected a JSON object.');
  return parsed;
}
function filterParams(url) {
  const status = url.searchParams.get('status') || '';
  if (status && !STATUSES.includes(status) && status !== 'PROCESSING') throw new HttpError(400, 'Unknown status filter.');
  return status;
}
async function route(request, env) {
  const url = new URL(request.url); const path = url.pathname; const method = request.method;
  if (method === 'GET' && path === '/') return new Response(html, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
  if (method === 'GET' && path === '/style.css') return new Response(css, {headers: {'Content-Type': 'text/css; charset=utf-8'}});
  if (method === 'GET' && path === '/app.js') return new Response(client, {headers: {'Content-Type': 'application/javascript; charset=utf-8'}});
  if (method === 'GET' && path === '/examples.csv') return new Response(samples, {headers: {'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sample-leads.csv"'}});
  if (method === 'GET' && path === '/favicon.ico') return new Response(null, {status: 204});
  if (method === 'OPTIONS') return new Response(null, {status: 204, headers: {'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type'}});
  if (!path.startsWith('/api/')) throw new HttpError(404, 'Page not found.');
  if (!env.DB) throw new HttpError(503, 'Database is not configured.');
  if (method === 'GET' && path === '/api/health') {
    await env.DB.prepare('SELECT id FROM leads LIMIT 1').first();
    return json({status: 'ok', database: 'connected', llm_configured: Boolean(env.GROQ_API_KEY), llm_model: env.GROQ_MODEL || 'openai/gpt-oss-20b'});
  }
  if (method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-origin writes are not allowed. Server-to-server webhooks do not need an Origin header.');
    if (path !== '/api/ingest') await checkRate(env.DB, request);
  }
  if (method === 'POST' && path === '/api/ingest') {
    const body = validateInput(await readJSON(request, 60000));
    await checkRate(env.DB, request);
    const lead = await ingest(env, body);
    return json(lead, lead.status === 'PROCESSING' ? 202 : lead.duplicate ? 200 : 201);
  }
  if (method === 'GET' && (path === '/api/leads' || path === '/api/export')) {
    const status = filterParams(url); const search = (url.searchParams.get('q') || '').slice(0, 100);
    const where = ' WHERE (? = \'\' OR status = ?) AND (? = \'\' OR raw_text LIKE ? OR extracted LIKE ?)';
    const params = [status, status, search, '%' + search + '%', '%' + search + '%'];
    if (path === '/api/export') {
      const { results } = await env.DB.prepare('SELECT * FROM leads' + where + ' ORDER BY created_at DESC LIMIT 5000').bind(...params).all();
      return new Response(exportCSV(results.map(decodeLead)), {headers: {'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="leads-' + (status || 'all').toLowerCase() + '.csv"'}});
    }
    const offset = Math.max(0, Math.min(100000, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0));
    const [{ results }, count, counts] = await Promise.all([
      env.DB.prepare('SELECT * FROM leads' + where + ' ORDER BY created_at DESC LIMIT 50 OFFSET ?').bind(...params, offset).all(),
      env.DB.prepare('SELECT COUNT(*) AS count FROM leads' + where).bind(...params).first(),
      env.DB.prepare('SELECT status, COUNT(*) AS count FROM leads GROUP BY status').all(),
    ]);
    return json({leads: results.map(decodeLead), total: count.count, counts: Object.fromEntries(counts.results.map(x => [x.status, x.count])), offset});
  }
  if (path === '/api/settings' && method === 'GET') return json({webhook_url: await getSetting(env.DB, 'webhook_url'), llm_configured: Boolean(env.GROQ_API_KEY), llm_model: env.GROQ_MODEL || 'openai/gpt-oss-20b'});
  if (path === '/api/settings' && method === 'POST') {
    const body = await readJSON(request, 5000);
    if (typeof body.webhook_url !== 'string' || body.webhook_url.length > 2000) throw new HttpError(400, 'webhook_url must be a string of at most 2,000 characters.');
    const value = body.webhook_url.trim();
    if (value) { try { await safeURL(value); } catch (error) { throw new HttpError(400, error.message); } }
    await setSetting(env.DB, 'webhook_url', value); return json({saved: true});
  }
  if (path === '/api/batches' && method === 'POST') return json(await createBatch(env, await readJSON(request)), 201);
  if (path === '/api/batches' && method === 'GET') {
    const {results} = await env.DB.prepare('SELECT * FROM batches ORDER BY created_at DESC LIMIT 20').all(); return json({batches: results});
  }
  const batchMatch = path.match(/^\/api\/batches\/([a-z0-9-]+)(\/process)?$/);
  if (batchMatch && method === (batchMatch[2] ? 'POST' : 'GET')) return json(await (batchMatch[2] ? processBatch(env, batchMatch[1]) : readBatch(env, batchMatch[1])));
  const match = path.match(/^\/api\/leads\/([a-z0-9-]+)(?:\/(review|retry-webhook|retry-extraction))?$/);
  if (match) {
    const [, id, action] = match;
    if (method === 'GET' && !action) {
      const lead = await getLead(env.DB, id); if (!lead) throw new HttpError(404, 'Lead not found.');
      const { results } = await env.DB.prepare('SELECT * FROM audit WHERE lead_id = ? ORDER BY id').bind(id).all();
      return json({...lead, trace: results.map(x => ({...x, details: JSON.parse(x.details)}))});
    }
    if (method === 'POST' && action === 'review') return json(await reviewLead(env, id, await readJSON(request, 15000)));
    if (method === 'POST' && action === 'retry-webhook') return json(await deliverWebhook(env, id));
    if (method === 'POST' && action === 'retry-extraction') return json(await retryExtraction(env, id));
  }
  throw new HttpError(404, 'Endpoint not found.');
}
export default {
  async fetch(request, env) {
    let response;
    try { response = await route(request, env); }
    catch (error) {
      if (!error.status) console.error('Request failed:', error.message);
      response = json({error: error.status ? error.message : 'An internal error occurred. Saved leads are preserved; please retry.'}, error.status || 500);
    }
    const headers = new Headers(response.headers);
    headers.set('X-Content-Type-Options','nosniff'); headers.set('Referrer-Policy','no-referrer');
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com");
    return new Response(response.body, {status: response.status, headers});
  },
};
