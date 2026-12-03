// Uses real Groq, DNS and HTTPS; never prints a secret.
import { openDatabase, readLocalEnv } from './local-db.mjs';
import { ingest } from '../worker/pipeline.js';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto=webcrypto;
const DB=await openDatabase(); const env={...readLocalEnv(),DB};
const examples=[
  "Hi, I'm Neha from Cloudflare (cloudflare.com). We need invoice automation ASAP, budget $8k. Contact neha@cloudflare.com",
  'hey do u guys build custom ai agents? we might need one for our clinic soon, let me know pricing. reach me at doc.rahul99@gmail.com',
  'BUY CHEAP FOLLOWERS NOW CLICK HERE!!!',
];
for(const raw_text of examples){
  const lead=await ingest(env,{source:'email',raw_text});
  console.log(JSON.stringify({status:lead.status,extraction_ok:lead.extraction_ok,intent:lead.extracted.intent,confidence:lead.extracted.confidence_score,enrichment:lead.enrichment}));
  if(!lead.extraction_ok){
    const {results}=await DB.prepare("SELECT details FROM audit WHERE lead_id=? AND step='extraction_attempt_failed'").bind(lead.id).all();
    console.log(JSON.stringify({errors:results.map(x=>JSON.parse(x.details).error)}));process.exitCode=1;
  }
}
DB.close();
