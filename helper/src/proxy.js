// Passes requests and WebSockets from a signed-in guest to Jellyfin.
import http from 'node:http';

export const COOKIE = 'ww_guest';
const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function upstreamHeaders(req) {
  const h = { ...req.headers };
  for (const k of Object.keys(h)) {
    if (HOP.includes(k) || k === 'forwarded' || k.startsWith('x-forwarded-') || k.startsWith('tailscale-')) delete h[k];
  }
  const cookies = (h.cookie ?? '').split(/;\s*/).filter((c) => c && !c.startsWith(`${COOKIE}=`));
  if (cookies.length) h.cookie = cookies.join('; ');
  else delete h.cookie;
  return h;
}

const target = (jellyfinUrl, req, headers) => {
  const { hostname, port } = new URL(jellyfinUrl);
  return { hostname, port, method: req.method, path: req.url, headers };
};

export function proxyRequest(jellyfinUrl, guest, req, res) {
  const up = http.request(target(jellyfinUrl, req, upstreamHeaders(req)));
  const forget = guest.track(() => { up.destroy(); res.destroy(); });
  res.on('close', () => { forget(); up.destroy(); });
  up.on('response', (r) => {
    const headers = { ...r.headers };
    for (const k of HOP) delete headers[k];
    res.writeHead(r.statusCode, headers);
    r.on('error', () => res.destroy());
    r.pipe(res);
  });
  up.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502, { 'content-type': 'text/plain' }).end('Jellyfin is not answering');
  });
  req.on('error', () => up.destroy());
  req.pipe(up);
}

export function refuseUpgrade(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function proxyUpgrade(jellyfinUrl, guest, req, socket, head) {
  const headers = { ...upstreamHeaders(req), connection: 'Upgrade', upgrade: 'websocket' };
  const up = http.request({ ...target(jellyfinUrl, req, headers), agent: false });
  let upSocket;
  const forget = guest.track(() => { up.destroy(); upSocket?.destroy(); socket.destroy(); });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => { forget(); up.destroy(); upSocket?.destroy(); });
  up.on('upgrade', (r, s, upHead) => {
    upSocket = s;
    s.on('error', () => s.destroy());
    s.on('close', () => socket.destroy());
    if (socket.destroyed) return s.destroy();
    s.setNoDelay(true);
    socket.setNoDelay(true);
    let reply = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let i = 0; i < r.rawHeaders.length; i += 2) reply += `${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}\r\n`;
    socket.write(`${reply}\r\n`);
    if (upHead.length) socket.write(upHead);
    if (head.length) s.write(head);
    s.pipe(socket);
    socket.pipe(s);
  });
  up.on('response', (r) => { r.resume(); refuseUpgrade(socket, r.statusCode, 'Refused'); });
  up.on('error', () => refuseUpgrade(socket, 502, 'Bad Gateway'));
  up.end();
}
