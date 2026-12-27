// The public side: the join page, and a gate in front of Jellyfin. Listens on localhost only.
import http from 'node:http';
import { COOKIE, proxyRequest, proxyUpgrade, refuseUpgrade } from './proxy.js';
import { isBlocked, isSocketPath } from './rules.js';
import { joinPage, overPage } from './page.js';

const MAX_BODY = 1024;
const JOINS_PER_MINUTE = 10;
const JOIN_STATUS = { over: 410, full: 409, signin: 502 };

const cookieOf = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? '')?.[1];

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, {
    'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', ...headers,
  });
  res.end(body);
}
const json = (res, status, value, headers) => send(res, status, 'application/json', JSON.stringify(value), headers);
const notFound = (res) => send(res, 404, 'text/plain', 'Not found');

async function readDeviceId(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return null;
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size <= MAX_BODY) chunks.push(c); // keep draining so the reply gets through
    else if (size > 64 * MAX_BODY) return null;
  }
  if (size > MAX_BODY) return null;
  try {
    const id = JSON.parse(Buffer.concat(chunks).toString())?.deviceId;
    return typeof id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function rateLimiter(limit, windowMs, now) {
  const hits = new Map();
  return (key) => {
    const t = now();
    for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
    const v = hits.get(key) ?? { start: t, n: 0 };
    hits.set(key, v);
    return ++v.n <= limit;
  };
}

export function createApp({ party, jellyfinUrl, now = Date.now, log }) {
  const allowJoin = rateLimiter(JOINS_PER_MINUTE, 60_000, now);
  // Tailscale sets X-Forwarded-For; the last entry is the one it added.
  const visitor = (req) => (req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() || req.socket.remoteAddress;

  async function join(req, res, code) {
    if (!allowJoin(visitor(req))) return json(res, 429, { error: 'slow' });
    const deviceId = await readDeviceId(req);
    if (!deviceId) return json(res, 400, { error: 'bad' });
    try {
      const { guest, ...info } = await party.join(code, deviceId, cookieOf(req));
      json(res, 200, { ...info, accessToken: guest.token }, {
        'set-cookie': `${COOKIE}=${guest.cookie}; HttpOnly; Secure; SameSite=Lax; Path=/`,
      });
    } catch (e) {
      if (!JOIN_STATUS[e.code]) throw e;
      json(res, JOIN_STATUS[e.code], { error: e.code });
    }
  }

  async function handle(req, res) {
    const watch = /^\/watch\/([A-Za-z0-9_-]{1,64})(?:\/(join|alive))?(?:\?.*)?$/.exec(req.url);
    if (watch) {
      const [, code, action] = watch;
      const active = party.current?.code === code;
      if (action === 'join' && req.method === 'POST') return join(req, res, code);
      if (action === 'alive' && req.method === 'GET') {
        return json(res, 200, { active, joined: active && Boolean(party.guest(cookieOf(req))) });
      }
      if (!action && (req.method === 'GET' || req.method === 'HEAD')) {
        const page = active ? joinPage({ code, title: party.current.title }) : overPage();
        return send(res, active ? 200 : 410, 'text/html; charset=utf-8', page.html, {
          'content-security-policy': page.csp,
        });
      }
      return notFound(res);
    }
    const guest = party.guest(cookieOf(req));
    if (!guest) return notFound(res);
    if (isBlocked(req.url)) return send(res, 403, 'text/plain', 'Not allowed for guests');
    proxyRequest(jellyfinUrl, guest, req, res);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`request failed: ${e.code ?? e.name}`);
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: 'internal' });
    });
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const guest = party.guest(cookieOf(req));
    if (!guest || !isSocketPath(req.url)) return refuseUpgrade(socket, 404, 'Not Found');
    proxyUpgrade(jellyfinUrl, guest, req, socket, head);
  });
  return server;
}
