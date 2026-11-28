/**
 * The ready-made native reader (the same screen as the NexPDF iOS / Android SDKs), customised with
 * the shared UI configuration (sdks/ui-config/schema.json):
 *
 *   const sub = NexPdfReader.addListener('customItemTapped', ({ id }) => { ... });
 *   await NexPdfReader.open({ document: base64Pdf, fileName: 'contract.pdf', config: {
 *     modeConfig: { availableModes: ['viewer', 'annotations'] },
 *     toolbarConfig: { customItems: [{ id: 'send', title: 'Send', icon: 'send', location: 'top' }] },
 *     globalConfig: { accentColor: '#0F766E', language: 'pt' },
 *   }});
 */
import { NativeEventEmitter, NativeModules, Platform, type EmitterSubscription } from 'react-native';
import { NexPdfError } from './bridge';
import type { NexPdfReaderEvents, NexPdfUIConfig } from './ui-config';

interface ReaderNative {
  openReader(documentBase64: string | null, fileName: string, configJson: string): Promise<boolean>;
  closeReader(): Promise<boolean>;
}

const Native: (ReaderNative & object) | undefined = NativeModules.NexPdf;
const emitter = Native ? new NativeEventEmitter(NativeModules.NexPdf) : null;
const EVENT = 'NexPdfReaderEvent';

export interface OpenReaderOptions {
  /** The PDF (or DOCX / XLSX / PPTX) as base64. Omitted: the reader opens empty, with its Open button. */
  document?: string;
  fileName?: string;
  config?: NexPdfUIConfig;
}

export const NexPdfReader = {
  /** Presents the reader full screen. Resolves once it is shown; listen for `closed` to know when it is dismissed. */
  async open(options: OpenReaderOptions = {}): Promise<void> {
    if (!Native?.openReader) {
      throw new NexPdfError(`NexPDF native module not linked (${Platform.OS}). Rebuild the app after installing @nexdevit/nexpdf-react-native.`);
    }
    await Native.openReader(options.document ?? null, options.fileName ?? 'document.pdf', JSON.stringify(options.config ?? {}));
  },
  /** Closes the reader if it is open. */
  async close(): Promise<void> {
    await Native?.closeReader?.();
  },
  /** Subscribes to one reader event. Call `.remove()` on the result to stop. */
  addListener<K extends keyof NexPdfReaderEvents>(type: K, listener: (data: NexPdfReaderEvents[K]) => void): EmitterSubscription {
    if (!emitter) throw new NexPdfError('NexPDF native module not linked');
    return emitter.addListener(EVENT, (e: { type: string; data: string }) => {
      if (e.type === type) listener(JSON.parse(e.data || '{}'));
    });
  },
};
