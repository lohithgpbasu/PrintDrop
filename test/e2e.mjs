// Runs the real shop app and relay on this machine. Build first: dotnet build shop -c Release
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createRelay } from '../relay/server.mjs';
import { encryptJob } from '../web/crypto.js';

const exe = join('shop', 'bin', 'Release', 'net9.0-windows10.0.19041.0', 'PrintDrop.exe');

// A one-page PDF with correct cross-reference offsets.
function samplePdf() {
  const stream = 'BT /F1 24 Tf 72 700 Td (PrintDrop test page) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${pdf}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    const value = await check().catch(() => null);
    if (value) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test('shop app and relay end to end', { timeout: 90_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'printdrop-'));
  const relay = createRelay({ dataDir: join(dir, 'relay') });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  const relayUrl = `http://127.0.0.1:${relay.address().port}`;
  const port = 5600 + Math.floor(Math.random() * 300);
  const shop = spawn(exe, ['--no-browser', '--bind', '127.0.0.1', '--port', String(port), '--data', join(dir, 'shop'), '--print-to', dir]);
  t.after(async () => {
    shop.kill();
    await new Promise((r) => shop.once('exit', r));
    relay.closeAllConnections();
    relay.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const base = `http://127.0.0.1:${port}`;
  const admin = (method, path) => fetch(base + path, { method, headers: { 'X-PrintDrop': '1' } });
  const state = async () => (await admin('GET', '/admin/state')).json();
  await until(state, 'the shop app');
  const pdf = samplePdf();
  const upload = (body, name = 'Asha') => fetch(`${base}/api/upload?name=${name}&copies=2&color=false&duplex=false`, { method: 'POST', body });

  await t.test('same Wi-Fi upload is queued', async () => {
    assert.equal((await upload(pdf)).status, 200);
    assert.equal((await state()).jobs[0].source, 'wifi');
  });

  await t.test('non-PDF is rejected', async () => {
    assert.equal((await upload('hello')).status, 400);
  });

  await t.test('dashboard is closed to other host names, in any letter case', async () => {
    for (const path of ['/admin/state', '/ADMIN/state', '/Dashboard']) {
      const status = await new Promise((resolve) =>
        request({ host: '127.0.0.1', port, path, agent: false, headers: { host: 'evil.example' } }, (res) => {
          res.resume().on('end', () => resolve(res.statusCode));
        }).end());
      assert.equal(status, 403, path);
    }
  });

  await t.test('dashboard actions need the custom header', async () => {
    assert.equal((await fetch(`${base}/ADMIN/online`, { method: 'DELETE' })).status, 403);
  });

  let link;
  await t.test('encrypted online upload arrives and leaves the relay', async () => {
    assert.equal((await admin('POST', `/admin/online?url=${encodeURIComponent(relayUrl)}`)).status, 200);
    link = new URLSearchParams(new URL((await state()).onlineLink).hash.slice(1));
    const blob = await encryptJob(link.get('s'), link.get('k'), { name: 'Ravi', copies: 1, color: true, duplex: false }, pdf);
    assert.equal(Buffer.from(blob).includes(Buffer.from('PrintDrop test page')), false);
    assert.equal((await fetch(`${relayUrl}/api/shops/${link.get('s')}/jobs`, { method: 'POST', body: blob })).status, 201);
    const job = await until(async () => (await state()).jobs.find((j) => j.source === 'online'), 'the online job');
    assert.equal(job.name, 'Ravi');
  });

  await t.test('relay queue is closed without the shop token', async () => {
    assert.equal((await fetch(`${relayUrl}/api/shops/${link.get('s')}/jobs`)).status, 401);
  });

  await t.test('an upload encrypted for another shop ID is discarded', async () => {
    const before = (await state()).jobs.length;
    const blob = await encryptJob('someoneElse0', link.get('k'), { name: 'X' }, pdf);
    await fetch(`${relayUrl}/api/shops/${link.get('s')}/jobs`, { method: 'POST', body: blob });
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal((await state()).jobs.length, before);
  });

  await t.test('printing produces output', async (s) => {
    const printer = 'Microsoft Print to PDF';
    if (!(await state()).printers.includes(printer)) return s.skip('no PDF printer on this machine');
    await admin('POST', `/admin/printer?name=${encodeURIComponent(printer)}`);
    const job = (await state()).jobs.find((j) => j.source === 'wifi');
    const result = await (await admin('POST', `/admin/jobs/${job.id}/print`)).json();
    assert.equal(result.status, 'sent', result.error);
    const output = join(dir, `${job.id}.pdf`);
    await until(async () => existsSync(output) && statSync(output).size > 500, 'printed output');
  });
});

test('a relay that requires activation accepts uploads only after the operator enables the shop', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'printdrop-paid-'));
  const relay = createRelay({ dataDir: dir, adminToken: 'test-admin-token', requireActivation: true });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  t.after(() => {
    relay.closeAllConnections();
    relay.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${relay.address().port}`;
  const { id } = await (await fetch(`${url}/api/shops`, { method: 'POST' })).json();
  const upload = () => fetch(`${url}/api/shops/${id}/jobs`, { method: 'POST', body: 'x' });
  const activate = (token) => fetch(`${url}/api/admin/shops/${id}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{"active":true}' });

  assert.equal((await upload()).status, 403);
  assert.equal((await activate('wrong')).status, 401);
  assert.equal((await activate('test-admin-token')).status, 200);
  assert.equal((await upload()).status, 201);
});
