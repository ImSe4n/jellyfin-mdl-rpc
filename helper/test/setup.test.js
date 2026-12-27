import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeJellyfin, API_KEY } from './fake-jellyfin.js';
import { loadConfig } from '../src/config.js';
import { createGuest } from '../src/guest-account.js';

const base = { hostUser: 'ImSe4n', guestUser: 'watchguest', publicUrl: 'https://pi.example.ts.net/', statusHost: '100.100.100.100' };

async function dirWith(t, config = base, mode = 0o600) {
  const dir = await mkdtemp(join(tmpdir(), 'watch-helper-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'config.json'), JSON.stringify(config));
  for (const f of ['guest-password', 'status-secret', 'jellyfin-api-key']) await writeFile(join(dir, f), `${f}-value\n`, { mode });
  return dir;
}

test('config is read with defaults and trimmed secrets', async (t) => {
  const c = await loadConfig(await dirWith(t));
  assert.equal(c.jellyfinUrl, 'http://127.0.0.1:8096');
  assert.equal(c.listenPort, 8097);
  assert.equal(c.statusPort, 8098);
  assert.equal(c.publicUrl, 'https://pi.example.ts.net');
  assert.equal(c.statusSecret, 'status-secret-value');
});

test('secrets other people can read are refused', async (t) => {
  await assert.rejects(loadConfig(await dirWith(t, base, 0o644)), /chmod 600/);
});

test('the status address must be a Tailscale one', async (t) => {
  for (const statusHost of ['0.0.0.0', '10.0.0.5', '100.128.0.1', undefined]) {
    await assert.rejects(loadConfig(await dirWith(t, { ...base, statusHost })), /statusHost/);
  }
});

const setup = async (t) => {
  const jf = await startFakeJellyfin();
  const dir = await mkdtemp(join(tmpdir(), 'watch-helper-test-'));
  t.after(async () => { jf.close(); await rm(dir, { recursive: true, force: true }); });
  const passwordFile = join(dir, 'guest-password');
  return { jf, passwordFile, run: () => createGuest({ url: jf.url, apiKey: API_KEY, name: 'watchguest', libraries: ['Shows', 'Movies'], passwordFile }) };
};

test('the guest account is hidden, limited and join-only', async (t) => {
  const { jf, passwordFile, run } = await setup(t);
  await run();
  const u = jf.users.find((x) => x.Name === 'watchguest');
  const want = {
    IsHidden: true, IsAdministrator: false, SyncPlayAccess: 'JoinGroups',
    EnableAllFolders: false, EnabledFolders: ['lib-shows', 'lib-movies'],
    EnableContentDownloading: false, EnableContentDeletion: false, EnableContentDeletionFromFolders: [],
    EnableRemoteControlOfOtherUsers: false, EnableSharedDeviceControl: false,
    EnableVideoPlaybackTranscoding: false, EnablePlaybackRemuxing: true,
    EnableUserPreferenceAccess: false, AuthenticationProviderId: 'auth',
  };
  for (const [k, v] of Object.entries(want)) assert.deepEqual(u.Policy[k], v, k);
  assert.equal((await stat(passwordFile)).mode & 0o777, 0o600);
  const pw = await readFile(passwordFile, 'utf8');
  assert.equal(u.password, pw);
  assert.ok(pw.length >= 32);
});

test('an existing account with that name is left alone', async (t) => {
  const { jf, run } = await setup(t);
  jf.users.push({ Id: 'mine', Name: 'WatchGuest', Policy: { keep: 1 } });
  await assert.rejects(run(), /already exists/);
  assert.deepEqual(jf.users.at(-1).Policy, { keep: 1 });
});

test('a guest that could not be limited is removed again', async (t) => {
  const { jf, run } = await setup(t);
  jf.failPolicy = true;
  await assert.rejects(run());
  assert.ok(!jf.users.some((x) => x.Name === 'watchguest'));
});
