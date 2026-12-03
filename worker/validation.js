export const SOURCES = ['email', 'form', 'dm', 'transcript'];
export const STATUSES = ['AUTO_QUALIFIED', 'NEEDS_REVIEW', 'APPROVED', 'REJECTED'];
export const FIELDS = ['contact_name', 'email', 'company_name', 'company_domain', 'budget'];
export const INTENTS = ['SALES', 'PARTNERSHIP', 'SUPPORT', 'SPAM', 'UNKNOWN'];
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function validateInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
  if (typeof body.raw_text !== 'string' || !body.raw_text.trim()) throw new HttpError(400, 'raw_text must be a non-empty string.');
  if (body.raw_text.length > 12000) throw new HttpError(400, 'raw_text must be at most 12,000 characters.');
  const source = body.source ?? 'form';
  if (!SOURCES.includes(source)) throw new HttpError(400, 'source must be email, form, dm, or transcript.');
  if (body.external_id != null && (typeof body.external_id !== 'string' || body.external_id.length > 200)) throw new HttpError(400, 'external_id must be a string of at most 200 characters.');
  return { source, raw_text: body.raw_text.trim(), external_id: body.external_id || null };
}
export function domainName(value) {
  if (typeof value !== 'string') return null;
  const domain = value.toLowerCase().trim().replace(/\.$/, '');
  if (domain.length > 253 || !domain.includes('.') || !/^[a-z0-9.-]+$/.test(domain)) return null;
  if (domain.split('.').some(x => !x || x.length > 63 || x.startsWith('-') || x.endsWith('-'))) return null;
  if (/^\d+(\.\d+){3}$/.test(domain) || /\.(local|localhost|internal|test|invalid|example)$/.test(domain)) return null;
  return domain;
}
export function validateExtracted(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Extraction must be an object.');
  const expected = [...FIELDS, 'intent', 'urgency', 'summary', 'confidence_score', 'missing_fields'];
  if (Object.keys(value).some(x => !expected.includes(x))) throw new Error('Unexpected extraction keys.');
  const out = {};
  for (const field of FIELDS) {
    const v = value[field];
    if (v !== null && (typeof v !== 'string' || !v.trim() || v.length > 500)) throw new Error('Invalid or missing ' + field + '.');
    out[field] = typeof v === 'string' ? v.trim() : null;
  }
  if (!INTENTS.includes(value.intent)) throw new Error('Invalid intent.');
  if (!['HIGH', 'MEDIUM', 'LOW'].includes(value.urgency)) throw new Error('Invalid urgency.');
  if (typeof value.summary !== 'string' || !value.summary.trim() || value.summary.length > 2000) throw new Error('Invalid summary.');
  if (typeof value.confidence_score !== 'number' || !Number.isFinite(value.confidence_score) || value.confidence_score < 0 || value.confidence_score > 1) throw new Error('Invalid confidence_score.');
  if (!Array.isArray(value.missing_fields) || value.missing_fields.some(x => !FIELDS.includes(x)) || new Set(value.missing_fields).size !== value.missing_fields.length) throw new Error('Invalid missing_fields.');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new Error('Invalid email.');
  if (out.company_domain && !domainName(out.company_domain)) throw new Error('Invalid company_domain.');
  const missing = FIELDS.filter(x => out[x] === null);
  if (missing.length !== value.missing_fields.length || missing.some(x => !value.missing_fields.includes(x))) throw new Error('missing_fields must list every null field.');
  return { ...out, intent: value.intent, urgency: value.urgency, summary: value.summary.trim(), confidence_score: value.confidence_score, missing_fields: missing };
}
export function fallbackExtraction(raw) {
  const email = raw.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0] || null;
  const base = Object.fromEntries(FIELDS.map(x => [x, null]));
  base.email = email;
  return { ...base, intent: 'UNKNOWN', urgency: 'LOW', budget: null, summary: 'AI extraction was unavailable. Review the original message.', confidence_score: 0, missing_fields: FIELDS.filter(x => base[x] === null) };
}
// Facts must be supported by the original message; email domains may be inferred.
export function groundExtraction(value, raw) {
  const normalized = raw.toLowerCase();
  const warnings = [];
  for (const field of ['email', 'contact_name', 'company_name', 'budget']) {
    if (value[field] && !normalized.includes(value[field].toLowerCase())) {
      warnings.push(field + ' was not found in the message and was cleared.');
      value[field] = null;
    }
  }
  if (value.company_domain && !normalized.includes(value.company_domain.toLowerCase()) && !value.email?.toLowerCase().endsWith('@' + value.company_domain.toLowerCase())) {
    warnings.push('Unsupported company_domain was cleared.'); value.company_domain = null;
  }
  value.missing_fields = FIELDS.filter(x => value[x] === null);
  if (warnings.length) value.confidence_score = Math.min(value.confidence_score, 0.74);
  return { extracted: value, warnings };
}
export function routeLead(extracted, enrichment, extractionOK, raw) {
  if (!extractionOK) return { status: 'NEEDS_REVIEW', routing_reason: 'AI extraction failed; a human must review the original message.' };
  if (extracted.intent === 'SPAM') return { status: 'REJECTED', routing_reason: 'The message was classified as spam.' };
  const words = raw.match(/[\p{L}\p{N}]+/gu) || [];
  if (words.length < 3 || extracted.intent === 'UNKNOWN') return { status: 'REJECTED', routing_reason: 'No actionable business request was identified.' };
  if (extracted.intent === 'SUPPORT') return { status: 'NEEDS_REVIEW', routing_reason: 'A support request requires a human response.' };
  if (extracted.confidence_score < 0.75) return { status: 'NEEDS_REVIEW', routing_reason: 'Extraction confidence is below 0.75.' };
  if (!extracted.email) return { status: 'NEEDS_REVIEW', routing_reason: 'A contact email is missing.' };
  if (enrichment.is_free_email) return { status: 'NEEDS_REVIEW', routing_reason: 'A personal email address needs human verification.' };
  if (enrichment.enrichment_errors.length) return { status: 'NEEDS_REVIEW', routing_reason: 'One or more live verification checks failed. Review the audit trace.' };
  if (['SALES', 'PARTNERSHIP'].includes(extracted.intent) && ((enrichment.domain_valid && !enrichment.is_free_email) || enrichment.website_live)) return { status: 'AUTO_QUALIFIED', routing_reason: 'Business intent, confidence >= 0.75, contact email, and live business verification passed.' };
  return { status: 'NEEDS_REVIEW', routing_reason: 'Business identity could not be verified.' };
}
