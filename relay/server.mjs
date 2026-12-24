// PrintDrop relay: serves the upload page and holds encrypted blobs until the shop fetches them.
// It never sees plaintext or any private key. No dependencies.
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BLOB = 21 * 1024 * 1024;
const MAX_PENDING_PER_SHOP = 20;
const TTL_MS = 60 * 60 * 1000;
const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript'],
  '/crypto.js': ['crypto.js', 'text/javascript'],
};

const hash = (s) => createHash('sha256').update(s).digest();
const same = (token, hex) => timingSafeEqual(hash(token), Buffer.from(hex, 'hex'));

export function createRelay({ dataDir, adminToken = '', requireActivation = false, trustProxy = false }) {
  const jobsDir = join(dataDir, 'jobs');
  mkdirSync(jobsDir, { recursive: true });
  const shopsFile = join(dataDir, 'shops.json');
  const shops = existsSync(shopsFile) ? JSON.parse(readFileSync(shopsFile, 'utf8')) : {};
  const save = () => {
    writeFileSync(`${shopsFile}.tmp`, JSON.stringify(shops));
    renameSync(`${shopsFile}.tmp`, shopsFile);
  };

  const hits = new Map(); // ip -> { count, reset }
  function limited(ip, max) {
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || entry.reset < now) hits.set(ip, (entry = { count: 0, reset: now + 60_000 }));
    if (hits.size > 10_000) hits.clear();
    return ++entry.count > max;
  }

  const shopDir = (id) => join(jobsDir, id);
  function pending(id) {
    if (!existsSync(shopDir(id))) return [];
    return readdirSync(shopDir(id)).filter((name) => {
      const path = join(shopDir(id), name);
      if (Date.now() - statSync(path).mtimeMs < TTL_MS) return true;
      rmSync(path, { force: true });
      return false;
    });
  }

  function send(res, status, body, type = 'application/json') {
    res.writeHead(status, {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  }

  async function read(req, max) {
    if (Number(req.headers['content-length']) > max) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > max) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://relay');
      // The last X-Forwarded-For entry is the one added by our own proxy; earlier ones can be forged.
      const forwarded = trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
      const ip = forwarded || req.socket.remoteAddress;
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');

      if (req.method === 'GET' && PAGES[pathname]) {
        const [file, type] = PAGES[pathname];
        return send(res, 200, readFileSync(join(WEB, file)), type);
      }

      // A shop app registers itself and receives its own ID and secret token.
      if (req.method === 'POST' && pathname === '/api/shops') {
        if (limited(`register:${ip}`, 5)) return send(res, 429, { error: 'Too many requests' });
        const id = randomBytes(9).toString('base64url');
        const token = randomBytes(32).toString('base64url');
        shops[id] = { tokenHash: hash(token).toString('hex'), active: !requireActivation, createdAt: new Date().toISOString() };
        save();
        return send(res, 201, { id, token });
      }

      // Hosting plan switch, for whoever operates the relay (e.g. after payment).
      const admin = pathname.match(/^\/api\/admin\/shops\/([\w-]{12})$/);
      if (admin && req.method === 'POST') {
        if (!adminToken || !same(bearer, hash(adminToken).toString('hex'))) return send(res, 401, { error: 'Unauthorized' });
        if (!Object.hasOwn(shops, admin[1])) return send(res, 404, { error: 'Unknown shop' });
        const body = await read(req, 100);
        shops[admin[1]].active = JSON.parse(body.toString()).active === true;
        save();
        return send(res, 200, { active: shops[admin[1]].active });
      }

      const match = pathname.match(/^\/api\/shops\/([\w-]{12})\/jobs(?:\/([a-f0-9]{32}))?$/);
      if (!match || !Object.hasOwn(shops, match[1])) return send(res, 404, { error: 'Not found' });
      const [, shopId, jobId] = match;
      const shop = shops[shopId];

      // Customer upload: no login, but rate limited and capped.
      if (req.method === 'POST' && !jobId) {
        if (limited(`upload:${ip}`, 20)) return send(res, 429, { error: 'Too many uploads, try again shortly' });
        if (!shop.active) return send(res, 403, { error: 'Online uploads are not active for this shop' });
        if (pending(shopId).length >= MAX_PENDING_PER_SHOP) return send(res, 429, { error: 'The shop queue is full' });
        const body = await read(req, MAX_BLOB);
        if (!body) return send(res, 413, { error: 'File too large' });
        mkdirSync(shopDir(shopId), { recursive: true });
        writeFileSync(join(shopDir(shopId), randomBytes(16).toString('hex')), body);
        return send(res, 201, { ok: true });
      }

      // Everything below is the shop only.
      if (!same(bearer, shop.tokenHash)) return send(res, 401, { error: 'Unauthorized' });
      if (req.method === 'GET' && !jobId) return send(res, 200, { jobs: pending(shopId) });
      const path = jobId && join(shopDir(shopId), jobId);
      if (!path || !existsSync(path)) return send(res, 404, { error: 'Not found' });
      if (req.method === 'GET') return send(res, 200, readFileSync(path), 'application/octet-stream');
      if (req.method === 'DELETE') {
        rmSync(path);
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'Method not allowed' });
    } catch (error) {
      console.error(error.message);
      if (!res.headersSent) send(res, 400, { error: 'Bad request' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  createRelay({
    dataDir: process.env.DATA_DIR || './relay-data',
    adminToken: process.env.ADMIN_TOKEN,
    requireActivation: process.env.REQUIRE_ACTIVATION === '1',
    trustProxy: process.env.TRUST_PROXY === '1',
  }).listen(port, process.env.HOST || '127.0.0.1', () => console.log(`PrintDrop relay on port ${port}`));
}
