// Two modes, one page:
//   same Wi-Fi: served by the shop app itself, the PDF goes straight to the shop PC.
//   online:     opened with #s=<shopId>&k=<shop public key>, the PDF is encrypted and relayed.
import { encryptJob } from './crypto.js';

const $ = (id) => document.getElementById(id);
const link = new URLSearchParams(location.hash.slice(1));

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  const file = $('file').files[0];
  if (file.size > 20 * 1024 * 1024) return say('That file is larger than 20 MB.');
  const meta = {
    name: $('name').value.trim(),
    copies: Number($('copies').value) || 1,
    color: $('color').checked,
    duplex: $('duplex').checked,
  };
  button.disabled = true;
  say('Sending…');
  try {
    let response;
    if (link.has('s')) {
      const shop = link.get('s');
      const body = await encryptJob(shop, link.get('k'), meta, new Uint8Array(await file.arrayBuffer()));
      response = await fetch(`/api/shops/${encodeURIComponent(shop)}/jobs`, { method: 'POST', body });
    } else {
      response = await fetch(`/api/upload?${new URLSearchParams(meta)}`, { method: 'POST', body: file });
    }
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || response.statusText);
    say('Sent. Tell the shop your name to collect your print.');
    event.target.reset();
  } catch (error) {
    say(`Not sent: ${error.message}`);
  } finally {
    button.disabled = false;
  }
});

function say(text) { $('status').textContent = text; }
