/**
 * A time-stamp authority given by the application: the React Native form of the native SDKs'
 * `nexpdf_set_tsa_callback`.
 *
 *   NexPdf.setTsaCallback(async (request) => {
 *     const res = await fetch('https://tsa.example.com', {
 *       method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body: request,
 *     });
 *     return new Uint8Array(await res.arrayBuffer());
 *   });
 *   const signed = await doc.sign(p12, password, { level: 'B-T' });   // no tsa_url needed
 *
 * How it works: the native module registers the C callback (iOS through the Swift SDK's
 * `NexPdf.setTsaCallback`, Android through `NexPdfTsa.setCallback`). When a NexPDF call needs a
 * time-stamp, the callback runs on the native worker thread inside that call, sends the request
 * to JavaScript as a "NexPdfTsaRequest" event and waits (off the JS thread) until `resolveTsa`
 * brings the answer back, or the timeout passes. The JS thread is never blocked, so the function
 * may await network calls; it must not call NexPDF itself (that call would wait behind the one
 * that is waiting for the time-stamp, until the timeout).
 */
import { NativeEventEmitter, NativeModules, Platform, type EmitterSubscription } from 'react-native';
import { NexPdfError } from './bridge';

/** Gets the DER RFC 3161 TimeStampReq, returns the DER TimeStampResp (or TimeStampToken). */
export type TsaCallback = (request: Uint8Array) => Promise<Uint8Array | ArrayBuffer> | Uint8Array | ArrayBuffer;

export interface TsaOptions {
  /** How long the native side waits for the answer, in milliseconds (default 60000). */
  timeoutMs?: number;
}

interface TsaNative {
  setTsaEnabled(enabled: boolean, timeoutMs: number): Promise<boolean>;
  resolveTsa(id: number, responseBase64: string | null, error: string | null): Promise<boolean> | void;
}

/** The native event that carries a request: `{ id, request }` (request in base64). */
export const TSA_EVENT = 'NexPdfTsaRequest';
const DEFAULT_TIMEOUT_MS = 60000;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX: Record<string, number> = Object.fromEntries([...B64].map((c, i) => [c, i]));

/** @internal */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return out;
}

/** @internal */
export function base64ToBytes(b64: string): Uint8Array {
  const s = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const n = (B64_INDEX[s[i]] << 18) | (B64_INDEX[s[i + 1]] << 12) | ((B64_INDEX[s[i + 2]] ?? 0) << 6) | (B64_INDEX[s[i + 3]] ?? 0);
    out[o++] = (n >> 16) & 255;
    if (i + 2 < s.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < s.length) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

let subscription: EmitterSubscription | null = null;
let current: TsaCallback | null = null;

function native(): TsaNative {
  const n = NativeModules.NexPdf as Partial<TsaNative> | undefined;
  if (!n?.setTsaEnabled || !n.resolveTsa) {
    throw new NexPdfError(`NexPDF native module not linked (${Platform.OS}), or built without the TSA callback. Rebuild the app after installing @nexdevit/nexpdf-react-native.`);
  }
  return n as TsaNative;
}

async function answer(n: TsaNative, fn: TsaCallback, id: number, requestBase64: string): Promise<void> {
  let response: string | null = null;
  let error: string | null = null;
  try {
    const got = await fn(base64ToBytes(requestBase64));
    const bytes = got instanceof Uint8Array ? got : got instanceof ArrayBuffer ? new Uint8Array(got) : null;
    if (!bytes) error = 'the TSA callback must return the time-stamp response bytes (Uint8Array or ArrayBuffer)';
    else if (bytes.length === 0) error = 'the TSA callback returned no bytes';
    else response = bytesToBase64(bytes);
  } catch (e) {
    error = String((e as Error)?.message ?? e) || 'TSA callback failed';
  }
  await n.resolveTsa(id, response, error);
}

/**
 * Registers `fn` process-wide as the time-stamp authority for every call without `tsa_url`:
 * `addDocumentTimestamp(Bytes)`, and `signPkcs12` / `completeExternalSignature` with "level"
 * B-T, B-LT or B-LTA. A thrown error, a rejected promise or an empty answer fails that NexPDF call
 * with "TSA callback failed". `null` unregisters it (time-stamps need `tsa_url` again).
 */
export async function setTsaCallback(fn: TsaCallback | null, options: TsaOptions = {}): Promise<void> {
  if (fn !== null && typeof fn !== 'function') throw new TypeError('setTsaCallback takes a function (request bytes) => response bytes, or null');
  const n = native();
  if (fn === null) {
    current = null;
    subscription?.remove();
    subscription = null;
    await n.setTsaEnabled(false, 0);
    return;
  }
  current = fn;
  if (!subscription) {
    const emitter = new NativeEventEmitter(NativeModules.NexPdf);
    subscription = emitter.addListener(TSA_EVENT, (e: { id: number; request: string }) => {
      const f = current;
      if (!f) {
        void n.resolveTsa(e.id, null, 'no TSA callback registered');
        return;
      }
      void answer(n, f, e.id, e.request);
    });
  }
  await n.setTsaEnabled(true, Math.max(1, Math.round(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
}

/** Same as `setTsaCallback(null)`. */
export function clearTsaCallback(): Promise<void> {
  return setTsaCallback(null);
}
