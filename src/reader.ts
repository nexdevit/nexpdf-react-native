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
 *
 * Large documents: pass `documentPath` (a path or `file://` URI; on Android also `content://`)
 * instead of `document`, and ask `openForResult` for `result: 'file'`, so the PDF never crosses
 * the bridge as base64.
 */
import { NativeEventEmitter, NativeModules, Platform, type EmitterSubscription } from 'react-native';
import { NexPdfError } from './bridge';
import type { NexPdfReaderEvents, NexPdfUIConfig } from './ui-config';

interface ReaderNative {
  openReader(documentBase64: string | null, fileName: string, configJson: string): Promise<boolean>;
  closeReader(): Promise<boolean>;
  openReaderForResult(documentBase64: string | null, fileName: string, configJson: string): Promise<{ modified: boolean; fileName?: string; path?: string }>;
  openReaderPath(documentPath: string, fileName: string, configJson: string): Promise<boolean>;
  openReaderPathForResult(documentPath: string, fileName: string, configJson: string): Promise<{ modified: boolean; fileName?: string; path?: string }>;
  readResultFile(path: string): Promise<string>;
  discardResultFile(path: string): Promise<boolean>;
}

const Native: (ReaderNative & object) | undefined = NativeModules.NexPdf;
const emitter = Native ? new NativeEventEmitter(NativeModules.NexPdf) : null;
const EVENT = 'NexPdfReaderEvent';

/**
 * The file name in a path or URI: the last segment, percent-escapes decoded for URIs (an Android
 * `content://…/primary%3ADownload%2Fa.pdf` gives `a.pdf`), the query and fragment dropped.
 */
/** @internal */
export function fileNameOf(pathOrUri: string): string {
  const isUri = /^[a-z][a-z0-9+.-]+:/i.test(pathOrUri);
  let last = (isUri ? pathOrUri.split(/[?#]/)[0] : pathOrUri).split(/[\\/]/).filter(Boolean).pop() ?? '';
  if (isUri) {
    try { last = decodeURIComponent(last); } catch { /* keep it as it is */ }
    last = last.split(/[\\/:]/).filter(Boolean).pop() ?? '';
  }
  return last || 'document.pdf';
}

export interface OpenReaderOptions {
  /** The PDF (or DOCX / XLSX / PPTX) as base64. Omitted: the reader opens empty, with its Open button. */
  document?: string;
  /**
   * The document as a file instead of base64: a path or a `file://` URI (on Android also a
   * `content://` URI). The native side reads it, so nothing crosses the bridge. Not with `document`.
   */
  documentPath?: string;
  fileName?: string;
  config?: NexPdfUIConfig;
}

/** How `openForResult` hands the edited document back. */
export interface OpenForResultOptions extends OpenReaderOptions {
  /**
   * `'base64'` (default): `document` holds the bytes and the temporary file is deleted.
   * `'file'`: `path` names the saved PDF in the app's cache directory and nothing crosses the
   * bridge; it is yours to open (`NexPdf.openFile`), move or copy, and then remove with
   * `NexPdfReader.discardResult(path)`.
   */
  result?: 'base64' | 'file';
}

/** What the reader hands back when it closes (see `NexPdfReader.openForResult`). */
export interface ReaderResult {
  /** The document's file name. */
  fileName: string;
  /** The document was changed in the reader (an edit, undo/redo, OCR, a signature). */
  modified: boolean;
  /**
   * The saved PDF as base64, with every change applied; `null` when `modified` is false (keep your
   * own copy) or when the result was asked for as a file. Read from a temporary file, which is deleted.
   */
  document: string | null;
  /** With `result: 'file'`: the saved PDF in the app's cache directory; `null` when `modified` is false. */
  path: string | null;
}

function checkSource(options: OpenReaderOptions): string | null {
  if (options.document != null && options.documentPath != null) {
    throw new NexPdfError('pass either document (base64) or documentPath, not both');
  }
  if (options.documentPath != null && options.documentPath === '') throw new NexPdfError('documentPath is empty');
  return options.documentPath ?? null;
}

function notLinked(): NexPdfError {
  return new NexPdfError(`NexPDF native module not linked (${Platform.OS}). Rebuild the app after installing @nexdevit/nexpdf-react-native.`);
}

export const NexPdfReader = {
  /** Presents the reader full screen. Resolves once it is shown; listen for `closed` to know when it is dismissed. */
  async open(options: OpenReaderOptions = {}): Promise<void> {
    const path = checkSource(options);
    const config = JSON.stringify(options.config ?? {});
    if (path != null) {
      if (!Native?.openReaderPath) throw notLinked();
      await Native.openReaderPath(path, options.fileName ?? fileNameOf(path), config);
      return;
    }
    if (!Native?.openReader) throw notLinked();
    await Native.openReader(options.document ?? null, options.fileName ?? 'document.pdf', config);
  },
  /**
   * Like `open`, but resolves when the reader is closed with the edited document, so nothing the
   * user changed is lost when the reader goes away. The bytes travel through a temporary file and
   * are read as base64 only here (one read, no per-event copies). One reader at a time.
   */
  async openForResult(options: OpenForResultOptions = {}): Promise<ReaderResult> {
    const source = checkSource(options);
    if (options.result != null && options.result !== 'base64' && options.result !== 'file') {
      throw new NexPdfError(`result must be 'base64' or 'file', not ${JSON.stringify(options.result)}`);
    }
    const config = JSON.stringify(options.config ?? {});
    const name = options.fileName ?? (source != null ? fileNameOf(source) : 'document.pdf');
    let r: { modified: boolean; fileName?: string; path?: string };
    if (source != null) {
      if (!Native?.openReaderPathForResult) throw notLinked();
      r = await Native.openReaderPathForResult(source, name, config);
    } else {
      if (!Native?.openReaderForResult) throw notLinked();
      r = await Native.openReaderForResult(options.document ?? null, name, config);
    }
    const fileName = r.fileName ?? name;
    if (!r.modified || !r.path) {
      if (r.path) await Native!.discardResultFile(r.path);
      return { fileName, modified: false, document: null, path: null };
    }
    if (options.result === 'file') return { fileName, modified: true, document: null, path: r.path };
    return { fileName, modified: true, document: await Native!.readResultFile(r.path), path: null };
  },
  /** Deletes a result file handed back by `openForResult({ result: 'file' })`. */
  async discardResult(path: string): Promise<void> {
    if (!Native?.discardResultFile) throw notLinked();
    await Native.discardResultFile(path);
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
