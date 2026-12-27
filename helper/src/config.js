import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const configDir = () => process.env.WATCH_HELPER_DIR ?? join(homedir(), '.config', 'watch-helper');

export async function readSecret(dir, name) {
  const file = join(dir, name);
  if ((await stat(file)).mode & 0o077) throw new Error(`${file} can be read by others; run: chmod 600 ${file}`);
  const value = (await readFile(file, 'utf8')).trim();
  if (!value) throw new Error(`${file} is empty`);
  return value;
}

// Tailscale addresses are 100.64.0.0/10.
const isTailscaleIp = (ip) => {
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(ip ?? '');
  return Boolean(m) && m[1] >= 64 && m[1] <= 127;
};

export async function loadConfig(dir = configDir()) {
  const c = {
    jellyfinUrl: 'http://127.0.0.1:8096', listenPort: 8097, statusPort: 8098,
    ...JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')),
  };
  for (const k of ['hostUser', 'guestUser', 'publicUrl']) if (!c[k]) throw new Error(`config.json: ${k} is missing`);
  if (!isTailscaleIp(c.statusHost)) throw new Error("config.json: statusHost must be this computer's Tailscale IP");
  c.publicUrl = c.publicUrl.replace(/\/+$/, '');
  c.tokenFile = join(dir, 'guest-tokens.json');
  c.guestPassword = await readSecret(dir, 'guest-password');
  c.statusSecret = await readSecret(dir, 'status-secret');
  c.apiKey = await readSecret(dir, 'jellyfin-api-key');
  return c;
}
