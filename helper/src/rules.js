// Which Jellyfin paths guests may never reach, even with a valid cookie.
const BLOCKED = new Set(['authenticatebyname', 'authenticatewithquickconnect', 'quickconnect', 'forgotpassword']);
const BLOCKED_UNDER_USERS = new Set(['password', 'easypassword', 'authenticate']);

// Jellyfin ignores case, decodes %xx and accepts old /emby and /mediabrowser prefixes, so compare
// decoded, lower-case path segments. Anything ambiguous is blocked rather than interpreted.
export function isBlocked(rawUrl) {
  if (!rawUrl.startsWith('/')) return true;
  let path;
  try {
    path = decodeURIComponent(rawUrl.split(/[?#]/, 1)[0]);
  } catch {
    return true;
  }
  if (/%[0-9a-f]{2}|[\\\x00-\x1f]/i.test(path)) return true;
  const parts = path.toLowerCase().split('/').map((p) => p.trim()).filter(Boolean);
  if (parts.includes('..') || parts.includes('.')) return true;
  if (parts[0] === 'emby' || parts[0] === 'mediabrowser') parts.shift();
  if (parts[0] === 'startup') return true;
  if (parts.some((p) => BLOCKED.has(p))) return true;
  // Jellyfin shows the full user list to anyone signed in.
  if (parts[0] === 'users' && (parts.length === 1 || parts[1] === 'public')) return true;
  return parts.includes('users') && parts.some((p) => BLOCKED_UNDER_USERS.has(p));
}

export const isSocketPath = (rawUrl) => rawUrl.split('?', 1)[0].toLowerCase() === '/socket';
