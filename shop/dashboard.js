// Customer-supplied text is only ever written with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? '' });
let shownCodes = '';

async function call(method, url) {
  const response = await fetch(url, { method, headers: { 'X-PrintDrop': '1' } });
  if (!response.ok) $('message').textContent = (await response.json().catch(() => ({}))).error || 'That did not work.';
  await refresh();
}

function button(label, action) {
  const b = el('button', label);
  b.onclick = action;
  return b;
}

async function refresh() {
  const state = await (await fetch('/admin/state')).json();

  if (document.activeElement !== $('printer')) {
    $('printer').replaceChildren(el('option', 'Windows default'), ...state.printers.map((p) => el('option', p)));
    $('printer').value = state.printer ?? 'Windows default';
  }

  $('jobs').replaceChildren(...state.jobs.map((job) => {
    const row = el('tr');
    const actions = el('td');
    if (job.status === 'waiting' || job.status === 'failed') actions.append(button('Print', () => call('POST', `/admin/jobs/${job.id}/print`)));
    if (job.status !== 'printing') actions.append(button('Remove', () => call('DELETE', `/admin/jobs/${job.id}`)));
    row.append(
      el('td', job.name),
      el('td', `${job.copies} × ${job.color ? 'colour' : 'black and white'}${job.duplex ? ', both sides' : ''}`),
      el('td', job.source),
      el('td', job.error ? `${job.status}: ${job.error}` : job.status),
      actions,
    );
    return row;
  }));

  const links = [...state.wifiLinks.map((l) => ['Same Wi-Fi', l]), ...(state.onlineLink ? [['Online', state.onlineLink]] : [])];
  if (JSON.stringify(links) !== shownCodes) {
    shownCodes = JSON.stringify(links);
    $('codes').replaceChildren(...links.map(([title, link]) => {
      const figure = el('figure');
      const image = el('img');
      image.src = `/admin/qr?text=${encodeURIComponent(link)}`;
      image.alt = `QR code: ${title}`;
      figure.append(image, el('figcaption', `${title}: ${link}`));
      return figure;
    }));
  }
  if (state.onlineError) $('message').textContent = `Online uploads: ${state.onlineError}`;
}

$('printer').onchange = (e) => {
  if (e.target.value !== 'Windows default') call('POST', `/admin/printer?name=${encodeURIComponent(e.target.value)}`);
};
$('connect').onclick = () => call('POST', `/admin/online?url=${encodeURIComponent($('relay').value)}`);
$('disconnect').onclick = () => call('DELETE', '/admin/online');

refresh();
setInterval(refresh, 3000);
