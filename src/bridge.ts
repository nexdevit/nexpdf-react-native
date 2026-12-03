/** Transport: every call is one JSON string through `nexpdf_invoke` (iOS and Android). */
import { NativeModules, Platform } from 'react-native';
import type { PdfDocument as Doc } from './index';
import { withTimeout } from './timeout';

interface NexPdfNative {
  invoke(requestJson: string): Promise<string>;
}

const Native: NexPdfNative | undefined = NativeModules.NexPdf;

let docFactory: ((id: number) => Doc) | null = null;
/** @internal */
export function setDocumentFactory(f: (id: number) => Doc): void { docFactory = f; }

export class NexPdfError extends Error {
  readonly license: boolean;
  constructor(message: string) {
    super(message);
    this.name = 'NexPdfError';
    this.license = /licen[cs]e/i.test(message);
  }
}

let callTimeoutMs = 120_000;
/**
 * How long a call waits for the native side before it fails, in ms (default 120000; 0 = no limit).
 * The call itself keeps running on the native worker; only the wait ends. Long jobs (OCR of a big
 * document, conversions) may need a higher value.
 */
export function setCallTimeout(ms: number): void { callTimeoutMs = ms; }

/** @internal */
export async function call<T>(fn: string, args: unknown[]): Promise<T> {
  if (!Native) {
    throw new NexPdfError(`NexPDF native module not linked (${Platform.OS}). Rebuild the app after installing @nexdevit/nexpdf-react-native.`);
  }
  const raw = await withTimeout(Native.invoke(JSON.stringify({ fn, args })), callTimeoutMs,
    () => new NexPdfError(`NexPDF call "${fn}" did not answer within ${Math.round(callTimeoutMs / 1000)} s (see NexPdf.setCallTimeout)`));
  const reply = JSON.parse(raw);
  if (!reply.ok) throw new NexPdfError(reply.error);
  return reply.result as T;
}

/** @internal */
export async function wrapDoc(fn: string, args: unknown[]): Promise<Doc> {
  const id = await call<number>(fn, args);
  if (!docFactory) throw new NexPdfError('NexPDF not initialised');
  return docFactory(id);
}

export type PdfDocument = Doc;
