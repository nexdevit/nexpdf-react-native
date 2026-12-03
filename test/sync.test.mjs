// node --no-warnings --test test/sync.test.mjs — the React Native sync client (src/sync.ts, types
// stripped by Node.js) against a scripted HTTP server on 127.0.0.1, a scripted WebSocket class and
// a stub engine whose calls are asynchronous like the native bridge's. The XMLHttpRequest is a
// small one over node:http (test/xhr.mjs).
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { NexPdfSync, SseParser, toBase64 } from '../src/sync.ts';
import { NodeXMLHttpRequest } from './xhr.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(cond, what) {
  for (let i = 0; i < 600; i++) {
    if (cond()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}
const later = (v, ms = 3) => new Promise((r) => setTimeout(() => r(v), ms));

/** Async engine stub: records calls, checks that no two run at the same time. */
function stubEngine() {
  return {
    clientId: null,
    pending: [],
    clock: 0,
    applied: [],
    active: 0,
    overlap: false,
    failApply: false,
    async enter(fn) {
      if (this.active++) this.overlap = true;
      try {
        await later();
        return fn();
      } finally {
        this.active--;
      }
    },
    syncSetClientId(id) { return this.enter(() => { this.clientId = id; return 1; }); },
    syncExportLocalJson(since) {
      return this.enter(() => JSON.stringify({ format: 'nexpdf-sync/2', client: this.clientId, clock: this.clock, changes: this.pending.filter((c) => c.version.lamport > since) }));
    },
    syncApplyJson(json) {
      return this.enter(() => {
        if (this.failApply) throw new Error('engine failed');
        const set = JSON.parse(json);
        this.applied.push(set);
        for (const c of set.changes) this.clock = Math.max(this.clock, c.version.lamport);
        const conflicts = set.changes.filter((c) => c.data?.conflict).map((c) => ({ id: c.id, winner: 'remote', local: {}, remote: c.version }));
        return JSON.stringify({ ok: true, clock: this.clock, applied: set.changes.map((c) => c.id), ignored: [], conflicts, errors: [] });
      });
    },
    edit(id) {
      this.clock += 1;
      this.pending.push({ id, type: 'annotation', version: { lamport: this.clock, client: this.clientId }, deleted: false, data: { page: 0 } });
    },
  };
}

/** A scripted server on a loopback port: streams are controllable, pushes and presence recorded. */
async function scriptedServer() {
  const s = { streams: [], pushes: [], presence: [], failPush: false, streamStatus: 200, document: Buffer.from('%PDF-1.7 test\n'), docSeq: '42' };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (u.pathname.endsWith('/api/sync/stream')) {
        if (s.streamStatus !== 200) {
          res.writeHead(s.streamStatus).end('no');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': open\n\n');
        s.streams.push({
          query: Object.fromEntries(u.searchParams),
          headers: req.headers,
          send: (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`),
          raw: (text) => res.write(text),
          end: () => res.end(),
          closed: () => res.destroyed || res.writableEnded,
        });
      } else if (u.pathname.endsWith('/api/sync/push')) {
        const set = JSON.parse(body);
        s.pushes.push({ set, headers: req.headers });
        res.setHeader('Content-Type', 'application/json');
        if (s.failPush) res.writeHead(500).end(JSON.stringify({ ok: false, error: 'boom' }));
        else res.end(JSON.stringify({ ok: true, seq: 10 + s.pushes.length, applied: set.changes.map((c) => c.id), ignored: [], conflicts: [], errors: [] }));
      } else if (u.pathname.endsWith('/api/sync/presence')) {
        s.presence.push({ body: JSON.parse(body), headers: req.headers });
        res.end('{"ok":true}');
      } else if (u.pathname.endsWith('/api/sync/document')) {
        s.docHeaders = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'X-Sync-Seq': s.docSeq }).end(s.document);
      } else {
        res.writeHead(404).end('not found');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}`;
  s.close = () => { server.closeAllConnections(); server.close(); };
  return s;
}

const common = (server, extra = {}) => ({ url: server.url, clientId: 'me', fetch, XMLHttpRequest: NodeXMLHttpRequest, WebSocket: null, flushInterval: 0, reconnectDelay: 5, ...extra });

test('SSE parser handles split chunks, CRLF, comments and multi-line data', () => {
  const got = [];
  const p = new SseParser((e, d) => got.push([e, d]));
  p.push('event: chan');
  p.push('ges\r');
  p.push('\ndata: {"a":');
  p.push('1}\r\n\r\n: ping\n\ndata: line1\ndata: line2\n\n');
  p.push('event:x\ndata:y\n');
  assert.deepEqual(got, [['changes', '{"a":1}'], ['message', 'line1\nline2']]);
  p.push('\n');
  assert.deepEqual(got.at(-1), ['x', 'y']);
});

test('base64 of the downloaded bytes matches Buffer', () => {
  for (let n = 0; n < 9; n++) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 200) & 255);
    assert.equal(toBase64(b), Buffer.from(b).toString('base64'));
  }
});

test('SSE over XMLHttpRequest: applies other people\'s changes, skips its own echoes, tracks seq and presence', async () => {
  const server = await scriptedServer();
  const engine = stubEngine();
  const sync = new NexPdfSync(engine, common(server, { url: `${server.url}/s/abc/`, name: 'Me Too', token: 'nxt_1' }));
  const remote = [];
  const peers = [];
  const conflicts = [];
  sync.on('remote', (r) => remote.push(r));
  sync.on('presence', (p) => peers.push(p));
  sync.on('conflict', (c) => conflicts.push(c));
  const connected = sync.connect();
  await until(() => server.streams.length === 1, 'stream');
  const st = server.streams[0];
  assert.deepEqual(st.query, { since: '0', client: 'me', name: 'Me Too' });
  assert.equal(st.headers.authorization, 'Bearer nxt_1');
  assert.equal(st.headers['x-client'], 'me');
  assert.equal(st.headers.accept, 'text/event-stream');
  st.send('hello', { seq: 3, clock: 2, client: 'me' });
  await connected;
  assert.equal(sync.status, 'online');
  assert.equal(sync.transport, 'sse');
  assert.equal(engine.clientId, 'me');

  const ch = (id, client, lamport, extra = {}) => ({ id, type: 'annotation', version: { lamport, client }, deleted: false, data: { page: 0, ...extra } });
  // One event split across writes (the stream arrives in pieces).
  const text = `event: changes\ndata: ${JSON.stringify({ client: 'bob', seq: 5, changes: [ch('a1', 'bob', 4), ch('a2', 'me', 3)] })}\n\n`;
  st.raw(text.slice(0, 20));
  await tick();
  st.raw(text.slice(20));
  await until(() => remote.length === 1, 'remote');
  assert.deepEqual(engine.applied[0].changes.map((c) => c.id), ['a1'], 'own changes are not re-applied');
  assert.equal(sync.seq, 5);
  st.send('changes', { client: 'me', seq: 6, changes: [ch('a3', 'me', 5)] });
  await until(() => sync.seq === 6, 'seq 6');
  assert.equal(engine.applied.length, 1, 'an echo of our own push applies nothing');
  st.send('changes', { client: 'carol', seq: 7, changes: [ch('a4', 'carol', 9, { conflict: true })] });
  await until(() => conflicts.length === 1, 'conflict');

  st.send('presence', { peers: [{ client: 'me', name: 'Me' }, { client: 'bob', name: 'Bob', page: 2, cursor: { x: 1, y: 2 } }] });
  await until(() => peers.length === 1, 'presence');
  assert.deepEqual(sync.peers.map((p) => p.client), ['bob']);
  await sync.setPresence({ page: 4, cursor: { x: 5, y: 6 } });
  assert.deepEqual(server.presence[0].body, { client: 'me', name: 'Me Too', color: '', page: 4, cursor: { x: 5, y: 6 } });
  assert.equal(server.presence[0].headers.authorization, 'Bearer nxt_1');
  assert.equal(engine.overlap, false);
  sync.close();
  assert.equal(sync.status, 'closed');
  await until(() => st.closed(), 'stream aborted');
  server.close();
});

test('seq advances only after a successful apply; engine calls never overlap', async () => {
  const server = await scriptedServer();
  const engine = stubEngine();
  const sync = new NexPdfSync(engine, common(server));
  const errors = [];
  sync.on('error', (e) => errors.push(e));
  const connected = sync.connect();
  await until(() => server.streams.length === 1, 'stream');
  const st = server.streams[0];
  st.send('hello', { seq: 0 });
  await connected;
  const ch = (id, lamport) => ({ id, type: 'annotation', version: { lamport, client: 'bob' }, deleted: false, data: {} });
  engine.failApply = true;
  st.send('changes', { client: 'bob', seq: 4, changes: [ch('f1', 1)] });
  await until(() => errors.length === 1, 'apply error');
  assert.match(String(errors[0]), /engine failed/);
  assert.equal(sync.seq, 0, 'a failed apply does not advance seq');
  engine.failApply = false;
  // The failed batch is not skipped: the stream is reopened from the old seq.
  await until(() => server.streams.length === 2, 'reopened after the failed apply');
  assert.equal(server.streams[1].query.since, '0');
  const st2 = server.streams[1];
  st2.send('hello', { seq: 0 });
  await until(() => sync.status === 'online', 'online again');
  // Applies and pushes interleave on the wire but run one at a time on the engine.
  for (let i = 0; i < 5; i++) {
    engine.edit(`x${i}`);
    st2.send('changes', { client: 'bob', seq: 10 + i, changes: [ch(`r${i}`, 20 + i)] });
    sync.flush();
  }
  await until(() => sync.seq === 14 && server.pushes.length >= 1, 'all applied');
  await sync.flush();
  assert.equal(engine.overlap, false, 'engine calls overlapped');
  assert.deepEqual(server.pushes.flatMap((p) => p.set.changes.map((c) => c.id)).sort(), ['x0', 'x1', 'x2', 'x3', 'x4']);
  sync.close();
  server.close();
});

test('flush pushes only new local changes over POST and retries after a failure', async () => {
  const server = await scriptedServer();
  const engine = stubEngine();
  const sync = new NexPdfSync(engine, common(server));
  assert.equal(await sync.flush(), null, 'nothing to push');
  assert.equal(server.pushes.length, 0);
  engine.edit('x1');
  engine.edit('x2');
  const r = await sync.flush();
  assert.deepEqual(r.applied, ['x1', 'x2']);
  assert.equal(server.pushes[0].headers['x-client'], 'me');
  assert.equal(server.pushes[0].headers['content-type'], 'application/json');
  assert.equal(sync.pushedClock, 2);
  assert.equal(await sync.flush(), null, 'already pushed');
  engine.edit('x3');
  server.failPush = true;
  await assert.rejects(sync.flush(), /HTTP 500 boom/);
  assert.equal(sync.pushedClock, 2, 'a failed push is not counted');
  server.failPush = false;
  assert.deepEqual((await sync.flush()).applied, ['x3']);
  assert.equal(sync.pushedClock, 3);
  server.close();
});

test('reconnects after the stream ends, resuming from the last seq; a server behind us resets seq', async () => {
  const server = await scriptedServer();
  const sync = new NexPdfSync(stubEngine(), common(server));
  const statuses = [];
  sync.on('status', (s) => statuses.push(s));
  const connected = sync.connect();
  await until(() => server.streams.length === 1, 'stream');
  server.streams[0].send('hello', { seq: 0 });
  await connected;
  server.streams[0].send('changes', { client: 'bob', seq: 8, changes: [] });
  await until(() => sync.seq === 8, 'seq');
  server.streams[0].end();
  await until(() => server.streams.length === 2, 'reconnect');
  assert.equal(server.streams[1].query.since, '8');
  server.streams[1].send('hello', { seq: 8 });
  await until(() => sync.status === 'online', 'online again');
  assert.deepEqual(statuses, ['connecting', 'online', 'offline', 'connecting', 'online']);
  // The server was restored without its log: take everything again.
  server.streams[1].end();
  await until(() => server.streams.length === 3, 'reconnect 2');
  server.streams[2].send('hello', { seq: 2 });
  await until(() => sync.seq === 0, 'seq reset');
  sync.close();
  server.close();
});

test('a rejected token is not retried', async () => {
  const server = await scriptedServer();
  server.streamStatus = 401;
  const sync = new NexPdfSync(stubEngine(), common(server));
  await assert.rejects(sync.connect(), /HTTP 401/);
  assert.equal(sync.status, 'closed');
  await later(null, 30);
  assert.equal(server.streams.length, 0);
  server.close();
});

test('downloadDocument returns base64 and takes the seq from X-Sync-Seq', async () => {
  const server = await scriptedServer();
  const sync = new NexPdfSync(null, common(server, { token: 't' }));
  assert.equal(await sync.downloadDocument(), server.document.toString('base64'));
  assert.equal(sync.seq, 42);
  assert.equal(server.docHeaders.authorization, 'Bearer t');
  await assert.rejects(sync.flush(), /no document attached/);
  const engine = stubEngine();
  await sync.attach(engine);
  assert.equal(engine.clientId, 'me');
  server.close();
});

/** A scripted WebSocket class: sockets are recorded and driven by the test. */
function fakeSockets() {
  const made = [];
  class FakeSocket {
    constructor(url, protocols, options) {
      this.url = url;
      this.protocols = protocols;
      this.options = options;
      this.readyState = 0;
      this.sent = [];
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      made.push(this);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.drop(); }
    accept() { this.readyState = 1; this.onopen?.({}); }
    emit(event, data) { this.onmessage?.({ data: JSON.stringify({ event, data }) }); }
    drop() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({}); }
  }
  return { made, FakeSocket };
}

test('prefers a WebSocket: headers and token subprotocol, pushes and presence over the socket', async () => {
  const server = await scriptedServer();
  const { made, FakeSocket } = fakeSockets();
  const engine = stubEngine();
  const sync = new NexPdfSync(engine, common(server, { url: 'https://h/s/abc', name: 'Me', token: 'nxt_1', WebSocket: FakeSocket }));
  const remote = [];
  sync.on('remote', (r) => remote.push(r));
  const connected = sync.connect();
  assert.equal(made.length, 1);
  const ws = made[0];
  assert.equal(ws.url, 'wss://h/s/abc/api/sync/ws?since=0&client=me&name=Me');
  assert.deepEqual(ws.protocols, ['nexpdf-sync', 'bearer.nxt_1']);
  assert.deepEqual(ws.options, { headers: { 'X-Client': 'me', Authorization: 'Bearer nxt_1' } });
  ws.accept();
  ws.emit('hello', { seq: 2, transport: 'websocket' });
  await connected;
  assert.equal(sync.transport, 'websocket');
  ws.emit('changes', { client: 'bob', seq: 4, changes: [{ id: 'b1', type: 'page', version: { lamport: 3, client: 'bob' }, deleted: false, data: {}, props: { rotate: [3, 'bob'] } }] });
  await until(() => remote.length === 1, 'remote');
  assert.equal(sync.seq, 4);

  engine.edit('x1');
  const pushing = sync.flush();
  await until(() => ws.sent.length === 1, 'push sent');
  const msg = ws.sent[0];
  assert.equal(msg.type, 'push');
  assert.deepEqual(msg.changes.changes.map((c) => c.id), ['x1']);
  ws.emit('pushed', { id: msg.id, status: 200, ok: true, seq: 5, applied: ['x1'], ignored: [], conflicts: [], errors: [] });
  assert.deepEqual((await pushing).applied, ['x1']);
  assert.equal(sync.pushedClock, 4);

  engine.edit('x2');
  const refused = sync.flush();
  await until(() => ws.sent.length === 2, 'second push');
  ws.emit('pushed', { id: ws.sent[1].id, status: 403, ok: false, error: 'read-only access' });
  await assert.rejects(refused, /HTTP 403 read-only/);
  assert.equal(sync.pushedClock, 4);

  await sync.setPresence({ page: 3 });
  assert.deepEqual(ws.sent[2], { type: 'presence', client: 'me', name: 'Me', color: '', page: 3, cursor: null });

  const lost = sync.flush();
  await until(() => ws.sent.length === 4, 'third push');
  ws.drop();
  await assert.rejects(lost, /closed/);
  assert.equal(server.pushes.length + server.presence.length, 0, 'nothing over HTTP');
  sync.close();
  server.close();
});

test('falls back to SSE when the socket never says hello, and stays there', async () => {
  const server = await scriptedServer();
  const { made, FakeSocket } = fakeSockets();
  const sync = new NexPdfSync(stubEngine(), common(server, { WebSocket: FakeSocket }));
  const connected = sync.connect();
  made[0].drop(); // e.g. a proxy without upgrades
  await until(() => server.streams.length === 1, 'SSE stream');
  server.streams[0].send('hello', { seq: 0 });
  await connected;
  assert.equal(sync.transport, 'sse');
  server.streams[0].end();
  await until(() => server.streams.length === 2, 'reconnect');
  assert.equal(made.length, 1);
  sync.close();
  server.close();
});

test('a socket that was online reconnects as a socket', async () => {
  const server = await scriptedServer();
  const { made, FakeSocket } = fakeSockets();
  const sync = new NexPdfSync(stubEngine(), common(server, { WebSocket: FakeSocket }));
  const connected = sync.connect();
  made[0].accept();
  made[0].emit('hello', { seq: 0 });
  await connected;
  made[0].emit('changes', { client: 'bob', seq: 9, changes: [] });
  await until(() => sync.seq === 9, 'seq');
  made[0].drop();
  await until(() => made.length === 2, 'socket reconnect');
  assert.match(made[1].url, /since=9/);
  assert.equal(server.streams.length, 0);
  sync.close();
  server.close();
});

test('a silent stream is taken as dead and reopened from the last seq', async () => {
  const server = await scriptedServer();
  const sync = new NexPdfSync(stubEngine(), common(server, { idleTimeout: 150 }));
  const errors = [];
  sync.on('error', (e) => errors.push(e));
  const connected = sync.connect();
  await until(() => server.streams.length === 1, 'stream');
  server.streams[0].send('hello', { seq: 0 });
  await connected;
  server.streams[0].send('changes', { client: 'bob', seq: 5, changes: [] });
  await until(() => sync.seq === 5, 'seq');
  await until(() => server.streams.length === 2, 'reopened after silence');
  assert.equal(server.streams[1].query.since, '5');
  assert.match(String(errors[0]), /silent/);
  sync.close();
  server.close();
});

test('a push with no answer times out and is sent again by the next flush', async () => {
  const server = await scriptedServer();
  let calls = 0;
  const hang = () => { calls++; return new Promise(() => {}); };
  const engine = stubEngine();
  const sync = new NexPdfSync(engine, common(server, { requestTimeout: 100 }));
  const connected = sync.connect();
  await until(() => server.streams.length === 1, 'stream');
  server.streams[0].send('hello', { seq: 0 });
  await connected;
  engine.edit('x1');
  sync.opts.fetch = hang;
  await assert.rejects(sync.flush(), /no answer/);
  assert.equal(sync.pushedClock, 0);
  sync.opts.fetch = fetch;
  const r = await sync.flush();
  assert.deepEqual(r.applied, ['x1']);
  assert.equal(calls, 1);
  sync.close();
  server.close();
});

test('toBase64 matches Buffer for every length remainder and a large buffer', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 49151, 49152, 49153, 100003]) {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 255;
    assert.equal(toBase64(new Uint8Array(b)), b.toString('base64'), `length ${n}`);
  }
});
