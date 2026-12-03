import { HttpError, validateInput } from './validation.js';
import { now } from './store.js';
import { ingest } from './pipeline.js';

// Handles quoted commas, escaped quotes and multiline fields.
export function parseCSV(text) {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'The CSV file is empty.');
  if (new TextEncoder().encode(text).length > 512000) throw new HttpError(413, 'CSV must be at most 500 KB.');
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const records = []; let fields = [], field = '', quoted = false, closed = false, error = null;
  function finish() {
    fields.push(field);
    if (fields.some(x => x.trim()) || error) records.push({ fields, error });
    fields = []; field = ''; closed = false; error = null;
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i+1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === ',') { fields.push(field); field = ''; closed = false; }
    else if (char === '\n') finish();
    else if (char === '"' && !field && !closed) quoted = true;
    else { if (closed || char === '"') error = 'Unexpected text or quote outside a quoted field.'; field += char; }
  }
  if (quoted) error = 'Unclosed quoted field; the rest of this record cannot be safely separated.';
  if (field || fields.length || error) finish();
  const header = records.shift();
  if (!header || header.error) throw new HttpError(400, 'The CSV header is malformed.');
  const headers = header.fields.map(x => x.trim().toLowerCase());
  if (!headers.includes('source') || !headers.includes('raw_text')) throw new HttpError(400, 'CSV headers must include source and raw_text; external_id is optional.');
  if (new Set(headers).size !== headers.length) throw new HttpError(400, 'Duplicate CSV headers are not allowed.');
  if (!records.length || records.length > 100) throw new HttpError(400, 'Upload between 1 and 100 lead rows per CSV.');
  return records.map((record, i) => {
    const payload = Object.fromEntries(headers.map((key, n) => [key, record.fields[n] ?? '']));
    let problem = record.error || (record.fields.length !== headers.length ? 'Column count does not match the header.' : null);
    if (!problem) { try { validateInput(payload); } catch (error) { problem = error.message; } }
    return { row_number: i + 2, payload, error: problem };
  });
}
export async function createBatch(env, body) {
  const records = parseCSV(body.csv); const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO batches (id, filename, created_at) VALUES (?, ?, ?)').bind(id, String(body.filename || 'upload.csv').slice(0, 120), now()),
    ...records.map(row => env.DB.prepare('INSERT INTO batch_rows (id, batch_id, row_number, payload, state, error) VALUES (?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), id, row.row_number, JSON.stringify(row.payload), row.error ? 'FAILED' : 'PENDING', row.error)),
  ]);
  return readBatch(env, id);
}
export async function readBatch(env, id) {
  const batch = await env.DB.prepare('SELECT * FROM batches WHERE id = ?').bind(id).first();
  if (!batch) throw new HttpError(404, 'Batch not found.');
  const { results } = await env.DB.prepare('SELECT id, row_number, state, lead_id, error, lock_until FROM batch_rows WHERE batch_id = ? ORDER BY row_number').bind(id).all();
  return { ...batch, rows: results, total: results.length, completed: results.filter(x => ['DONE','DUPLICATE','FAILED'].includes(x.state)).length };
}
export async function processBatch(env, id) {
  await readBatch(env, id);
  const busy = await env.DB.prepare("SELECT id FROM batch_rows WHERE batch_id = ? AND state = 'PROCESSING' AND lock_until >= ? LIMIT 1").bind(id, Date.now()).first();
  if (busy) return readBatch(env, id);
  const row = await env.DB.prepare("SELECT * FROM batch_rows WHERE batch_id = ? AND (state = 'PENDING' OR (state = 'PROCESSING' AND lock_until < ?)) ORDER BY row_number LIMIT 1").bind(id, Date.now()).first();
  if (!row) return readBatch(env, id);
  const claim = await env.DB.prepare("UPDATE batch_rows SET state = 'PROCESSING', lock_until = ? WHERE id = ? AND (state = 'PENDING' OR lock_until < ?)").bind(Date.now() + 150000, row.id, Date.now()).run();
  if (!claim.meta.changes) return readBatch(env, id);
  try {
    const lead = await ingest(env, JSON.parse(row.payload));
    if (lead.status === 'PROCESSING') await env.DB.prepare("UPDATE batch_rows SET state = 'PENDING', lock_until = 0, lead_id = ? WHERE id = ?").bind(lead.id, row.id).run();
    else await env.DB.prepare('UPDATE batch_rows SET state = ?, lead_id = ?, error = NULL, lock_until = 0 WHERE id = ?').bind(lead.duplicate ? 'DUPLICATE' : 'DONE', lead.id, row.id).run();
  } catch (error) {
    await env.DB.prepare("UPDATE batch_rows SET state = 'FAILED', error = ?, lock_until = 0 WHERE id = ?").bind(error.message, row.id).run();
  }
  return readBatch(env, id);
}
export function csvCell(value) {
  let text = value == null ? '' : String(value);
  if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
export function exportCSV(leads) {
  const headers = ['lead_id','source','external_id','status','contact_name','email','company_name','company_domain','intent','urgency','budget','summary','confidence_score','routing_reason','webhook_state','created_at','raw_text'];
  return '\uFEFF' + [headers.map(csvCell).join(','), ...leads.map(lead => headers.map(key => csvCell(lead.extracted[key] ?? lead[key])).join(','))].join('\r\n');
}
