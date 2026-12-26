// Remembers guest tokens on disk so they are signed out even after a crash or a failed attempt.
import { readFile, rename, writeFile } from 'node:fs/promises';

export class TokenStore {
  #live = new Set();
  #retired = new Set();
  #writing = Promise.resolve();

  constructor({ file, jellyfin, log }) {
    Object.assign(this, { file, jellyfin, log });
  }

  // Whatever a previous run left behind belongs to nobody now.
  async load() {
    try {
      for (const t of JSON.parse(await readFile(this.file, 'utf8'))) this.#retired.add(t);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }

  async add(token) {
    this.#live.add(token);
    await this.#save();
  }

  retire(token) {
    this.#live.delete(token);
    this.#retired.add(token);
  }

  async sweep() {
    if (!this.#retired.size) return;
    let failed = 0;
    await Promise.all([...this.#retired].map(async (t) => {
      try {
        await this.jellyfin.logout(t);
        this.#retired.delete(t);
      } catch {
        failed++;
      }
    }));
    if (failed) this.log(`could not sign out ${failed} guest(s), will retry`);
    await this.#save();
  }

  #save() {
    const write = async () => {
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify([...this.#live, ...this.#retired]), { mode: 0o600 });
      await rename(tmp, this.file);
    };
    const p = this.#writing.then(write);
    this.#writing = p.catch(() => {});
    return p;
  }
}
