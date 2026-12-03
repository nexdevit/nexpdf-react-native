// node --no-warnings --import ./test/node/loader.mjs --test test/files.test.mjs — documents by file
// path in the high-level wrapper (NexPdf.openFile, doc.saveToFile, NexPdfReader with documentPath
// and result: 'file'): what crosses the bridge, recorded by a stand-in native module. The engine
// side of nexpdf_open_file / nexpdf_save_file is tested in crates/nexpdf-ffi/tests/c_abi_files.rs.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NativeModules } from 'react-native';

const calls = [];
const native = NativeModules.NexPdf;
native.invoke = async (requestJson) => {
  const req = JSON.parse(requestJson);
  calls.push(['invoke', req.fn, req.args]);
  if (req.fn === 'open_file') return JSON.stringify({ ok: true, result: 7 });
  if (req.fn === 'save_file') return JSON.stringify(req.args[1].includes('readonly') ? { ok: false, error: 'cannot write' } : { ok: true, result: 1 });
  return JSON.stringify({ ok: false, error: `unexpected ${req.fn}` });
};
let readerAnswer = { modified: true, fileName: 'a.pdf', path: '/cache/NexPdfReader/results/1/a.pdf' };
for (const m of ['openReader', 'openReaderPath']) native[m] = async (...args) => { calls.push([m, ...args]); return true; };
for (const m of ['openReaderForResult', 'openReaderPathForResult']) native[m] = async (...args) => { calls.push([m, ...args]); return readerAnswer; };
native.readResultFile = async (path) => { calls.push(['readResultFile', path]); return 'JVBERi0='; };
native.discardResultFile = async (path) => { calls.push(['discardResultFile', path]); return true; };

const { NexPdf, NexPdfReader, toFilePath } = await import('../src/index.ts');
const { fileNameOf } = await import('../src/reader.ts');
const take = () => calls.splice(0);

test('file paths and file:// URIs become paths; other URIs are refused', () => {
  assert.equal(toFilePath('/data/user/0/app/cache/a.pdf'), '/data/user/0/app/cache/a.pdf');
  assert.equal(toFilePath('file:///var/mobile/Containers/Data/My%20Doc%C3%A9.pdf'), '/var/mobile/Containers/Data/My Docé.pdf');
  assert.equal(toFilePath('file://localhost/tmp/x.pdf'), '/tmp/x.pdf');
  assert.equal(toFilePath('relative/x.pdf'), 'relative/x.pdf');
  assert.equal(toFilePath('C:\\docs\\x.pdf'), 'C:\\docs\\x.pdf');
  assert.throws(() => toFilePath('content://com.android.providers/document/12'), /content: URIs are not files/);
  assert.throws(() => toFilePath('ph://ABC/L0/001'), /ph: URIs are not files/);
  assert.throws(() => toFilePath('file://server/share/x.pdf'), /not a local file URI/);
  assert.throws(() => toFilePath('file:///bad%E0%A4%A.pdf'), /malformed file URI/);
  assert.throws(() => toFilePath(''), /a file path is required/);
});

test('openFile and saveToFile send paths, not bytes', async () => {
  take();
  const doc = await NexPdf.openFile('file:///tmp/big%20file.pdf');
  assert.deepEqual(take(), [['invoke', 'open_file', ['/tmp/big file.pdf', null]]]);
  await NexPdf.openFile('/tmp/locked.pdf', 'secret');
  assert.deepEqual(take(), [['invoke', 'open_file', ['/tmp/locked.pdf', 'secret']]]);

  await doc.saveToFile('file:///tmp/out.pdf');
  assert.deepEqual(take(), [['invoke', 'save_file', [7, '/tmp/out.pdf']]]);
  await assert.rejects(doc.saveToFile('/readonly/out.pdf'), /cannot write/);
  await assert.rejects(doc.saveToFile('content://x/y'), /content: URIs are not files/);
  await assert.rejects(NexPdf.openFile('https://example.com/a.pdf'), /https: URIs are not files/);
  assert.deepEqual(take().map((c) => c[1]), ['save_file'], 'refused URIs never reach the native side');
});

test('the reader opens a file without base64 and can hand the result back as a file', async () => {
  take();
  await NexPdfReader.open({ documentPath: '/tmp/contract.pdf', config: { globalConfig: { language: 'pt' } } });
  assert.deepEqual(take(), [['openReaderPath', '/tmp/contract.pdf', 'contract.pdf', '{"globalConfig":{"language":"pt"}}']]);
  await NexPdfReader.open({ document: 'JVBERi0=' });
  assert.deepEqual(take(), [['openReader', 'JVBERi0=', 'document.pdf', '{}']]);
  await assert.rejects(NexPdfReader.open({ document: 'JVBERi0=', documentPath: '/tmp/a.pdf' }), /either document/);

  // result: 'file' — the path comes back, nothing is read or deleted.
  readerAnswer = { modified: true, fileName: 'a.pdf', path: '/cache/r/1/a.pdf' };
  let r = await NexPdfReader.openForResult({ documentPath: 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fa.pdf', result: 'file' });
  assert.deepEqual(r, { fileName: 'a.pdf', modified: true, document: null, path: '/cache/r/1/a.pdf' });
  assert.deepEqual(take(), [['openReaderPathForResult', 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fa.pdf', 'a.pdf', '{}']]);
  await NexPdfReader.discardResult(r.path);
  assert.deepEqual(take(), [['discardResultFile', '/cache/r/1/a.pdf']]);

  // Default: base64, read once (the native side deletes the file).
  r = await NexPdfReader.openForResult({ documentPath: '/tmp/a.pdf' });
  assert.deepEqual(r, { fileName: 'a.pdf', modified: true, document: 'JVBERi0=', path: null });
  assert.deepEqual(take().map((c) => c[0]), ['openReaderPathForResult', 'readResultFile']);

  // Unchanged: the temporary file is removed whatever was asked for.
  readerAnswer = { modified: false, path: '/cache/r/2/a.pdf' };
  r = await NexPdfReader.openForResult({ documentPath: '/tmp/a.pdf', result: 'file', fileName: 'Contrato.pdf' });
  assert.deepEqual(r, { fileName: 'Contrato.pdf', modified: false, document: null, path: null });
  assert.deepEqual(take(), [['openReaderPathForResult', '/tmp/a.pdf', 'Contrato.pdf', '{}'], ['discardResultFile', '/cache/r/2/a.pdf']]);

  await assert.rejects(NexPdfReader.openForResult({ result: 'bytes' }), /result must be/);
});

test('file names come from the last segment of paths and URIs', () => {
  assert.equal(fileNameOf('/a/b/Relatório Final.pdf'), 'Relatório Final.pdf');
  assert.equal(fileNameOf('file:///a/Relat%C3%B3rio.pdf'), 'Relatório.pdf');
  assert.equal(fileNameOf('content://com.android.externalstorage.documents/document/primary%3ADownload%2Fx.pdf'), 'x.pdf');
  assert.equal(fileNameOf('content://media/external/file/42?x=1'), '42');
  assert.equal(fileNameOf('/odd/name#1.pdf'), 'name#1.pdf');
  assert.equal(fileNameOf('/'), 'document.pdf');
});
