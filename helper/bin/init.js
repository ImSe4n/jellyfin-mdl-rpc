#!/usr/bin/env node
// Writes config.json and the status secret. Never overwrites either.
// Usage: node bin/init.js <jellyfin user> <public https address> <tailscale ip>
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir } from '../src/config.js';

const [hostUser, publicUrl, statusHost] = process.argv.slice(2);
if (!statusHost) {
  console.error('Usage: node bin/init.js <jellyfin user> <public https address> <tailscale ip>');
  process.exit(1);
}
const dir = configDir();
await mkdir(dir, { recursive: true, mode: 0o700 });
await chmod(dir, 0o700);
const create = async (name, text) => {
  try {
    await writeFile(join(dir, name), text, { mode: 0o600, flag: 'wx' });
    console.log(`wrote ${join(dir, name)}`);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    console.log(`kept ${join(dir, name)}`);
  }
};
await create('config.json', JSON.stringify({ hostUser, guestUser: 'watchguest', publicUrl, statusHost }, null, 2) + '\n');
await create('status-secret', randomBytes(32).toString('base64url') + '\n');
