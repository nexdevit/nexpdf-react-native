// The React Native SDK (src/index.ts and src/sync.ts, run by Node.js) with the REAL engine against
// a running NexPDF WebViewer server: the native module is libnexpdf_ffi's nexpdf_invoke behind a
// process bridge (test/node/react-native.mjs), so every engine call is an asynchronous JSON call
// as on a device. Run by `scripts/sync-e2e.sh react-native`, which starts the server and sets
// NEXPDF_SYNC_E2E_URL, NEXPDF_SYNC_E2E_LICENSE and NEXPDF_FFI_LIB:
//   node --no-warnings --experimental-transform-types --import ./test/node/loader.mjs --test test/sync.e2e.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';

import { shutdownNative } from 'react-native';
import { NexPdf, NexPdfSync } from '../src/index.ts';
import { NodeXMLHttpRequest } from './xhr.mjs';

const url = process.env.NEXPDF_SYNC_E2E_URL;

/** React Native's `new WebSocket(url, protocols, { headers })` on Node's WebSocket. */
class RNWebSocket extends WebSocket {
  constructor(u, protocols, options) {
    super(u, { protocols, headers: options?.headers });
  }
}

async function until(what, cond) {
  for (let i = 0; i < 1000; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** A device: downloads the server's document, opens it in the engine and syncs it. */
async function client(id, transport) {
  const sync = new NexPdfSync(null, { url, clientId: id, name: id, flushInterval: 0, reconnectDelay: 200, transport, WebSocket: RNWebSocket, XMLHttpRequest: NodeXMLHttpRequest });
  sync.on('error', (e) => console.error(`sync ${id}:`, e?.message ?? e));
  const doc = await NexPdf.open(await sync.downloadDocument());
  await sync.attach(doc);
  await sync.connect();
  const run = (fn) => sync.run(fn);
  return {
    sync,
    doc,
    pages: () => run(() => doc.pageCount()),
    rotation: (page) => run(async () => (await doc.pageView(page)).rotation),
    hasAnnotation: (page, contents) => run(async () => ((await doc.annotations(page)) ?? []).some((a) => a.contents === contents)),
    state: () => run(async () => JSON.parse(await doc.syncSnapshotJson()).changes.map((c) => `${c.id} ${c.version.lamport}@${c.version.client} ${c.deleted} ${c.hash}`).sort()),
  };
}

after(() => shutdownNative());

test('React Native clients over WebSocket and SSE with the real engine', { skip: !url && 'set NEXPDF_SYNC_E2E_URL (scripts/sync-e2e.sh react-native)' }, async () => {
  const license = process.env.NEXPDF_SYNC_E2E_LICENSE;
  if (license) assert.ok((await NexPdf.api.licenseActivate(readFileSync(license, 'utf8'), 'server', 'nexpdf-webviewer')) >= 1, 'license');

  const alice = await client('alice-rn', 'auto');
  const bob = await client('bob-rn', 'websocket');
  assert.equal(alice.sync.transport, 'websocket', 'auto picks the socket');
  assert.equal(bob.sync.transport, 'websocket');
  const pages0 = await alice.pages();

  // Alice annotates, rotates page 0 and adds a page; Bob gets all three over his socket.
  await alice.sync.run(async () => {
    assert.equal(await alice.doc.addAnnotation(0, 'Square', '#FF0000', 1, 'from react native', 50, 50, 150, 120), 1);
    assert.equal(await alice.doc.rotatePage(0, 90), 1);
    assert.equal(await alice.doc.addBlankPage(), 1);
  });
  const pushed = await alice.sync.flush();
  assert.ok(pushed && pushed.errors.length === 0, JSON.stringify(pushed));
  await until('Bob has Alice\'s edits', async () => (await bob.pages()) === pages0 + 1 && (await bob.rotation(0)) === 90 && (await bob.hasAnnotation(0, 'from react native')));

  // Bob deletes the new page; Alice follows.
  await bob.sync.run(async () => assert.equal(await bob.doc.deletePage(pages0), 1));
  await bob.sync.flush();
  await until('Alice lost the page', async () => (await alice.pages()) === pages0);

  // Presence over the socket.
  await bob.sync.setPresence({ page: 0, cursor: { x: 10, y: 20 } });
  await until('Alice sees Bob', () => alice.sync.peers.some((p) => p.client === 'bob-rn' && p.cursor?.y === 20));

  // A late SSE client catches up and pushes over POST.
  const carol = await client('carol-rn', 'sse');
  assert.equal(carol.sync.transport, 'sse');
  await until('Carol caught up', async () => (await carol.pages()) === pages0 && (await carol.rotation(0)) === 90 && (await carol.hasAnnotation(0, 'from react native')));
  await carol.sync.run(async () => assert.equal(await carol.doc.rotatePage(0, 180), 1));
  const carolPush = await carol.sync.flush();
  assert.equal(carolPush.status ?? 200, 200);
  await until('the rotation reached the socket clients', async () => (await alice.rotation(0)) === 270 && (await bob.rotation(0)) === 270);
  await carol.sync.setPresence({ page: 1, cursor: null });
  await until('Alice sees Carol (SSE presence over POST)', () => alice.sync.peers.some((p) => p.client === 'carol-rn' && p.page === 1));
  await until('Carol sees Bob over SSE', () => carol.sync.peers.some((p) => p.client === 'bob-rn'));

  const a = await alice.state();
  assert.ok(a.length > 0);
  assert.deepEqual(await bob.state(), a, 'alice = bob');
  assert.deepEqual(await carol.state(), a, 'alice = carol');
  for (const c of [alice, bob, carol]) {
    c.sync.close();
    await c.doc.close();
  }
});
