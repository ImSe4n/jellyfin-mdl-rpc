import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { start, DEVICE } from './harness.js';

const dev = (i) => `device-number-${String(i).padStart(4, '0')}`;
const joined = async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  const { cookie, json } = await h.join(code);
  h.jf.requests.length = 0;
  return { h, code, cookie, json };
};

test('without a cookie everything but the join page is a 404 and never reaches Jellyfin', async (t) => {
  const h = await start(t);
  await h.startParty();
  h.jf.requests.length = 0;
  for (const p of ['/', '/web/', '/web/index.html', '/System/Info/Public', '/Users/AuthenticateByName', '/watch', '/watch/', '/watch/../web/', '/socket']) {
    assert.equal((await h.req(p)).status, 404, p);
    assert.equal((await h.req(p, { cookie: 'made-up' })).status, 404, p);
  }
  assert.equal(h.jf.requests.length, 0);
});

test('with a cookie, method, path, query and body pass through', async (t) => {
  const { h, cookie } = await joined(t);
  const r = await h.req('/Items/1?x=a%20b', { method: 'POST', cookie, body: 'hello' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['x-from'], 'jellyfin');
  assert.equal(r.text, 'jellyfin:POST:/Items/1?x=a%20b:hello');
});

test('the helper cookie and forwarding headers are not passed to Jellyfin', async (t) => {
  const { h, cookie } = await joined(t);
  await h.req('/web/', { headers: { cookie: `a=1; ww_guest=${cookie}; b=2`, 'x-forwarded-for': '1.2.3.4' } });
  assert.equal(h.jf.requests[0].headers.cookie, 'a=1; b=2');
  assert.equal(h.jf.requests[0].headers['x-forwarded-for'], undefined);
});

test('WebSockets are refused without a cookie', async (t) => {
  const { h } = await joined(t);
  assert.equal((await h.ws('/socket?deviceId=x')).status, 404);
  assert.equal((await h.ws('/socket?deviceId=x', { cookie: 'made-up' })).status, 404);
  assert.equal(h.jf.requests.length, 0);
});

test('WebSockets work both ways with a cookie', async (t) => {
  const { h, cookie } = await joined(t);
  const { status, socket } = await h.ws('/socket?deviceId=x', { cookie });
  assert.equal(status, 101);
  assert.equal(h.jf.requests[0].url, '/socket?deviceId=x');
  socket.write('ping');
  assert.equal((await once(socket, 'data'))[0].toString(), 'ping');
  socket.destroy();
});

test('an upgrade cannot be used to reach other paths', async (t) => {
  const { h, cookie } = await joined(t);
  assert.equal((await h.ws('/Users/AuthenticateByName', { cookie })).status, 404);
  assert.equal(h.jf.requests.length, 0);
});

test('password, Quick Connect and account routes are blocked however they are spelled', async (t) => {
  const { h, cookie } = await joined(t);
  for (const p of [
    '/Users/AuthenticateByName', '/users/authenticatebyname', '/Users/AuthenticateByName/', '/Users/AuthenticateByName?x=1',
    '/Users/Authenticate%42yName', '/Users/Authenticate%2542yName', '/Users//AuthenticateByName', '/Users\\AuthenticateByName',
    '/emby/Users/AuthenticateByName', '/mediabrowser/Users/AuthenticateByName', '/web/../Users/AuthenticateByName',
    '/Users/abc/Authenticate', '/Users/AuthenticateWithQuickConnect',
    '/QuickConnect/Initiate', '/QuickConnect/Connect', '/QuickConnect/Authorize', '/quickconnect/enabled',
    '/Users/ForgotPassword', '/Users/ForgotPassword/Pin', '/Users/Password', '/Users/abc/Password', '/Startup/User',
    'http://elsewhere/Users/AuthenticateByName',
  ]) {
    for (const method of ['GET', 'POST']) assert.equal((await h.req(p, { method, cookie })).status, 403, `${method} ${p}`);
  }
  assert.equal(h.jf.requests.length, 0);
});

test('guests cannot list your other users', async (t) => {
  const { h, cookie } = await joined(t);
  for (const p of ['/Users', '/users/', '/Users?isHidden=false', '/emby/Users', '/Users/Public']) {
    assert.equal((await h.req(p, { cookie })).status, 403, p);
  }
  for (const p of ['/Users/Me', '/Users/guest-id', '/Users/guest-id/Items/Resume']) {
    assert.equal((await h.req(p, { cookie })).status, 200, p);
  }
  assert.equal(h.jf.requests.length, 3);
});

test('ordinary names that look similar are not blocked', async (t) => {
  const { h, cookie } = await joined(t);
  for (const p of ['/Items?searchTerm=password', '/Items/1/Images/Primary?tag=quickconnect', '/web/startup.chunk.js', '/Videos/1/a%20b%25.mkv']) {
    assert.equal((await h.req(p, { cookie })).status, 200, p);
  }
});

test('the join page shows what is playing, safely', async (t) => {
  const h = await start(t);
  h.jf.sessions = [{ UserName: 'ImSe4n', NowPlayingItem: { Name: '<script>alert(1)</script>' } }];
  const code = await h.startParty();
  const r = await h.req(`/watch/${code}`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!r.text.includes('<script>alert'));
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
});

test('opening the page does not use a place', async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  const before = h.jf.logins.length;
  await h.req(`/watch/${code}`);
  assert.equal(h.jf.logins.length, before);
  assert.equal(h.party.guestCount, 0);
});

