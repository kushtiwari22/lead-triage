import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../scripts/local-db.mjs';
import { validateInput, validateExtracted, routeLead, groundExtraction, fallbackExtraction } from '../worker/validation.js';
import { parseCSV, createBatch, processBatch, csvCell } from '../worker/csv.js';
import { ingest, reviewLead, deliverWebhook, retryExtraction } from '../worker/pipeline.js';
import { fingerprint, getLead, setSetting, reserveSlot } from '../worker/store.js';
import { enrichLead, safeURL, publicFetch, isPublicIP } from '../worker/enrichment.js';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const originalFetch = globalThis.fetch;
const raw = 'Hi, I am Neha from Cloudflare (cloudflare.com). Need invoice automation ASAP, budget $8k. Contact neha@cloudflare.com';
const extracted = () => ({contact_name:'Neha',email:'neha@cloudflare.com',company_name:'Cloudflare',company_domain:'cloudflare.com',intent:'SALES',urgency:'HIGH',budget:'$8k',summary:'Invoice automation requested.',confidence_score:0.92,missing_fields:[]});
const verified = () => ({domain_valid:true,is_free_email:false,website_live:true,website_status_code:200,website_title:'Cloudflare',enrichment_errors:[]});
function mockNetwork({llm = extracted(), providerFail = false, mx = '10 mail.cloudflare.com.', webhookStatus = 200} = {}) {
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.groq.com') {
      if (providerFail) return new Response('{}',{status:429,headers:{'retry-after':'0'}});
      return Response.json({choices:[{message:{content:JSON.stringify(llm)}}]});
    }
    if (u.hostname === 'cloudflare-dns.com') {
      const type = u.searchParams.get('type');
      return Response.json({Status:0,Answer:type === 'MX' ? [{type:15,data:mx}] : type === 'A' ? [{type:1,data:'104.16.132.229'}] : []});
    }
    if (u.hostname === 'receiver.example.org') return new Response('ok',{status:webhookStatus});
    return new Response('<html><title>Cloudflare</title></html>',{status:200});
  };
}
async function fixture(options) { mockNetwork(options); return {DB:await openDatabase(),GROQ_API_KEY:'test-only',LLM_INTERVAL_MS:'3000'}; }

