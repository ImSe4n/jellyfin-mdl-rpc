import { loadConfig } from './config.js';
import { Jellyfin } from './jellyfin.js';
import { TokenStore } from './tokens.js';
import { Party } from './party.js';
import { createApp } from './app.js';
import { createStatus } from './status.js';

const POLL_MS = 5_000;
const log = (m) => console.log(m);
const fail = (m) => { console.error(m); process.exit(1); };

const config = await loadConfig().catch((e) => fail(e.message));
const jellyfin = new Jellyfin({ ...config, url: config.jellyfinUrl });
const tokens = new TokenStore({ file: config.tokenFile, jellyfin, log });
await tokens.load();
const party = new Party({ jellyfin, tokens, hostUser: config.hostUser, log });

function listen(server, port, host, name) {
  server.on('error', (e) => {
    // At boot, Tailscale may not have its address yet.
    if (e.code === 'EADDRNOTAVAIL') return void setTimeout(() => server.listen(port, host), 5_000);
    fail(`${name} cannot use ${host}:${port}: ${e.code}`);
  });
  server.on('listening', () => log(`${name} ready on ${host}:${port}`));
  server.listen(port, host);
}
listen(createApp({ party, jellyfinUrl: config.jellyfinUrl, log }), config.listenPort, '127.0.0.1', 'join page');
listen(createStatus({ party, secret: config.statusSecret, publicUrl: config.publicUrl }), config.statusPort, config.statusHost, 'status');

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await party.end().catch(() => {});
    process.exit(0);
  });
}

while (!stopping) {
  await party.poll().catch((e) => log(`check failed: ${e.message}`));
  await new Promise((r) => setTimeout(r, POLL_MS));
}
