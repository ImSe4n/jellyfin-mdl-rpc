import test from 'node:test';
import assert from 'node:assert/strict';
import { stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { start, DEVICE } from './harness.js';
import { TokenStore } from '../src/tokens.js';

const quiet = { listen: false };
const dev = (i) => `device-number-${String(i).padStart(4, '0')}`;

test('no party while the host is in no group', async (t) => {
  const h = await start(t, quiet);
  h.jf.groups = [{ GroupId: 'x', GroupName: 'x', Participants: ['someone'] }];
  await h.party.poll();
  assert.equal(h.party.current, null);
});

test('finds the group whose participants include the host', async (t) => {
  const h = await start(t, quiet);
  await h.startParty('group-1');
  assert.equal(h.party.current.groupId, 'group-1');
  assert.match(h.party.current.code, /^[A-Za-z0-9_-]{22}$/);
});

test('keeps one link per group and makes a new one for the next group', async (t) => {
  const h = await start(t, quiet);
  const a = await h.startParty('group-1');
  await h.party.poll();
  assert.equal(h.party.current.code, a);
  assert.notEqual(await h.startParty('group-2'), a);
});

test('signs in again when its own token stops working', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  h.jf.tokens.clear();
  await h.party.poll();
  assert.equal(h.party.current.code, code);
});

test('a rejected guest password is not retried every poll', async (t) => {
  const h = await start(t, quiet);
  h.jellyfin.guestPassword = 'wrong';
  for (let i = 0; i < 5; i++) await h.party.poll();
  assert.equal(h.jf.logins.length, 1);
  h.clock.t += 61_000;
  await h.party.poll();
  assert.equal(h.jf.logins.length, 2);
});

test('shows the title the host is playing', async (t) => {
  const h = await start(t, quiet);
  h.jf.sessions = [
    { UserName: 'other', NowPlayingItem: { Name: 'Secret' } },
    { UserName: 'ImSe4n', NowPlayingItem: { Name: 'Pilot', SeriesName: 'Show', ParentIndexNumber: 1, IndexNumber: 2 } },
  ];
  await h.startParty();
  assert.equal(h.party.current.title, 'Show S1E2: Pilot');
});

test('a title lookup failure does not stop the party', async (t) => {
  const h = await start(t, quiet);
  h.jellyfin.apiKey = 'bad';
  await h.startParty();
  assert.equal(h.party.current.title, null);
});

test('a guest signs in with the device ID the page made', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest, ...info } = await h.party.join(code, DEVICE);
  assert.equal(h.jf.tokens.get(guest.token), DEVICE);
  assert.equal(h.jf.logins.at(-1).Client, 'Jellyfin Web');
  assert.deepEqual(info, { serverId: 'server-1', serverName: 'fakejelly', userId: 'guest-id', groupId: 'group-1' });
});

test('the sixth guest is refused, even when all join at once', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const r = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((i) => h.party.join(code, dev(i))));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 5);
  assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'full');
  assert.equal(h.party.guestCount, 5);
});

test('a failed sign-in gives its place back', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  h.jellyfin.guestPassword = 'wrong';
  await assert.rejects(h.party.join(code, DEVICE), { code: 'signin' });
  assert.equal(h.party.guestCount, 0);
});

test('joining again from the same browser replaces the old sign-in', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const a = await h.party.join(code, dev(1));
  const b = await h.party.join(code, dev(2), a.guest.cookie);
  assert.equal(h.party.guestCount, 1);
  assert.equal(h.party.guest(a.guest.cookie), null);
  assert.ok(h.party.guest(b.guest.cookie));
  assert.ok(h.jf.logouts.includes(a.guest.token));
});

test('an old link cannot be joined', async (t) => {
  const h = await start(t, quiet);
  const old = await h.startParty('group-1');
  await h.startParty('group-2');
  await assert.rejects(h.party.join(old, DEVICE), { code: 'over' });
});

test('guests are signed out when the group ends', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const a = await h.party.join(code, dev(1));
  const b = await h.party.join(code, dev(2));
  h.jf.groups = [];
  await h.party.poll();
  assert.equal(h.party.current, null);
  assert.equal(h.party.guest(a.guest.cookie), null);
  assert.deepEqual(h.jf.logouts.sort(), [a.guest.token, b.guest.token].sort());
});

test('a guest whose sign-in finishes after the group ended is signed out', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  h.jf.beforeLogin = async () => { h.jf.beforeLogin = null; h.jf.groups = []; await h.party.poll(); };
  await assert.rejects(h.party.join(code, DEVICE), { code: 'over' });
  assert.equal(h.jf.logouts.length, 1);
  assert.equal(h.party.guestCount, 0);
});

test('a sign-out that fails is retried until it works', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest } = await h.party.join(code, DEVICE);
  h.jf.failLogout = true;
  h.jf.groups = [];
  await h.party.poll();
  assert.ok(h.jf.tokens.has(guest.token));
  h.jf.failLogout = false;
  await h.party.poll();
  assert.ok(!h.jf.tokens.has(guest.token));
});

test('guests left over from a crash are signed out at the next start', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest } = await h.party.join(code, DEVICE);
  const file = join(h.dir, 'tokens.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const next = new TokenStore({ file, jellyfin: h.jellyfin, log: h.log });
  await next.load();
  await next.sweep();
  assert.ok(h.jf.logouts.includes(guest.token));
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), []);
});

test('a short Jellyfin hiccup keeps the party, a long one ends it', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  h.jf.failList = true;
  h.clock.t += 5_000;
  await h.party.poll();
  assert.equal(h.party.current.code, code);
  h.clock.t += 30_000;
  await h.party.poll();
  assert.equal(h.party.current, null);
});

test('a closed tab frees its place after two minutes', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest } = await h.party.join(code, DEVICE);
  h.clock.t += 119_000;
  await h.party.poll();
  assert.equal(h.party.guestCount, 1);
  h.clock.t += 2_000;
  await h.party.poll();
  assert.equal(h.party.guestCount, 0);
  assert.ok(h.jf.logouts.includes(guest.token));
});

test('stopping the helper signs everyone out', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest } = await h.party.join(code, DEVICE);
  await h.party.end();
  assert.ok(h.jf.logouts.includes(guest.token));
});

test('nothing secret is logged', async (t) => {
  const h = await start(t, quiet);
  const code = await h.startParty();
  const { guest } = await h.party.join(code, DEVICE);
  h.jf.failLogout = true;
  await h.party.end();
  const out = h.logs.join('\n');
  assert.ok(out.length > 0);
  for (const s of [code, guest.token, guest.cookie, 'test-password', 'test-api-key']) assert.ok(!out.includes(s));
});
