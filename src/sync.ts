/**
 * Real-time collaboration with a NexPDF WebViewer server (`/api/sync/*`) for React Native: every
 * annotation, comment, form value, bookmark and page change made in a document is pushed to the
 * server, and changes from other people are applied as they happen. Same protocol and shape as
 * the web / Node.js client (sdks/web/src/sync.ts), with the engine behind the native bridge
 * (every call is a Promise) and React Native's networking:
 *   - WebSocket (`/api/sync/ws`): the global `WebSocket`, which takes headers
 *     (`new WebSocket(url, protocols, { headers })`), so the token goes as `Authorization` too;
 *   - Server-Sent Events (`/api/sync/stream`) when the socket cannot be opened: React Native's
 *     `fetch` has no streaming body, so the stream is read from `XMLHttpRequest`'s growing
 *     `responseText`; pushes and presence then go as POST with `fetch`.
 *
 *   import { NexPdf, NexPdfSync } from '@nexdevit/nexpdf-react-native';
 *   const sync = new NexPdfSync(null, { url: base, name: 'Ana', token });
 *   const doc = await NexPdf.open(await sync.downloadDocument());   // base64, sets sync.seq
 *   await sync.attach(doc);
 *   sync.on('remote', () => redraw());
 *   sync.on('presence', (peers) => showCursors(peers));
 *   await sync.connect();
 *   // after a local edit (or let the timer do it):
 *   await sync.flush();
 *
 * `base` is the server URL (local mode) or a session URL `https://host/s/<id>`. Changes travel as
 * NexPDF Sync JSON (crates/nexpdf-annot/SYNC.md); conflicts are resolved by the engine (last
 * writer wins per property) the same way on every copy.
 *
 * Erasable TypeScript only, no React Native import: the tests run it under Node.js.
 */

/** The engine calls the client uses (a `PdfDocument`, or anything with the same methods). */
export interface SyncEngine {
  syncSetClientId(clientId: string): Promise<unknown> | unknown;
  syncExportLocalJson(sinceVersion: number): Promise<string> | string;
  syncApplyJson(changesJson: string): Promise<string> | string;
}

export interface SyncVersion { lamport: number; client: string }
export interface SyncChange {
  id: string;
  type: 'annotation' | 'comment' | 'field' | 'bookmark' | 'page' | 'object';
  version: SyncVersion;
  deleted: boolean;
  hash?: string;
  data: Record<string, unknown>;
  /** Version of each property, `[lamport, client]` (omitted: all at `version`). */
  props?: Record<string, [number, string]>;
  /** Version of the latest deletion, `[lamport, client]`. */
  del?: [number, string];
}
export interface SyncChangeSet { format?: string; client?: string; clock?: number; seq?: number; reset?: boolean; changes: SyncChange[] }
export interface SyncApplyReport {
  ok: boolean;
  clock: number;
  applied: string[];
  ignored: string[];
  conflicts: { id: string; winner: 'local' | 'remote'; local: SyncVersion; remote: SyncVersion }[];
  errors: { id: string; error: string }[];
}
export interface SyncPushResult {
  ok: boolean;
  /** HTTP status of the push (also set on WebSocket replies). */
  status?: number;
  seq: number;
  applied: string[];
  ignored: string[];
  conflicts: { id: string; current: SyncVersion }[];
  errors: { id: string; error: string }[];
}
export interface SyncPeer { client: string; name: string; color: string; page: number; cursor: { x: number; y: number } | null; user: string }
export type SyncStatus = 'connecting' | 'online' | 'offline' | 'closed';
export type SyncTransport = 'auto' | 'websocket' | 'sse';

/** The part of React Native's `WebSocket` the client uses. */
export interface SyncSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SyncSocketConstructor = new (url: string, protocols?: string[], options?: { headers?: Record<string, string> }) => SyncSocket;

/** The part of `XMLHttpRequest` the client uses (the SSE stream and the document download). */
export interface SyncXhr {
  readonly readyState: number;
  readonly status: number;
  readonly responseText: string;
  readonly response: unknown;
  responseType: string;
  onreadystatechange: ((ev: unknown) => void) | null;
  onprogress: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  getResponseHeader(name: string): string | null;
  send(body?: string | null): void;
  abort(): void;
}
export type SyncXhrConstructor = new () => SyncXhr;

