import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { apply, merge, validate, validDate } from './public/model.js';
import { forward } from './lib/legacy.mjs';

const port = Number(process.env.PORT ?? 4173);
const host = process.env.HOST ?? '127.0.0.1';
const legacy = process.env.SOPRANO_SYNC === 'legacy';
const file = process.env.SOPRANO_DB ?? '.data/budgets.sqlite';
let db, read, write;
if (!legacy) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS budgets (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  read = db.prepare('SELECT data FROM budgets WHERE id = ?');
  write = db.prepare('INSERT INTO budgets VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
}
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ...['app', 'model', 'bank'].map(name => ['/' + name + '.js', [name + '.js', 'text/javascript; charset=utf-8']]),
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/site.webmanifest', ['site.webmanifest', 'application/manifest+json']],
  ...['apple-touch-icon', 'icon-192', 'icon-512'].map(name => ['/' + name + '.png', [name + '.png', 'image/png']])
]);
function changeData(current, change) {
  switch (change?.action) {
    case 'create': return current ?? validate(change);
    case 'join': return current && {
      entries: merge(current.entries, validate(change).entries),
      subscriptions: merge(current.subscriptions, validate(change).subscriptions)
    };
    case 'subscription_stop': if (!validDate(change.date) || typeof change.id !== 'string') throw new Error('invalid'); break;
    case 'delete': if (typeof change.id !== 'string') throw new Error('invalid'); break;
  }
  if (!current) return null;
  if (change?.action === 'import') validate({ entries: change.entries });
  if (change?.action === 'save') validate({ entries: [change.entry] });
  if (change?.action === 'subscription_add') validate({ entries: [], subscriptions: [change.rule] });
  return validate(apply(current, change));
}
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function api(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return send(res, 405, { error: 'method' });
  const authorization = req.headers.authorization;
  if (!/^Bearer [0-9a-f]{48}$/.test(authorization ?? '')) return send(res, 401, { error: 'code' });
  let body;
  if (req.method === 'POST') {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(res, 415, { error: 'content-type' });
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 2_000_000) return send(res, 413, { error: 'size' });
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (legacy) {
    const response = await forward(authorization, req.method, body);
    res.writeHead(response.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(await response.text());
  }
  const id = createHash('sha256').update(authorization.slice(7)).digest('hex');
  const get = () => JSON.parse(read.get(id)?.data ?? 'null');
  if (req.method === 'GET') {
    const current = get();
    return send(res, current ? 200 : 404, current ?? { error: 'missing' });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const updated = changeData(get(), JSON.parse(body));
    if (updated) write.run(id, JSON.stringify(updated));
    db.exec('COMMIT');
    return send(res, updated ? 200 : 404, updated ?? { error: 'missing' });
  } catch (error) {
    db.exec('ROLLBACK');
    if (error.code?.startsWith('SQLITE')) throw error;
    return send(res, 400, { error: 'invalid' });
  }
}
createServer(async (req, res) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/budget') return await api(req, res);
    const asset = files.get(path);
    if (!asset || !['GET', 'HEAD'].includes(req.method)) return send(res, 404, { error: 'missing' });
    const content = readFileSync(new URL('public/' + asset[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    if (!res.headersSent) send(res, 502, { error: 'unavailable' });
    else res.end();
  }
}).listen(port, host, () => console.log('Кошелёк Сопрано · http://' + host + ':' + port + ' · ' + (legacy ? 'существующее облако' : 'SQLite')));
