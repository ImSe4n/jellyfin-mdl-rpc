// The join page. The browser part drives Jellyfin's web app in a same-origin iframe.
import { randomBytes } from 'node:crypto';

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#60;/g, '&lt;').replace(/&#62;/g, '&gt;');

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#101418;color:#e8edf2;font:16px/1.5 system-ui,sans-serif}
main{width:min(26rem,100%);padding:2rem 1.5rem}
p{margin:0 0 .75rem;color:#a9b4bf}
h1{margin:0 0 1.5rem;font-size:1.6rem;line-height:1.25;text-wrap:balance;overflow-wrap:anywhere}
button{width:100%;min-height:3rem;border:0;border-radius:.5rem;background:#00a4dc;color:#04141b;font:600 1.05rem system-ui,sans-serif;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
button:focus-visible{outline:3px solid #fff;outline-offset:2px}
#note:not(:empty),#warn:not(:empty){margin:1rem 0 0}
#warn{color:#ffc46b}
iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:#000}
`;

// Kept as a real function so it is syntax-checked; its source is sent to the browser.
/* c8 ignore start */
function client(code) {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const base = '/watch/' + code;
  const messages = {
    over: 'This watch party is over.',
    full: 'This watch party is full. Try again when someone leaves.',
    slow: 'Too many tries. Wait a minute, then try again.',
  };
  let frame = null;

  const hevc = 'video/mp4; codecs="hvc1.2.4.L120.B0"';
  const canPlay = (window.MediaSource && MediaSource.isTypeSupported(hevc)) || document.createElement('video').canPlayType(hevc);
  if (!canPlay) {
    $('warn').textContent = 'This browser may not be able to play the video (10-bit HEVC). If the picture stays black, try Chrome, Edge or Safari on a newer device.';
  }

  function reset(message) {
    if (frame) {
      frame.remove();
      localStorage.removeItem('jellyfin_credentials');
    }
    frame = null;
    document.querySelector('main').hidden = false;
    $('note').textContent = message;
    $('join').disabled = false;
  }

  async function watchForEnd() {
    while (frame) {
      await sleep(20000);
      let state;
      try {
        state = await (await fetch(base + '/alive')).json();
      } catch {
        continue; // a network blip, not the end
      }
      if (!frame) return;
      if (!state.active) {
        reset(messages.over);
        $('join').hidden = true;
      } else if (!state.joined) {
        reset('You were away for a while. Join again to keep watching.');
      }
    }
  }

  async function join() {
    $('join').disabled = true;
    $('note').textContent = 'Joining…';
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const deviceId = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const res = await fetch(base + '/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    const info = await res.json();
    if (!res.ok) return reset(messages[info.error] || 'Joining did not work. Try again in a moment.');

    localStorage.setItem('_deviceId2', deviceId);
    localStorage.setItem('enableAutoLogin', 'true');
    localStorage.setItem('jellyfin_credentials', JSON.stringify({
      Servers: [{
        Id: info.serverId, Name: info.serverName, ManualAddress: location.origin, manualAddressOnly: true,
        LastConnectionMode: 2, DateLastAccessed: Date.now(), UserId: info.userId, AccessToken: info.accessToken,
      }],
    }));

    frame = document.createElement('iframe');
    frame.allow = 'autoplay; fullscreen';
    frame.title = 'Jellyfin';
    frame.src = '/web/';
    document.body.append(frame);
    document.querySelector('main').hidden = true;
    watchForEnd();

    const mine = frame;
    const deadline = Date.now() + 45000;
    for (;;) {
      if (frame !== mine) return;
      const api = mine.contentWindow.ApiClient;
      if (api && api.accessToken() && api.isWebSocketOpen()) break;
      if (Date.now() > deadline) throw new Error('Jellyfin did not start');
      await sleep(250);
    }
    await sleep(1500);
    if (frame === mine) await mine.contentWindow.ApiClient.joinSyncPlayGroup({ GroupId: info.groupId });
  }

  $('join').addEventListener('click', () => {
    join().catch(() => reset('Joining did not work. Try again in a moment.'));
  });
}
/* c8 ignore stop */

function page(title, body, script = '') {
  const nonce = randomBytes(16).toString('base64');
  return {
    csp: `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    html: `<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style nonce="${nonce}">${STYLE}</style>
<main>${body}</main>
${script && `<script nonce="${nonce}">${script}</script>`}
</html>
`,
  };
}

export const joinPage = ({ code, title }) => page(
  'Watch with me',
  `<p>${title ? 'Now watching' : 'You are invited'}</p>
<h1>${title ? escape(title) : 'Watch together'}</h1>
<button id="join" type="button">Join</button>
<p id="note" role="status"></p>
<p id="warn"></p>`,
  `(${client})(${JSON.stringify(code)})`,
);

export const overPage = () => page('Watch with me', '<h1>This watch party is over</h1><p>Ask for a new link next time.</p>');