/** The part of `fetch` the client uses (POST of pushes and presence). */
export type SyncFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface SyncOptions {
  /** Server base URL: `https://host` (local mode) or `https://host/s/<session id>`. */
  url: string;
  /** Stable id of this device ([A-Za-z0-9-_.:@], at most 64). Random when omitted. */
  clientId?: string;
  /** Shown to the others (the server uses the token's name when it has one). */
  name?: string;
  /** `#RRGGBB` for this person's cursor and selection. */
  color?: string;
  /** Session token, sent as `Authorization: Bearer` (and the `bearer.<token>` subprotocol). */
  token?: string;
  /** Sequence to catch up from (a previous `seq`); 0 = everything. */
  since?: number;
  /** How often local edits are looked for and pushed, in ms (0 = only on `flush()`). Default 1000. */
  flushInterval?: number;
  /** First reconnect delay in ms (doubles up to 30 s). Default 1000. */
  reconnectDelay?: number;
  /** `'auto'` (default): WebSocket, else SSE + POST. */
  transport?: SyncTransport;
  /**
   * A connection that delivers nothing for this long, in ms, is taken as dead and reopened from
   * `seq` (the server pings every 15 s; a WebSocket is also sent a presence heartbeat, which the
   * server echoes, because React Native hides ping frames). 0 = off. Default 45000.
   */
  idleTimeout?: number;
  /** A push, presence or document request with no answer within this many ms fails (a push is sent again by the next `flush()`). 0 = no limit. Default 30000. */
  requestTimeout?: number;
  /** `WebSocket` to use (default: the global one; `null`: none, SSE only). */
  WebSocket?: SyncSocketConstructor | null;
  /** `XMLHttpRequest` to use (default: the global one). */
  XMLHttpRequest?: SyncXhrConstructor;
  /** `fetch` to use (default: the global one). */
  fetch?: SyncFetch;
}

type Handlers = {
  remote: (report: SyncApplyReport, changes: SyncChangeSet) => void;
  pushed: (result: SyncPushResult) => void;
  conflict: (conflicts: SyncApplyReport['conflicts'] | SyncPushResult['conflicts']) => void;
  presence: (peers: SyncPeer[]) => void;
  status: (status: SyncStatus) => void;
  /** The server's document was replaced: `downloadDocument()` again, open it and `attach` it. */
  reload: (seq: number) => void;
  error: (error: unknown) => void;
};

/** Incremental `text/event-stream` parser. */
export class SseParser {
  private buf = '';
  private event = '';
  private data: string[] = [];
  private readonly onEvent: (event: string, data: string) => void;

  constructor(onEvent: (event: string, data: string) => void) {
    this.onEvent = onEvent;
  }

  push(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.search(/\r\n|\r|\n/)) >= 0) {
      const line = this.buf.slice(0, nl);
      const len = this.buf.startsWith('\r\n', nl) ? 2 : 1;
      // A lone '\r' at the end may be the first half of '\r\n': wait for more.
      if (len === 1 && this.buf[nl] === '\r' && nl === this.buf.length - 1) break;
      this.buf = this.buf.slice(nl + len);
      this.line(line);
    }
  }

  private line(line: string): void {
    if (line === '') {
      if (this.data.length) this.onEvent(this.event || 'message', this.data.join('\n'));
      this.event = '';
      this.data = [];
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
  }
}

const randomId = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // RFC 4122 version 4 from Math.random (React Native has no crypto without a polyfill).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 3) | 8).toString(16);
  });
};

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// Two output characters per 12 bits: three bytes take two lookups, not four string appends.
let PAIRS: string[] | null = null;
const pairs = (): string[] => {
  if (!PAIRS) {
    PAIRS = new Array<string>(4096);
    for (let i = 0; i < 4096; i++) PAIRS[i] = B64[i >> 6] + B64[i & 63];
  }
  return PAIRS;
};