test('joining returns the sign-in and a locked-down cookie', async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  const r = await h.join(code);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['accessToken', 'groupId', 'serverId', 'serverName', 'userId']);
  assert.ok(h.jf.tokens.has(r.json.accessToken));
  for (const a of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(r.setCookie.includes(a), a);
});

test('bad join requests are refused', async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  const post = (body, type = 'application/json') => h.req(`/watch/${code}/join`, { method: 'POST', body, headers: { 'content-type': type } });
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post(JSON.stringify({ deviceId: 'a", Token="x' }))).status, 400);
  assert.equal((await post(JSON.stringify({ deviceId: DEVICE }), 'text/plain')).status, 400);
  assert.equal((await post(JSON.stringify({ deviceId: DEVICE, pad: 'x'.repeat(5000) }))).status, 400);
  assert.equal((await h.req(`/watch/${code}/join`)).status, 404);
  assert.equal(h.party.guestCount, 0);
});

test('an expired link says the party is over', async (t) => {
  const h = await start(t);
  const old = await h.startParty('group-1');
  await h.startParty('group-2');
  const r = await h.req(`/watch/${old}`);
  assert.equal(r.status, 410);
  assert.ok(r.text.includes('This watch party is over'));
  const j = await h.join(old);
  assert.equal(j.status, 410);
  assert.equal(j.setCookie, undefined);
});

test('the sixth guest is told the party is full', async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  for (let i = 1; i <= 5; i++) assert.equal((await h.join(code, { deviceId: dev(i) })).status, 200);
  const r = await h.join(code, { deviceId: dev(6) });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'full');
});

test('joins are rate-limited per visitor', async (t) => {
  const h = await start(t);
  const code = await h.startParty();
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await h.join('wrong', { ip: '9.9.9.9' })).status);
  assert.deepEqual(statuses, [...Array(10).fill(410), 429]);
  assert.equal((await h.join(code, { ip: '8.8.8.8' })).status, 200);
  h.clock.t += 61_000;
  assert.equal((await h.join('wrong', { ip: '9.9.9.9' })).status, 410);
});

test('when the group ends, cookies stop working and open connections are cut', async (t) => {
  const { h, cookie, json } = await joined(t);
  const { socket } = await h.ws('/socket', { cookie });
  const closed = once(socket, 'close');
  const video = h.req('/endless', { cookie });
  while (!h.jf.requests.some((r) => r.url === '/endless')) await new Promise((r) => setTimeout(r, 5));
  h.jf.groups = [];
  await h.party.poll();
  await closed;
  await video;
  assert.equal((await h.req('/web/', { cookie })).status, 404);
  assert.equal((await h.ws('/socket', { cookie })).status, 404);
  assert.ok(h.jf.logouts.includes(json.accessToken));
});

test('an open WebSocket keeps the place', async (t) => {
  const { h, cookie } = await joined(t);
  const { socket } = await h.ws('/socket', { cookie });
  h.clock.t += 600_000;
  await h.party.poll();
  assert.equal(h.party.guestCount, 1);
  socket.destroy();
});

test('the page can ask whether the party is still on', async (t) => {
  const { h, code, cookie } = await joined(t);
  const alive = async (c) => JSON.parse((await h.req(`/watch/${code}/alive`, { cookie: c })).text);
  assert.deepEqual(await alive(cookie), { active: true, joined: true });
  assert.deepEqual(await alive(undefined), { active: true, joined: false });
  h.jf.groups = [];
  await h.party.poll();
  assert.deepEqual(await alive(cookie), { active: false, joined: false });
});

test('a Jellyfin that is down gives a 502, not a crash', async (t) => {
  const { h, cookie } = await joined(t);
  h.jf.close();
  assert.equal((await h.req('/web/', { cookie })).status, 502);
  assert.equal((await h.ws('/socket', { cookie })).status, 502);
});
