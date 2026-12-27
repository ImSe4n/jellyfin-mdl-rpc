import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createStatus } from '../src/status.js';

async function serve(t, party) {
  const s = createStatus({ party, secret: 's3cret-value', publicUrl: 'https://pi.example.ts.net' });
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => { s.closeAllConnections(); s.close(); });
  return (path = '/status', auth = 'Bearer s3cret-value', method = 'GET') =>
    fetch(`http://127.0.0.1:${s.address().port}${path}`, { method, headers: auth ? { authorization: auth } : {} });
}

test('an active party', async (t) => {
  const get = await serve(t, { current: { code: 'abc' }, guestCount: 1 });
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.deepEqual(await r.json(), { active: true, url: 'https://pi.example.ts.net/watch/abc', guests: 1 });
});

test('no party', async (t) => {
  const get = await serve(t, { current: null, guestCount: 0 });
  assert.deepEqual(await (await get()).json(), { active: false, url: null, guests: 0 });
});

test('a wrong or missing secret gets 401 and no details', async (t) => {
  const get = await serve(t, { current: { code: 'abc' }, guestCount: 1 });
  for (const a of [null, 'Bearer wrong', 'Bearer ', 's3cret-value', 'Basic s3cret-value', 'Bearer s3cret-value2']) {
    const r = await get('/status', a);
    assert.equal(r.status, 401, String(a));
    assert.ok(!(await r.text()).includes('abc'));
  }
});

test('anything else is a 404', async (t) => {
  const get = await serve(t, { current: null, guestCount: 0 });
  assert.equal((await get('/')).status, 404);
  assert.equal((await get('/status', undefined, 'POST')).status, 404);
});
