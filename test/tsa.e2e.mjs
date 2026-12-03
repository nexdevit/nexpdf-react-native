// NexPdf.setTsaCallback (src/tsa.ts, run by Node.js) with the REAL engine and the test TSA
// mock_pki_server: the native module is test/node/react-native.mjs over invoke_host.py, whose
// C callback sends "NexPdfTsaRequest" events and waits for resolveTsa as the iOS / Android modules
// do. Run by `scripts/tsa-callback-e2e.sh react-native` (NEXPDF_LICENSE, NEXPDF_MOCK_PKI,
// NEXPDF_FFI_LIB set):
//   node --no-warnings --experimental-transform-types --import ./test/node/loader.mjs --test test/tsa.e2e.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';

import { shutdownNative } from 'react-native';
import { NexPdf, setTsaCallback } from '../src/index.ts';
import { base64ToBytes, bytesToBase64 } from '../src/tsa.ts';

const license = process.env.NEXPDF_LICENSE;
const mock = process.env.NEXPDF_MOCK_PKI;
const skip = !license || !mock || !process.env.NEXPDF_FFI_LIB ? 'set NEXPDF_LICENSE, NEXPDF_MOCK_PKI and NEXPDF_FFI_LIB' : false;

function blankPdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>'];
  let s = '%PDF-1.7\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) s += `${String(off).padStart(10, '0')} 00000 n \n`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1').toString('base64');
}

let server;
let tsaUrl;
before(async () => {
  if (skip) return;
  server = spawn(mock, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise((resolve) => createInterface({ input: server.stdout }).once('line', resolve));
  tsaUrl = JSON.parse(line).tsa_url;
  assert.ok((await NexPdf.api.licenseActivate(readFileSync(license, 'utf8'), 'server', 'nexpdf-webviewer')) >= 1, 'license');
});
after(async () => {
  if (skip) return;
  await setTsaCallback(null).catch(() => {});
  shutdownNative();
  server.stdin.end();
});

const post = async (request) => {
  const res = await fetch(tsaUrl, { method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body: request });
  assert.equal(res.status, 200);
  return new Uint8Array(await res.arrayBuffer());
};

test('base64 round trip', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 255, 1000]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
    assert.deepEqual(base64ToBytes(bytesToBase64(b)), b);
    assert.equal(bytesToBase64(b), Buffer.from(b).toString('base64'));
  }
});

test('B-T signature and document time-stamp through an async JS TSA', { skip }, async () => {
  let calls = 0;
  await NexPdf.setTsaCallback(async (request) => {
    assert.ok(request instanceof Uint8Array && request.length > 0);
    calls++;
    await new Promise((r) => setTimeout(r, 20)); // really asynchronous
    return post(request);
  });
  const doc = await NexPdf.open(blankPdf());
  const signed = await doc.sign('', null, { name: 'Ana', level: 'B-T' });
  assert.equal(calls, 1);
  const v = JSON.stringify(await NexPdf.verifySignatures(signed));
  assert.match(v, /"timestamp":true/);
  assert.match(v, /"timestamp_ok":true/);
  const stamped = await NexPdf.api.addDocumentTimestampBytes(signed);
  assert.equal(calls, 2);
  assert.match(JSON.stringify(await NexPdf.verifySignatures(stamped)), /"document_timestamp":true/);
  // Calls after the time-stamp still go through (the bridge is not stuck).
  assert.equal(await doc.pageCount(), 1);
  await doc.close();
});

test('a throwing callback, an empty answer and a timeout fail the call', { skip }, async () => {
  const doc = await NexPdf.open(blankPdf());
  const signed = await doc.sign('', null, { name: 'Ana' });
  await NexPdf.setTsaCallback(async () => { throw new Error('TSA down'); });
  await assert.rejects(NexPdf.api.addDocumentTimestampBytes(signed), /TSA callback failed/);
  await NexPdf.setTsaCallback(() => new Uint8Array(0));
  await assert.rejects(NexPdf.api.addDocumentTimestampBytes(signed), /TSA callback failed/);
  await NexPdf.setTsaCallback(() => new Promise(() => {}), { timeoutMs: 300 });
  const t0 = Date.now();
  await assert.rejects(NexPdf.api.addDocumentTimestampBytes(signed), /TSA callback failed/);
  assert.ok(Date.now() - t0 >= 250, 'waited for the timeout');
  // Cleared: B-T needs tsa_url again.
  await NexPdf.setTsaCallback(null);
  await assert.rejects(doc.sign('', null, { name: 'Ana', level: 'B-T' }), /tsa_url/);
  await doc.close();
});
