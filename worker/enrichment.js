import { domainName } from './validation.js';
const FREE = new Set(['gmail.com','googlemail.com','yahoo.com','yahoo.co.in','ymail.com','outlook.com','hotmail.com','live.com','msn.com','aol.com','icloud.com','me.com','proton.me','protonmail.com','mail.com','gmx.com','gmx.de','zoho.com','yandex.com','rediffmail.com']);
export const emptyEnrichment = () => ({ domain_valid: false, is_free_email: false, website_live: false, website_status_code: null, website_title: null, enrichment_errors: [] });

export async function dnsQuery(domain, type) {
  let lastError;
  for (const base of ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve']) {
    try {
      const response = await fetch(base + '?name=' + encodeURIComponent(domain) + '&type=' + type, {
        headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(2000), redirect: 'manual',
      });
      if (!response.ok) throw new Error('DNS lookup HTTP ' + response.status);
      const json = await response.json();
      if (![0, 3].includes(json.Status)) throw new Error('DNS resolver status ' + json.Status);
      return (json.Answer || []).filter(x => x.type === ({A: 1, AAAA: 28, MX: 15}[type]));
    } catch (error) { lastError = error; }
  }
  throw new Error('Both live DNS resolvers failed: ' + lastError.message);
}
export function isPublicIP(ip) {
  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    return /^[23][0-9a-f]{3}:/.test(lower) && !/^2001:(0:|db8:|10:|20:)/.test(lower) && !lower.startsWith('2002:');
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  const [a,b,c] = p;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}
export async function safeURL(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a valid public HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.port || !domainName(url.hostname)) throw new Error('Only public domain URLs on standard HTTP/HTTPS ports are allowed.');
  const [a, aaaa] = await Promise.all([dnsQuery(url.hostname, 'A'), dnsQuery(url.hostname, 'AAAA')]);
  const records = [...a, ...aaaa];
  if (!records.length) throw new Error('The destination has no public address records.');
  if (records.some(x => !isPublicIP(x.data))) throw new Error('Private, loopback, reserved, or unsafe destination blocked.');
  return url;
}
// Validate every redirect, never let fetch follow one silently.
export async function publicFetch(value, options = {}, maxRedirects = 2) {
  let target = value;
  for (let n = 0; n <= maxRedirects; n++) {
    const url = await safeURL(target);
    const response = await fetch(url.toString(), { ...options, redirect: 'manual' });
    if (![301,302,303,307,308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || n === maxRedirects) throw new Error('Redirect limit reached or missing redirect URL.');
    const next = new URL(location, url);
    if (url.protocol === 'https:' && next.protocol !== 'https:') throw new Error('Insecure redirect blocked.');
    target = next.toString();
  }
}
async function readLimited(response, maxBytes = 65536) {
  if (!response.body) return '';
  const reader = response.body.getReader(); const parts = []; let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read(); if (done) break;
      const chunk = value.slice(0, maxBytes - total); parts.push(chunk); total += chunk.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  const output = new Uint8Array(total); let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return new TextDecoder().decode(output);
}
export async function enrichLead(extracted) {
  const result = emptyEnrichment();
  const emailDomain = domainName(extracted.email?.split('@')[1]);
  result.is_free_email = Boolean(emailDomain && FREE.has(emailDomain));
  const websiteDomain = domainName(extracted.company_domain) || (!result.is_free_email ? emailDomain : null);
  await Promise.all([
    (async () => {
      if (!emailDomain) { result.enrichment_errors.push('No valid email domain to verify.'); return; }
      try {
        const mx = await dnsQuery(emailDomain, 'MX');
        // RFC 7505 null MX explicitly says this domain accepts no mail.
        const nullMX = mx.some(x => /^0\s+\.$/.test(x.data.trim()));
        if (nullMX) { result.enrichment_errors.push('Email domain publishes a null MX (does not accept mail).'); return; }
        if (mx.some(x => /^\d+\s+[^.\s]/.test(x.data))) result.domain_valid = true;
        else {
          const [a, aaaa] = await Promise.all([dnsQuery(emailDomain, 'A'), dnsQuery(emailDomain, 'AAAA')]);
          result.domain_valid = [...a, ...aaaa].some(x => isPublicIP(x.data));
        }
        if (!result.domain_valid) result.enrichment_errors.push('Email domain has no usable MX or address records.');
      } catch (error) { result.enrichment_errors.push('Email DNS: ' + error.message); }
    })(),
    (async () => {
      if (!websiteDomain || FREE.has(websiteDomain)) return;
      try {
        const response = await publicFetch('https://' + websiteDomain, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'LeadDesk-Verification/1.0', Accept: 'text/html' } });
        result.website_status_code = response.status;
        result.website_live = response.status >= 200 && response.status < 400;
        const content = await readLimited(response);
        result.website_title = content.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 300) || null;
        if (!result.website_live) result.enrichment_errors.push('Company website HTTP ' + response.status);
      } catch (error) { result.enrichment_errors.push('Website: ' + (error.name === 'TimeoutError' ? 'timeout after 5 seconds.' : error.message)); }
    })(),
  ]);
  return result;
}
