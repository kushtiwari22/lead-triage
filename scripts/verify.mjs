// Syntax check the browser code and run the meaningful backend tests.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
for (const args of [['--check','web/app.js'], ['--test',...readdirSync('tests').filter(x=>x.endsWith('.test.js')).map(x=>'tests/'+x)]]) {
  const result = spawnSync(process.execPath,args,{stdio:'inherit'}); if (result.status !== 0) process.exit(result.status || 1);
}