test.afterEach(() => { globalThis.fetch = originalFetch; });
test('rejects missing, blank, non-string and oversized raw input', () => {
  for (const body of [{},{raw_text:null},{raw_text:4},{raw_text:[]},{raw_text:''},{raw_text:'  '},{raw_text:'a'.repeat(12001)},{raw_text:'ok',source:'unknown'}]) assert.throws(()=>validateInput(body));
  assert.equal(validateInput({raw_text:' hello '}).raw_text,'hello');
});
test('strict extraction validation rejects missing keys, bad types and inconsistent missing_fields', () => {
  assert.equal(validateExtracted(extracted()).email,'neha@cloudflare.com');
  for (const change of [{confidence_score:2},{confidence_score:'0.9'},{email:null},{intent:'AUTO_QUALIFIED'},{company_domain:'http://localhost'},{additional:'bad'}]) assert.throws(()=>validateExtracted({...extracted(),...change}));
  const x = extracted();delete x.budget;assert.throws(()=>validateExtracted(x));
});
test('unsupported AI facts are cleared and cannot auto-qualify', () => {
  const x = groundExtraction(extracted(),'I need automation, contact someone@gmail.com');
  assert.equal(x.extracted.contact_name,null);assert.equal(x.extracted.email,null);assert.ok(x.extracted.confidence_score<0.75);
});
test('deterministic routing covers all rule branches and fallback priority', () => {
  assert.equal(routeLead(extracted(),verified(),true,raw).status,'AUTO_QUALIFIED');
  assert.equal(routeLead({...extracted(),intent:'PARTNERSHIP'},verified(),true,raw).status,'AUTO_QUALIFIED');
  for (const x of [{intent:'SUPPORT'},{confidence_score:0.74},{email:null}]) assert.equal(routeLead({...extracted(),...x},verified(),true,raw).status,'NEEDS_REVIEW');
  assert.equal(routeLead(extracted(),{...verified(),is_free_email:true},true,raw).status,'NEEDS_REVIEW');
  assert.equal(routeLead(extracted(),{...verified(),enrichment_errors:['timeout']},true,raw).status,'NEEDS_REVIEW');
  assert.equal(routeLead({...extracted(),intent:'SPAM'},verified(),true,raw).status,'REJECTED');
  assert.equal(routeLead({...extracted(),intent:'UNKNOWN'},verified(),true,raw).status,'REJECTED');
  assert.equal(routeLead(extracted(),verified(),true,'asdf').status,'REJECTED');
  assert.equal(routeLead(fallbackExtraction(raw),verified(),false,raw).status,'NEEDS_REVIEW');
});
test('CSV handles BOM, CRLF, quoted commas, quotes and multiline fields', () => {
  const rows = parseCSV('\uFEFFsource,raw_text,external_id\r\nemail,"Hello, ""team""\nNeed help",abc\r\nform,Need pricing,def');
  assert.equal(rows.length,2);assert.equal(rows[0].payload.raw_text,'Hello, "team"\nNeed help');assert.equal(rows[0].error,null);
});
test('CSV isolates malformed rows and rejects bad headers', () => {
  const rows = parseCSV('source,raw_text\nemail,Valid message\nform,\nbad,Need help\nemail,one,extra\nemail,"broken');
  assert.equal(rows[0].error,null);assert.ok(rows.slice(1).every(x=>x.error));
  for (const input of ['wrong,headers\na,b','source,raw_text,raw_text\na,b,c','source,raw_text']) assert.throws(()=>parseCSV(input));
});
test('spreadsheet export neutralizes formulas and escapes quotes', () => {
  assert.equal(csvCell('=1+1'),'"\'=1+1"');assert.equal(csvCell(' \t@SUM(1)'),'"\' \t@SUM(1)"');assert.equal(csvCell('A "B"'),'"A ""B"""');
});
test('public destination guard blocks local, private and reserved addresses', async () => {
  mockNetwork();
  for (const url of ['http://localhost','http://127.0.0.1','http://2130706433','http://[::1]','file:///etc/passwd','http://user:pass@cloudflare.com','https://cloudflare.com:9000']) await assert.rejects(()=>safeURL(url));
  for (const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.1.1','100.64.0.1','::1','::ffff:127.0.0.1','2001:db8::1','198.18.0.1']) assert.equal(isPublicIP(ip),false,ip);
  assert.equal(isPublicIP('104.16.132.229'),true);
  globalThis.fetch = async () => Response.json({Status:0,Answer:[{type:1,data:'10.1.1.1'}]});
  await assert.rejects(()=>safeURL('https://public-looking.com'),/blocked/);
});
test('redirects to unsafe hosts are rechecked and blocked', async () => {
  mockNetwork(); const base = globalThis.fetch;
  globalThis.fetch = async (url,opts) => new URL(url).hostname === 'cloudflare-dns.com' ? base(url,opts) : new Response(null,{status:302,headers:{location:'https://127.0.0.1/secret'}});
  await assert.rejects(()=>publicFetch('https://cloudflare.com'),/public/);
});
test('null MX does not pass email verification', async () => {
  mockNetwork({mx:'0 .'});const result = await enrichLead(extracted());
  assert.equal(result.domain_valid,false);assert.ok(result.enrichment_errors.some(x=>x.includes('null MX')));
});
test('DNS and website failures degrade without losing the lead', async () => {
  globalThis.fetch = async () => { throw new Error('network unavailable'); };
  const result = await enrichLead(extracted());assert.equal(result.domain_valid,false);assert.equal(result.website_live,false);assert.equal(result.enrichment_errors.length,2);
});
test('same message across channels produces one lead and no duplicate delivery', async () => {
  const env = await fixture();
  const a = await ingest(env,{raw_text:raw,source:'email'});
  const b = await ingest(env,{raw_text:raw,source:'dm',external_id:'second'});
  assert.equal(a.status,'AUTO_QUALIFIED');assert.equal(a.id,b.id);assert.equal(b.duplicate,true);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM leads').first()).n,1);
  assert.equal(a.webhook_state,'NOT_CONFIGURED');env.DB.close();
});
test('concurrent duplicate submissions are reserved atomically', async () => {
  const env = await fixture();
  const results = await Promise.all([ingest(env,{raw_text:raw}),ingest(env,{raw_text:raw})]);
  assert.equal(results[0].id,results[1].id);assert.equal(results.filter(x=>x.duplicate).length,1);env.DB.close();
});
test('malformed provider output retries then stores a reviewable fallback', async () => {
  const env = await fixture({llm:{bad:'schema'}});
  const lead = await ingest(env,{raw_text:raw});assert.equal(lead.status,'NEEDS_REVIEW');assert.equal(lead.extraction_ok,false);assert.equal(lead.extracted.email,'neha@cloudflare.com');
  const attempts = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE lead_id = ? AND step = 'extraction_attempt_failed'").bind(lead.id).first();
  assert.equal(attempts.n,2);env.DB.close();
});
test('review edits are persisted and approval triggers delivery; a second approval is blocked', async () => {
  const env = await fixture();env.GROQ_API_KEY='';
  const lead = await ingest(env,{raw_text:raw});assert.equal(lead.status,'NEEDS_REVIEW');
  await setSetting(env.DB,'webhook_url','https://receiver.example.org/hook');
  const approved = await reviewLead(env,lead.id,{action:'approve',extracted:extracted()});
  assert.equal(approved.status,'APPROVED');assert.equal(approved.webhook_state,'DELIVERED');
  await assert.rejects(()=>reviewLead(env,lead.id,{action:'approve',extracted:extracted()}),/no longer/);
  const retry = await deliverWebhook(env,lead.id);assert.equal(retry.webhook_attempts,1);env.DB.close();
});
test('failed outbound delivery can be retried without changing qualification', async () => {
  const env = await fixture({webhookStatus:500});await setSetting(env.DB,'webhook_url','https://receiver.example.org/hook');
  const lead = await ingest(env,{raw_text:raw});assert.equal(lead.webhook_state,'FAILED');assert.equal(lead.status,'AUTO_QUALIFIED');
  mockNetwork();const retry = await deliverWebhook(env,lead.id);assert.equal(retry.webhook_state,'DELIVERED');assert.equal(retry.webhook_attempts,2);env.DB.close();
});
test('batch processes valid rows and records failed and duplicate rows separately', async () => {
  const env = await fixture();env.GROQ_API_KEY='';
  let batch = await createBatch(env,{csv:'source,raw_text\nemail,"'+raw+'"\nform,\ndm,"'+raw+'"'});
  assert.equal(batch.rows[1].state,'FAILED');
  batch = await processBatch(env,batch.id);batch = await processBatch(env,batch.id);
  assert.equal(batch.completed,3);assert.deepEqual(batch.rows.map(x=>x.state),['DONE','FAILED','DUPLICATE']);env.DB.close();
});
test('shared rate limiter spaces calls and persists its reservations', async () => {
  const db = await openDatabase();assert.equal(await reserveSlot(db,'test',10000),0);assert.ok(await reserveSlot(db,'test',10000)>9000);db.close();
});
test('public ingest validates bad JSON/input and exposes no secret through settings', async () => {
  const env = await fixture();
  const source = readFileSync('dist/server/index.js','utf8');
  const {default:worker} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  const call = (body) => worker.fetch(new Request('https://app.example.org/api/ingest',{method:'POST',headers:{'Content-Type':'application/json'},body}),env);
  assert.equal((await call('{oops')).status,400);assert.equal((await call('{}')).status,400);
  const response = await worker.fetch(new Request('https://app.example.org/api/settings'),env);
  const data = await response.json();assert.equal(data.llm_configured,true);assert.equal(data.GROQ_API_KEY,undefined);
  assert.ok(!JSON.stringify(data).includes('test-only'));env.DB.close();
});
