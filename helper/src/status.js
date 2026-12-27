// Status for the desktop app. Listens on the Tailscale address only.
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(s).digest();

export function createStatus({ party, secret, publicUrl }) {
  const wanted = digest(`Bearer ${secret}`);
  return http.createServer((req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), wanted)) return reply(401, { error: 'unauthorized' });
    if (req.method !== 'GET' || req.url !== '/status') return reply(404, { error: 'not found' });
    const p = party.current;
    reply(200, p
      ? { active: true, url: `${publicUrl}/watch/${p.code}`, guests: party.guestCount }
      : { active: false, url: null, guests: 0 });
  });
}
