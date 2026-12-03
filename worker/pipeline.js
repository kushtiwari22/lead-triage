import { validateInput, routeLead, fallbackExtraction, HttpError, validateExtracted } from './validation.js';
import { fingerprint, getLead, getSetting, now, trace } from './store.js';
import { extractLead } from './extraction.js';
import { enrichLead, emptyEnrichment, publicFetch } from './enrichment.js';

export async function deliverWebhook(env, id) {
  let lead = await getLead(env.DB, id);
  if (!lead || !['AUTO_QUALIFIED','APPROVED'].includes(lead.status)) throw new HttpError(409, 'Only qualified or approved leads can be delivered.');
  if (lead.webhook_state === 'DELIVERED') return lead;
  const destination = await getSetting(env.DB, 'webhook_url');
  if (!destination) {
    await env.DB.prepare("UPDATE leads SET webhook_state = 'NOT_CONFIGURED' WHERE id = ?").bind(id).run();
    await trace(env.DB, id, 'webhook_skipped', { reason: 'No destination configured. Save a destination, then retry.' });
    return getLead(env.DB, id);
  }
  const claim = await env.DB.prepare("UPDATE leads SET webhook_lock_until = ?, webhook_state = 'SENDING', webhook_attempts = webhook_attempts + 1 WHERE id = ? AND webhook_lock_until < ? AND webhook_state != 'DELIVERED'").bind(Date.now() + 30000, id, Date.now()).run();
  if (!claim.meta.changes) throw new HttpError(409, 'A webhook delivery is already running.');
  let state = 'FAILED';
  try {
    const payload = { event: 'lead.qualified', idempotency_key: 'lead:' + id, ...lead };
    delete payload.fingerprint; delete payload.webhook_lock_until; delete payload.processing_until;
    const url = new URL(destination);
    // Slack and Discord expect their native text envelopes.
    const body = url.hostname === 'discord.com' || url.hostname === 'discordapp.com' ? { content: JSON.stringify(payload).slice(0, 1900), allowed_mentions: { parse: [] } } : url.hostname === 'hooks.slack.com' ? { text: JSON.stringify(payload) } : payload;
    const response = await publicFetch(destination, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'lead:' + id }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }, 0);
    state = response.ok ? 'DELIVERED' : 'FAILED';
    await trace(env.DB, id, 'webhook_delivery', { status_code: response.status, success: response.ok, attempt: lead.webhook_attempts + 1, destination_host: url.hostname });
    await response.body?.cancel();
  } catch (error) {
    await trace(env.DB, id, 'webhook_delivery', { status_code: null, success: false, attempt: lead.webhook_attempts + 1, error: error.message });
  }
  await env.DB.prepare('UPDATE leads SET webhook_state = ?, webhook_lock_until = 0, updated_at = ? WHERE id = ?').bind(state, now(), id).run();
  return getLead(env.DB, id);
}

async function runPipeline(env, id, raw) {
  try {
    const extraction = await extractLead(env, id, raw);
    const enrichment = await enrichLead(extraction.extracted);
    await trace(env.DB, id, 'enrichment', enrichment);
    const routing = routeLead(extraction.extracted, enrichment, extraction.ok, raw);
    await env.DB.prepare('UPDATE leads SET extracted = ?, enrichment = ?, extraction_ok = ?, status = ?, routing_reason = ?, processing_until = 0, updated_at = ? WHERE id = ?').bind(JSON.stringify(extraction.extracted), JSON.stringify(enrichment), extraction.ok ? 1 : 0, routing.status, routing.routing_reason, now(), id).run();
    await trace(env.DB, id, 'routing', routing);
    if (routing.status === 'AUTO_QUALIFIED') await deliverWebhook(env, id);
  } catch (error) {
    await env.DB.prepare("UPDATE leads SET status = 'NEEDS_REVIEW', routing_reason = ?, processing_until = 0, updated_at = ? WHERE id = ?").bind('Pipeline interrupted. Original input is saved; retry extraction or review manually.', now(), id).run();
    await trace(env.DB, id, 'pipeline_error', { error: error.message });
  }
  return getLead(env.DB, id);
}
export async function ingest(env, body) {
  const input = validateInput(body);
  const digest = await fingerprint(input.raw_text);
  const id = crypto.randomUUID();
  const time = now();
  const insert = await env.DB.prepare('INSERT OR IGNORE INTO leads (id, fingerprint, source, raw_text, external_id, status, extracted, enrichment, routing_reason, extraction_ok, created_at, updated_at, processing_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, digest, input.source, input.raw_text, input.external_id, 'PROCESSING', JSON.stringify(fallbackExtraction(input.raw_text)), JSON.stringify(emptyEnrichment()), 'Pipeline is running.', 0, time, time, Date.now() + 120000).run();
  if (!insert.meta.changes) {
    const existing = await env.DB.prepare('SELECT id FROM leads WHERE fingerprint = ?').bind(digest).first();
    await trace(env.DB, existing.id, 'duplicate_received', { source: input.source, external_id: input.external_id });
    return { ...await getLead(env.DB, existing.id), duplicate: true };
  }
  await trace(env.DB, id, 'ingested', { source: input.source, external_id: input.external_id, raw_text: input.raw_text });
  return { ...await runPipeline(env, id, input.raw_text), duplicate: false };
}
export async function retryExtraction(env, id) {
  const claim = await env.DB.prepare("UPDATE leads SET status = 'PROCESSING', processing_until = ?, updated_at = ? WHERE id = ? AND (status = 'NEEDS_REVIEW' OR (status = 'PROCESSING' AND processing_until < ?))").bind(Date.now() + 120000, now(), id, Date.now()).run();
  if (!claim.meta.changes) throw new HttpError(409, 'Only a review lead or interrupted extraction can be retried.');
  const lead = await getLead(env.DB, id);
  await trace(env.DB, id, 'extraction_retried', { reason: 'Requested by reviewer.' });
  return runPipeline(env, id, lead.raw_text);
}
export async function reviewLead(env, id, body) {
  if (!['approve','reject'].includes(body.action)) throw new HttpError(400, 'action must be approve or reject.');
  const lead = await getLead(env.DB, id);
  if (!lead) throw new HttpError(404, 'Lead not found.');
  let edited;
  try { edited = validateExtracted(body.extracted); } catch (error) { throw new HttpError(400, error.message); }
  // An atomic state change prevents duplicate approval/webhook actions.
  const claim = await env.DB.prepare("UPDATE leads SET status = 'PROCESSING', processing_until = ? WHERE id = ? AND status = 'NEEDS_REVIEW'").bind(Date.now() + 30000, id).run();
  if (!claim.meta.changes) throw new HttpError(409, 'This lead is no longer awaiting review. Refresh it.');
  const enrichment = await enrichLead(edited);
  const status = body.action === 'approve' ? 'APPROVED' : 'REJECTED';
  const reason = body.action === 'approve' ? 'Manually approved after human review.' : 'Manually rejected after human review.';
  await env.DB.prepare('UPDATE leads SET status = ?, extracted = ?, enrichment = ?, routing_reason = ?, processing_until = 0, updated_at = ? WHERE id = ?').bind(status, JSON.stringify(edited), JSON.stringify(enrichment), reason, now(), id).run();
  await trace(env.DB, id, 'human_review', { action: body.action, before: lead.extracted, after: edited, enrichment, routing_reason: reason });
  if (status === 'APPROVED') return deliverWebhook(env, id);
  return getLead(env.DB, id);
}
