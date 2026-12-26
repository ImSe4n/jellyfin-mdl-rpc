// Creates the limited Jellyfin account that all guests share.
import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { sameName } from './jellyfin.js';

const LIMITS = {
  IsAdministrator: false, IsHidden: true, IsDisabled: false,
  SyncPlayAccess: 'JoinGroups',
  EnableAllFolders: false,
  EnableContentDownloading: false, EnableContentDeletion: false, EnableContentDeletionFromFolders: [],
  EnableRemoteControlOfOtherUsers: false, EnableSharedDeviceControl: false,
  EnableVideoPlaybackTranscoding: false, EnableAudioPlaybackTranscoding: true, EnablePlaybackRemuxing: true,
  EnableMediaConversion: false, EnableSyncTranscoding: false,
  EnableLiveTvAccess: false, EnableLiveTvManagement: false,
  EnableCollectionManagement: false, EnableSubtitleManagement: false, EnableLyricManagement: false,
  EnableUserPreferenceAccess: false, EnablePublicSharing: false,
  EnableMediaPlayback: true, EnableAllDevices: true, EnableRemoteAccess: true,
};

export async function createGuest({ url, apiKey, name, libraries, passwordFile }) {
  const call = async (method, path, body) => {
    const res = await fetch(url + path, {
      method,
      headers: { authorization: `MediaBrowser Token="${apiKey}"`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Jellyfin answered ${res.status} for ${method} ${path.split('/')[1]}`);
    return text ? JSON.parse(text) : null;
  };
  if ((await call('GET', '/Users')).some((u) => sameName(u.Name, name))) throw new Error(`a user called ${name} already exists`);
  const folders = await call('GET', '/Library/VirtualFolders');
  const EnabledFolders = libraries.map((l) => {
    const f = folders.find((x) => sameName(x.Name, l));
    if (!f) throw new Error(`no library called ${l}; found: ${folders.map((x) => x.Name).join(', ')}`);
    return f.ItemId;
  });
  const password = randomBytes(32).toString('base64url');
  await writeFile(passwordFile, password, { mode: 0o600, flag: 'wx' });
  let user;
  try {
    user = await call('POST', '/Users/New', { Name: name, Password: password });
    await call('POST', `/Users/${user.Id}/Policy`, { ...user.Policy, ...LIMITS, EnabledFolders });
  } catch (e) {
    if (user) await call('DELETE', `/Users/${user.Id}`);
    await rm(passwordFile, { force: true });
    throw e;
  }
}
