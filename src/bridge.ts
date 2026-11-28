/** Transport: every call is one JSON string through `nexpdf_invoke` (iOS and Android). */
import { NativeModules, Platform } from 'react-native';
import type { PdfDocument as Doc } from './index';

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

/** @internal */
export async function call<T>(fn: string, args: unknown[]): Promise<T> {
  if (!Native) {
    throw new NexPdfError(`NexPDF native module not linked (${Platform.OS}). Rebuild the app after installing @nexdevit/nexpdf-react-native.`);
  }
  const reply = JSON.parse(await Native.invoke(JSON.stringify({ fn, args })));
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
