import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { openDatabase, readLocalEnv } from './local-db.mjs';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const DB = await openDatabase('.local/leads.sqlite');
const source = await readFile('dist/server/index.js','utf8');
const { default: worker } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const port = Number(process.env.PORT) || 8787;
const server = http.createServer(async (req, res) => {
  try {
    const request = new Request('http://127.0.0.1:' + port + req.url, {method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method) ? {body:req,duplex:'half'} : {})});
    const response = await worker.fetch(request, {...readLocalEnv(),DB});
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch { res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Local server request failed.'})); }
});
server.listen(port,'127.0.0.1',() => console.log('LeadDesk local preview: http://127.0.0.1:' + port));
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,() => {server.close();DB.close();process.exit(0);});
