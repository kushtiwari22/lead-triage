export const now = () => new Date().toISOString();
export async function trace(db, leadId, step, details) {
  await db.prepare('INSERT INTO audit (lead_id, step, details, at) VALUES (?, ?, ?, ?)').bind(leadId, step, JSON.stringify(details), now()).run();
}
export function decodeLead(row) {
  if (!row) return null;
  return { ...row, lead_id: row.id, extracted: JSON.parse(row.extracted), enrichment: JSON.parse(row.enrichment), extraction_ok: Boolean(row.extraction_ok) };
}
export async function getLead(db, id) { return decodeLead(await db.prepare('SELECT * FROM leads WHERE id = ?').bind(id).first()); }
export async function getSetting(db, key) { return (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first())?.value || ''; }
export async function setSetting(db, key, value) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}
export async function fingerprint(raw) {
  const bytes = new TextEncoder().encode(raw.replace(/\s+/g, ' ').trim());
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
}
export async function reserveSlot(db, key, interval) {
  const current = Date.now();
  const row = await db.prepare('INSERT INTO rate_slots (key, next_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET next_at = MAX(rate_slots.next_at, ?) + ? RETURNING next_at').bind(key, current + interval, current, interval).first();
  return Math.max(0, row.next_at - interval - current);
}
export async function checkRate(db, request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const key = 'http:' + await fingerprint(ip);
  const delay = await reserveSlot(db, key, 700);
  if (delay > 2000) { const e = new Error('Too many requests. Please wait a moment.'); e.status = 429; throw e; }
}
