// The current watch party: which group, its link, and who has joined.
import { randomBytes } from 'node:crypto';
import { sameName } from './jellyfin.js';

const OUTAGE_MS = 30_000; // how long Jellyfin may be unreachable before the party is called off

export class PartyError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // 'over' | 'full' | 'signin'
  }
}

class Guest {
  cookie = randomBytes(32).toString('base64url');
  released = false;
  #open = new Set();

  constructor(token, lastSeen) {
    this.token = token;
    this.lastSeen = lastSeen;
  }

  get connected() { return this.#open.size > 0; }

  // Registers an open connection, to be cut when the guest is released. Returns a function to forget it.
  track(destroy) {
    if (this.released) destroy();
    else this.#open.add(destroy);
    return () => this.#open.delete(destroy);
  }

  release() {
    this.released = true;
    for (const destroy of [...this.#open]) destroy();
    this.#open.clear();
  }
}

export class Party {
  current = null; // {code, groupId, title}
  #guests = new Map(); // cookie -> Guest
  #joining = 0;
  #lastOk = 0;
  #polling = null;
  #down = false;

  constructor({ jellyfin, tokens, hostUser, maxGuests = 5, idleMs = 120_000, now = Date.now, log }) {
    Object.assign(this, { jellyfin, tokens, hostUser, maxGuests, idleMs, now, log });
  }

  get guestCount() { return this.#guests.size; }

  poll() {
    this.#polling ??= this.#poll().finally(() => { this.#polling = null; });
    return this.#polling;
  }

  async #poll() {
    try {
      const groups = await this.jellyfin.listGroups();
      this.#lastOk = this.now();
      if (this.#down) this.log('Jellyfin is reachable again');
      this.#down = false;
      const group = groups.find((g) => g.Participants.some((p) => sameName(p, this.hostUser)));
      if (this.current && this.current.groupId !== group?.GroupId) await this.end();
      if (group && !this.current) {
        this.current = { code: randomBytes(16).toString('base64url'), groupId: group.GroupId, title: null };
        this.log('watch party started');
      }
    } catch (e) {
      if (!this.#down) this.log(`cannot check groups: ${e.message}`);
      this.#down = true;
      if (this.current && this.now() - this.#lastOk >= OUTAGE_MS) await this.end();
    }
    if (this.current) {
      const party = this.current;
      party.title = await this.jellyfin.nowPlaying(this.hostUser).catch(() => null);
    }
    for (const g of this.#guests.values()) {
      if (!g.connected && this.now() - g.lastSeen > this.idleMs) this.#release(g);
    }
    await this.tokens.sweep();
  }

  // The guest a cookie belongs to, or null. Counts as a sign of life.
  guest(cookie) {
    const g = this.#guests.get(cookie);
    if (!g) return null;
    g.lastSeen = this.now();
    return g;
  }

  async join(code, deviceId, oldCookie) {
    const party = this.current;
    if (!party || party.code !== code) throw new PartyError('over');
    const old = this.#guests.get(oldCookie);
    if (old) this.#release(old);
    if (this.#guests.size + this.#joining >= this.maxGuests) throw new PartyError('full');
    this.#joining++;
    try {
      let session, serverName;
      try {
        serverName = await this.jellyfin.serverName();
        session = await this.jellyfin.login(deviceId);
        await this.tokens.add(session.token);
      } catch (e) {
        if (session) this.tokens.retire(session.token);
        this.log(`guest sign-in failed: ${e.message}`);
        throw new PartyError('signin');
      }
      if (this.current !== party) {
        this.tokens.retire(session.token);
        throw new PartyError('over');
      }
      const guest = new Guest(session.token, this.now());
      this.#guests.set(guest.cookie, guest);
      this.log(`guest joined (${this.#guests.size} of ${this.maxGuests})`);
      return { guest, serverId: session.serverId, serverName, userId: session.userId, groupId: party.groupId };
    } finally {
      this.#joining--;
      await this.tokens.sweep();
    }
  }

  #release(guest) {
    this.#guests.delete(guest.cookie);
    guest.release();
    this.tokens.retire(guest.token);
    this.log(`guest left (${this.#guests.size} of ${this.maxGuests})`);
  }

  async end() {
    if (this.current) this.log('watch party ended');
    this.current = null;
    for (const g of [...this.#guests.values()]) this.#release(g);
    await this.tokens.sweep();
  }
}