/**
 * Base64 of bytes (the bridge's format for PDF data). Built in 48 KB pieces so a large document
 * does not become one long chain of string appends on the JS thread.
 */
export function toBase64(bytes: Uint8Array): string {
  const t = pairs();
  const whole = bytes.length - (bytes.length % 3);
  const parts: string[] = [];
  const PIECE = 49152; // a multiple of 3
  for (let start = 0; start < whole; start += PIECE) {
    const end = Math.min(start + PIECE, whole);
    const out: string[] = [];
    for (let i = start; i < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out.push(t[n >> 12] + t[n & 4095]);
    }
    parts.push(out.join(''));
  }
  const rest = bytes.length - whole;
  if (rest) {
    const n = (bytes[whole] << 16) | ((rest > 1 ? bytes[whole + 1] : 0) << 8);
    parts.push(B64[n >> 18] + B64[(n >> 12) & 63] + (rest > 1 ? B64[(n >> 6) & 63] : '=') + '=');
  }
  return parts.join('');
}

/** The stream is reopened (from the last seq) once this much text has arrived on it. */
const STREAM_RECYCLE_CHARS = 4 * 1024 * 1024;

/** Keeps one engine document in sync with a NexPDF server. */
export class NexPdfSync {
  readonly clientId: string;
  /** Last server sequence seen (pass it as `since` to resume). */
  seq: number;
  /** Lamport clock of the last successful push (local changes after it are pending). */
  pushedClock = 0;
  peers: SyncPeer[] = [];
  status: SyncStatus = 'closed';
  /** The transport of the current connection. */
  transport: 'websocket' | 'sse' | null = null;

  private engine: SyncEngine | null = null;
  private readonly opts: SyncOptions;
  private readonly base: string;
  private readonly handlers: { [K in keyof Handlers]: Set<Handlers[K]> } = {
    remote: new Set(), pushed: new Set(), conflict: new Set(), presence: new Set(), status: new Set(), reload: new Set(), error: new Set(),
  };
  private queue: Promise<unknown> = Promise.resolve();
  private xhr: SyncXhr | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private closed = true;
  private delay: number;
  private socket: SyncSocket | null = null;
  /** The socket never got to `hello` in this session (`auto` then stays on SSE). */
  private socketFailed = false;
  private requests = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>();
  private nextRequest = 1;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastSeen = Date.now();
  /** A batch from the server failed to apply: later ones wait for the resend from the old `seq`. */
  private applyFailed = false;
  private presenceState: { page: number; cursor: { x: number; y: number } | null } = { page: 0, cursor: null };

  /** `doc` may be null until the document is downloaded and opened (then `attach` it). */
  constructor(doc: SyncEngine | null, options: SyncOptions) {
    this.opts = options;
    this.base = options.url.replace(/\/+$/, '');
    this.clientId = options.clientId ?? randomId();
    this.seq = options.since ?? 0;
    this.delay = options.reconnectDelay ?? 1000;
    if (doc) this.attach(doc).catch((e) => this.emit('error', e));
  }

  on<K extends keyof Handlers>(event: K, handler: Handlers[K]): () => void {
    this.handlers[event].add(handler);
    return () => this.handlers[event].delete(handler);
  }

  private emit<K extends keyof Handlers>(event: K, ...args: Parameters<Handlers[K]>): void {
    for (const h of this.handlers[event]) {
      try {
        (h as (...a: Parameters<Handlers[K]>) => void)(...args);
      } catch (e) {
        if (event !== 'error') this.emit('error', e);
      }
    }
  }

  private setStatus(s: SyncStatus): void {
    if (s !== this.status) {
      this.status = s;
      this.emit('status', s);
    }
  }

