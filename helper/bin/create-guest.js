#!/usr/bin/env node
// Creates the shared guest account in Jellyfin. Usage: node bin/create-guest.js [library ...]
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir, readSecret } from '../src/config.js';
import { createGuest } from '../src/guest-account.js';

const dir = configDir();
const libraries = process.argv.slice(2);
try {
  const { guestUser, jellyfinUrl = 'http://127.0.0.1:8096' } = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
  await createGuest({
    url: jellyfinUrl, apiKey: await readSecret(dir, 'jellyfin-api-key'), name: guestUser,
    libraries: libraries.length ? libraries : ['Shows', 'Movies'], passwordFile: join(dir, 'guest-password'),
  });
  console.log(`created ${guestUser}; its password is in ${join(dir, 'guest-password')}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
