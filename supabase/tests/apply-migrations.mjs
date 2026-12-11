import pg from 'pg'; import fs from 'fs'; import path from 'path';
const { Client } = pg;
const root = new Client({ host: 'localhost', port: 54329, user: 'postgres', database: 'postgres' });
await root.connect();
await root.query('drop database if exists veedea_test with (force)'); await root.query('create database veedea_test'); await root.end();
const c = new Client({ host: 'localhost', port: 54329, user: 'postgres', database: 'veedea_test' });
await c.connect();
await c.query(fs.readFileSync(new URL('./supabase-stubs.sql', import.meta.url), 'utf8'));
const dir = '' + new URL('../migrations', import.meta.url).pathname + '';
for (const f of fs.readdirSync(dir).sort()) {
  try { await c.query(fs.readFileSync(path.join(dir, f), 'utf8')); console.log('OK  ', f); }
  catch (e) { console.log('FAIL', f, '\n  ', e.message, e.position ? '(pos ' + e.position + ')' : '', e.where || ''); process.exit(1); }
}
await c.end();