  private headers(json = false): Record<string, string> {
    const h: Record<string, string> = { 'X-Client': this.clientId };
    if (this.opts.token) h.Authorization = `Bearer ${this.opts.token}`;
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  private fetcher(): SyncFetch {
    const f = this.opts.fetch ?? (globalThis as { fetch?: SyncFetch }).fetch;
    if (!f) throw new Error('NexPdfSync: no fetch (pass options.fetch)');
    return f;
  }

  private xhrClass(): SyncXhrConstructor {
    const X = this.opts.XMLHttpRequest ?? (globalThis as { XMLHttpRequest?: SyncXhrConstructor }).XMLHttpRequest;
    if (!X) throw new Error('NexPdfSync: no XMLHttpRequest (pass options.XMLHttpRequest)');
    return X;
  }

  private needEngine(): SyncEngine {
    if (!this.engine) throw new Error('NexPdfSync: no document attached');
    return this.engine;
  }

  /** Runs engine work one call at a time (pushes and applies never interleave). */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Runs `fn` between the client's own engine calls (an edit, or reading the document while
   * remote changes arrive): the same queue as pushes and applies.
   */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.serial(fn);
  }

  private touch(): void {
    this.lastSeen = Date.now();
  }

  /** Starts the dead-connection check for the connection just opened; `drop` ends it. */
  private watch(drop: () => void, heartbeat?: () => void): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.touch();
    const limit = this.opts.idleTimeout ?? 45_000;
    if (limit <= 0) return;
    const w = setInterval(() => {
      if (Date.now() - this.lastSeen >= limit) {
        clearInterval(w);
        if (this.watchdog === w) this.watchdog = null;
        this.emit('error', new Error('sync connection silent: reconnecting'));
        drop();
      } else {
        heartbeat?.();
      }
    }, Math.max(20, Math.floor(limit / 3)));
    this.watchdog = w;
  }

  private stopWatch(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
  }

  private withTimeout<T>(p: Promise<T>, what: string, onTimeout?: () => void): Promise<T> {
    const limit = this.opts.requestTimeout ?? 30_000;
    if (limit <= 0) return p;
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => {
        onTimeout?.();
        reject(new Error(`${what}: no answer in ${Math.round(limit / 1000)} s`));
      }, limit);
      p.then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); },
      );
    });
  }

  /** Drops the connection so the server resends from `seq` (a failed batch did not move it). */
  private resync(): void {
    if (this.closed) return;
    this.stopWatch();
    try {
      this.xhr?.abort();
    } catch {
      // already done
    }
    try {
      this.socket?.close(4000);
    } catch {
      // already closing
    }
  }

  /** Opens the change stream; resolves once the server said hello. Reconnects by itself. */
  connect(): Promise<void> {
    this.closed = false;
    if (this.opts.flushInterval !== 0 && !this.timer) {
      this.timer = setInterval(() => {
        if (this.status === 'online' && this.engine) this.flush().catch((e) => this.emit('error', e));
      }, this.opts.flushInterval ?? 1000);
    }
    return new Promise((resolve, reject) => {
      let first = true;
      const settle = (err?: unknown) => {
        if (!first) return;
        first = false;
        if (err) reject(err);
        else resolve();
      };
      this.open(settle);
    });
  }

  private query(): string {
    const q = [`since=${this.seq}`, `client=${encodeURIComponent(this.clientId)}`];
    if (this.opts.name) q.push(`name=${encodeURIComponent(this.opts.name)}`);
    if (this.opts.color) q.push(`color=${encodeURIComponent(this.opts.color)}`);
    return q.join('&');
  }

  private open(settle: (err?: unknown) => void): void {
    if (this.closed) return;
    this.setStatus('connecting');
    const mode = this.opts.transport ?? 'auto';
    const WS = this.opts.WebSocket === undefined ? (globalThis as { WebSocket?: SyncSocketConstructor }).WebSocket : this.opts.WebSocket;
    if (mode === 'websocket' && !WS) {
      settle(new Error('NexPdfSync: no WebSocket in this runtime (pass options.WebSocket)'));
      this.close();
      return;
    }
    if (WS && (mode === 'websocket' || (mode === 'auto' && !this.socketFailed))) this.openSocket(WS, settle);
    else this.openStream(settle);
  }

  private openSocket(WS: SyncSocketConstructor, settle: (err?: unknown) => void): void {
    const url = `${this.base.replace(/^http/i, 'ws')}/api/sync/ws?${this.query()}`;
    const protocols = ['nexpdf-sync'];
    if (this.opts.token) protocols.push(`bearer.${this.opts.token}`);
    let ws: SyncSocket;
    try {
      ws = new WS(url, protocols, { headers: this.headers() });
    } catch (e) {
      this.socketFailed = true;
      this.emit('error', e);
      this.openStream(settle);
      return;
    }
    this.socket = ws;
    let hello = false;
    this.applyFailed = false;
    this.watch(
      () => {
        try {
          ws.close(4000);
        } catch {
          // already closing
        }
        // A socket that never answers may never report the close: carry on from here.
        setTimeout(() => { if (this.socket === ws) ws.onclose?.({}); }, 1000);
      },
      () => {
        if (ws.readyState === 1 && hello) {
          try {
            ws.send(JSON.stringify({ type: 'presence', client: this.clientId, name: this.opts.name ?? '', color: this.opts.color ?? '', ...this.presenceState }));
          } catch {
            // the next check drops it
          }
        }
      },
    );
    ws.onmessage = (m) => {
      this.touch();
      let v: { event?: string; data?: any };
      try {
        v = JSON.parse(String(m.data));
      } catch (e) {
        this.emit('error', e);
        return;
      }
      if (v.event === 'pushed') {
        const r = this.requests.get(v.data?.id);
        if (r) {
          this.requests.delete(v.data.id);
          r.resolve(v.data);
        }
        return;
      }
      if (v.event === 'hello') {
        hello = true;
        this.transport = 'websocket';
        this.delay = this.opts.reconnectDelay ?? 1000;
        this.setStatus('online');
        settle();
      }
      if (v.event) this.handleEvent(v.event, v.data);
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (this.socket !== ws) return; // already handled
      this.socket = null;
      this.stopWatch();
      this.transport = null;
      for (const r of this.requests.values()) r.reject(new Error('sync socket closed'));
      this.requests.clear();
      if (this.closed) return;
      if (!hello && (this.opts.transport ?? 'auto') === 'auto') {
        // Upgrades blocked, or the server refused (the SSE request will say why).
        this.socketFailed = true;
        this.openStream(settle);
        return;
      }
      this.reconnect(settle);
    };
  }

  private openStream(settle: (err?: unknown) => void): void {
    let xhr: SyncXhr;
    try {
      xhr = new (this.xhrClass())();
    } catch (e) {
      settle(e);
      this.close();
      return;
    }
    this.xhr = xhr;
    this.applyFailed = false;
    let seen = 0;
    let done = false;
    const parser = new SseParser((ev, data) => {
      if (ev === 'hello') {
        this.transport = 'sse';
        this.delay = this.opts.reconnectDelay ?? 1000;
        this.setStatus('online');
        settle();
      }
      this.handleEvent(ev, data);
    });
    const finish = (err?: Error & { fatal?: boolean }, recycle = false) => {
      if (done) return;
      done = true;
      if (this.xhr === xhr) {
        this.xhr = null;
        this.stopWatch();
      }
      if (this.closed) return;
      this.transport = null;
      if (recycle) {
        this.open(settle);
      } else if (!err || this.applyFailed) {
        // Ended, or dropped on purpose to resend a failed batch: not an error of its own.
        this.reconnect(settle);
      } else {
        this.emit('error', err);
        if (err.fatal) {
          settle(err);
          this.close();
        } else {
          this.reconnect(settle);
        }
      }
    };
    const stop = (err?: Error & { fatal?: boolean }, recycle = false) => {
      finish(err, recycle);
      try {
        xhr.abort();
      } catch {
        // already done
      }
    };
    this.watch(() => stop(new Error('sync stream: silent')));
    const drain = () => {
      if (done) return;
      this.touch();
      if (xhr.readyState >= 2 && xhr.status !== 200 && xhr.status !== 0) {
        const err = new Error(`sync stream: HTTP ${xhr.status}`) as Error & { fatal?: boolean };
        // Bad token, read-only, unlicensed or no such session: retrying will not help.
        err.fatal = [401, 402, 403, 404].includes(xhr.status);
        stop(err);
        return;
      }
      if (xhr.readyState < 3) return;
      const text = xhr.responseText ?? '';
      if (text.length > seen) {
        const chunk = text.slice(seen);
        seen = text.length;
        parser.push(chunk);
      }
      // responseText only grows: start a fresh request (from the last seq) now and then.
      if (seen > STREAM_RECYCLE_CHARS && xhr.readyState === 3) stop(undefined, true);
    };
    xhr.onprogress = drain;
    xhr.onreadystatechange = () => {
      drain();
      if (xhr.readyState === 4) finish(xhr.status === 0 ? new Error('sync stream: connection failed') : undefined);
    };
    xhr.onerror = () => finish(new Error('sync stream: connection failed'));
    try {
      xhr.open('GET', `${this.base}/api/sync/stream?${this.query()}`);
      const h = { ...this.headers(), Accept: 'text/event-stream' };
      for (const [k, v] of Object.entries(h)) xhr.setRequestHeader(k, v);
      xhr.send();
    } catch (e) {
      finish(e as Error);
    }
  }

  private reconnect(settle: (err?: unknown) => void): void {
    if (this.closed) return;
    this.setStatus('offline');
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, 30_000);
    this.retry = setTimeout(() => this.open(settle), wait);
  }

  /** Handles one server event, its data as JSON text or parsed (exposed for custom transports and tests). */
  handleEvent(event: string, data: unknown): Promise<void> | void {
    let v: any = data;
    if (typeof data === 'string') {
      try {
        v = JSON.parse(data);
      } catch (e) {
        this.emit('error', e);
        return;
      }
    }
    if (event === 'error') {
      this.emit('error', new Error(`sync server: ${v?.error ?? 'error'}`));
      return;
    }
    if (event === 'changes') {
      const p = this.applyRemote(v as SyncChangeSet);
      p.catch((e) => this.emit('error', e));
      return p;
    }
    if (event === 'presence') {
      this.peers = ((v.peers ?? []) as SyncPeer[]).filter((p) => p.client !== this.clientId);
      this.emit('presence', this.peers);
    } else if (event === 'reload') {
      this.seq = Math.max(this.seq, Number(v.seq) || 0);
      this.emit('reload', this.seq);
    } else if (event === 'hello' && typeof v.seq === 'number' && v.seq < this.seq) {
      // The server lost changes we saw (restored without its log): take everything again.
      this.seq = 0;
    }
  }

  /** Applies a batch from the server (skipping our own echoes) and advances `seq` once applied. */
  applyRemote(set: SyncChangeSet): Promise<void> {
    return this.serial(async () => {
      const changes = (set.changes ?? []).filter((c) => c.version?.client !== this.clientId);
      if (this.applyFailed) return; // wait for the resend from the old seq
      if (changes.length) {
        const out = { ...set, changes };
        let text: string;
        try {
          text = await this.needEngine().syncApplyJson(JSON.stringify(out));
        } catch (e) {
          // Do not move seq past a batch that was not applied: reconnect and take it again.
          this.applyFailed = true;
          this.resync();
          throw e;
        }
        const report = JSON.parse(text) as SyncApplyReport;
        if (report.conflicts?.length) this.emit('conflict', report.conflicts);
        this.emit('remote', report, out);
      }
      if (typeof set.seq === 'number') this.seq = Math.max(this.seq, set.seq);
    });
  }

  /** Pushes local changes made since the last push. Resolves to `null` when there were none. */
  flush(): Promise<SyncPushResult | null> {
    return this.serial(async () => {
      const set = JSON.parse(await this.needEngine().syncExportLocalJson(this.pushedClock)) as SyncChangeSet;
      if (!set.changes?.length) {
        if (typeof set.clock === 'number') this.pushedClock = Math.max(this.pushedClock, set.clock);
        return null;
      }
      let status: number;
      let result: SyncPushResult;
      const ws = this.socket;
      if (ws && ws.readyState === 1 && this.transport === 'websocket') {
        const id = this.nextRequest++;
        const reply = new Promise<any>((resolve, reject) => this.requests.set(id, { resolve, reject }));
        ws.send(JSON.stringify({ type: 'push', id, changes: set }));
        result = (await this.withTimeout(reply, 'sync push', () => this.requests.delete(id))) as SyncPushResult;
        status = result.status ?? 200;
      } else {
        const [res, text] = await this.withTimeout(
          (async () => {
            const r = await this.fetcher()(`${this.base}/api/sync/push`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(set) });
            return [r, await r.text()] as const;
          })(),
          'sync push',
        );
        try {
          result = JSON.parse(text) as SyncPushResult;
        } catch {
          result = { ok: false, error: text.slice(0, 200) } as unknown as SyncPushResult;
        }
        status = res.status;
      }
      if (status !== 200 || !result.ok) throw new Error(`sync push: HTTP ${status} ${(result as { error?: string }).error ?? ''}`.trim());
      // Only now are these changes safe on the server.
      this.pushedClock = Math.max(this.pushedClock, set.clock ?? 0);
      if (result.conflicts?.length) this.emit('conflict', result.conflicts);
      this.emit('pushed', result);
      return result;
    });
  }

  /** Shares where this person is (page, and a cursor in PDF points or null). */
  async setPresence(p: { page?: number; cursor?: { x: number; y: number } | null }): Promise<void> {
    this.presenceState = { page: p.page ?? this.presenceState.page, cursor: p.cursor === undefined ? this.presenceState.cursor : p.cursor };
    const msg = { client: this.clientId, name: this.opts.name ?? '', color: this.opts.color ?? '', ...this.presenceState };
    const ws = this.socket;
    if (ws && ws.readyState === 1 && this.transport === 'websocket') {
      ws.send(JSON.stringify({ type: 'presence', ...msg }));
      return;
    }
    const res = await this.withTimeout(
      this.fetcher()(`${this.base}/api/sync/presence`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(msg) }),
      'sync presence',
    );
    if (!res.ok) throw new Error(`sync presence: HTTP ${res.status}`);
  }

  /**
   * The server's current document as base64 (what `NexPdf.open` takes): the start point for a
   * new copy, or after `reload`. Sets `seq` to the document's sequence.
   */
  downloadDocument(): Promise<string> {
    let current: SyncXhr | null = null;
    return this.withTimeout(this.downloadNow((x) => (current = x)), 'sync document', () => {
      try {
        current?.abort();
      } catch {
        // already done
      }
    });
  }

  private downloadNow(track: (xhr: SyncXhr) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      let xhr: SyncXhr;
      try {
        xhr = new (this.xhrClass())();
        track(xhr);
        xhr.open('GET', `${this.base}/api/sync/document`);
        xhr.responseType = 'arraybuffer';
        for (const [k, v] of Object.entries(this.headers())) xhr.setRequestHeader(k, v);
      } catch (e) {
        reject(e);
        return;
      }
      xhr.onerror = () => reject(new Error('sync document: connection failed'));
      xhr.onreadystatechange = () => {
        if (xhr.readyState !== 4) return;
        if (xhr.status !== 200) {
          reject(new Error(xhr.status ? `sync document: HTTP ${xhr.status}` : 'sync document: connection failed'));
          return;
        }
        const seq = Number(xhr.getResponseHeader('X-Sync-Seq'));
        if (xhr.getResponseHeader('X-Sync-Seq') != null && Number.isFinite(seq)) this.seq = seq;
        resolve(toBase64(new Uint8Array(xhr.response as ArrayBuffer)));
      };
      xhr.send();
    });
  }

  /**
   * Switches to another engine document (the first one, or one reopened after `reload`); local
   * changes of the new document count as not pushed.
   */
  attach(doc: SyncEngine): Promise<void> {
    return this.serial(async () => {
      this.engine = doc;
      this.pushedClock = 0;
      await doc.syncSetClientId(this.clientId);
    });
  }

  /** Stops syncing (pending local edits stay in the document; call `flush()` first to send them). */
  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.timer = this.retry = null;
    this.stopWatch();
    const xhr = this.xhr;
    this.xhr = null;
    try {
      xhr?.abort();
    } catch {
      // already done
    }
    const ws = this.socket;
    this.socket = null;
    this.transport = null;
    try {
      ws?.close(1000);
    } catch {
      // already closing
    }
    this.setStatus('closed');
  }
}
