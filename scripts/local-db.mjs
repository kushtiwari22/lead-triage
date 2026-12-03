// Local-only D1 adapter. SQL.js is real SQLite compiled to WebAssembly.
// Production uses Cloudflare D1 directly; this file is never bundled.
import initSqlJs from 'sql.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
export async function openDatabase(filename = null) {
  const SQL = await initSqlJs();
  const sqlite = filename && existsSync(filename) ? new SQL.Database(readFileSync(filename)) : new SQL.Database();
  sqlite.run('PRAGMA foreign_keys = ON');
  let transaction = false;
  function save() { if (filename && !transaction) { mkdirSync(dirname(filename),{recursive:true}); writeFileSync(filename,sqlite.export()); } }
  const db = {
    prepare(sql) {
      let args = [];
      const statement = {
        bind(...values) { args = values; return statement; },
        execute() {
          const query = sqlite.prepare(sql); const results = [];
          try { query.bind(args); while (query.step()) results.push(query.getAsObject()); }
          finally { query.free(); }
          const changes = sqlite.getRowsModified();
          if (!/^\s*(SELECT|PRAGMA)/i.test(sql)) save();
          return {results, success:true, meta:{changes}};
        },
        async first(column) { const row = statement.execute().results[0] || null; return column && row ? row[column] : row; },
        async all() { return statement.execute(); },
        async run() { return statement.execute(); },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.run('BEGIN'); transaction = true;
      try { const output = statements.map(s => s.execute()); sqlite.run('COMMIT'); return output; }
      catch (error) { sqlite.run('ROLLBACK'); throw error; }
      finally { transaction = false; save(); }
    },
    close() { save(); sqlite.close(); },
  };
  sqlite.run('CREATE TABLE IF NOT EXISTS __local_migrations (name TEXT PRIMARY KEY)');
  for (const file of readdirSync('drizzle').filter(x => x.endsWith('.sql')).sort()) {
    const applied = await db.prepare('SELECT name FROM __local_migrations WHERE name = ?').bind(file).first();
    if (applied) continue;
    sqlite.run('BEGIN');
    try {
      sqlite.run(readFileSync('drizzle/' + file,'utf8'));
      sqlite.run('INSERT INTO __local_migrations (name) VALUES (?)',[file]); sqlite.run('COMMIT');
    } catch (error) { sqlite.run('ROLLBACK'); throw error; }
  }
  save(); return db;
}
export function readLocalEnv() {
  const vars = {};
  if (existsSync('.dev.vars')) for (const line of readFileSync('.dev.vars','utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/); if (match) vars[match[1]] = match[2].trim().replace(/^['"]|['"]$/g,'');
  }
  return vars;
}
