// A small stand-in for Jellyfin: real HTTP and real WebSocket handshakes, no media.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';

export const API_KEY = 'test-api-key';
export const GUEST = { name: 'watchguest', password: 'test-password' };

export async function startFakeJellyfin() {
  const f = {
    tokens: new Map(), // token -> deviceId
    logouts: [],
    logins: [],
    requests: [],
    groups: [],
    sessions: [],
    users: [{ Id: 'u0', Name: 'ImSe4n', Policy: {} }],
    failLogout: false,
    failList: false,
    failPolicy: false,
    beforeLogin: null,
    sockets: new Set(),
  };
  let n = 0;
  const authOf = (req) => {
    const h = req.headers.authorization ?? '';
    return Object.fromEntries([...h.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const auth = authOf(req);
    f.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const json = (code, v) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    const admin = auth.Token === API_KEY;
    const route = `${req.method} ${url.pathname}`;
    if (route === 'POST /Users/AuthenticateByName') {
      if (f.beforeLogin) await f.beforeLogin();
      const { Username, Pw } = JSON.parse(body);
      f.logins.push(auth);
      if (Username !== GUEST.name || Pw !== GUEST.password) return json(401, {});
      const token = `token-${++n}`;
      f.tokens.set(token, auth.DeviceId);
      return json(200, { AccessToken: token, ServerId: 'server-1', User: { Id: 'guest-id' } });
    }
    if (route === 'POST /Sessions/Logout') {
      if (f.failLogout) return json(500, {});
      if (!f.tokens.delete(auth.Token)) return json(401, {});
      f.logouts.push(auth.Token);
      res.writeHead(204);
      return res.end();
    }
    if (route === 'GET /SyncPlay/List') {
      if (f.failList) return json(500, {});
      return f.tokens.has(auth.Token) ? json(200, f.groups) : json(401, {});
    }
    if (route === 'GET /System/Info/Public') return json(200, { Id: 'server-1', ServerName: 'fakejelly' });
    if (route === 'GET /Sessions') return admin ? json(200, f.sessions) : json(401, {});
    if (route === 'GET /Users') return admin ? json(200, f.users) : json(401, {});
    if (route === 'GET /Library/VirtualFolders') {
      return admin
        ? json(200, [
            { Name: 'Shows', ItemId: 'lib-shows' },
            { Name: 'Movies', ItemId: 'lib-movies' },
            { Name: 'Private', ItemId: 'lib-private' },
          ])
        : json(401, {});
    }
    if (route === 'POST /Users/New') {
      if (!admin) return json(401, {});
      const { Name, Password } = JSON.parse(body);
      const u = {
        Id: `u${f.users.length}`,
        Name,
        password: Password,
        Policy: { AuthenticationProviderId: 'auth', PasswordResetProviderId: 'reset', EnableAllFolders: true },
      };
      f.users.push(u);
      return json(200, u);
    }
    const policy = /^POST \/Users\/(\w+)\/Policy$/.exec(route);
    if (policy) {
      if (f.failPolicy) return json(500, {});
      f.users.find((u) => u.Id === policy[1]).Policy = JSON.parse(body);
      res.writeHead(204);
      return res.end();
    }
    const del = /^DELETE \/Users\/(\w+)$/.exec(route);
    if (del) {
      f.users = f.users.filter((u) => u.Id !== del[1]);
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/endless') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      return res.write('start');
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'x-from': 'jellyfin' });
    res.end(`jellyfin:${req.method}:${req.url}:${body}`);
  });
  server.on('upgrade', (req, socket) => {
    f.requests.push({ method: 'UPGRADE', url: req.url, headers: req.headers, body: '' });
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    f.sockets.add(socket);
    socket.on('close', () => f.sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('data', (d) => socket.write(d)); // echo
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  f.url = `http://127.0.0.1:${server.address().port}`;
  f.host = (id = 'group-1') => {
    f.groups = [
      { GroupId: 'other', GroupName: 'Other', Participants: ['someone'] },
      { GroupId: id, GroupName: 'Movie night', Participants: ['ImSe4n'] },
    ];
  };
  f.close = () => {
    for (const s of f.sockets) s.destroy();
    server.closeAllConnections();
    server.close();
  };
  return f;
}
