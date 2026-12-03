# @nexdevit/nexpdf-react-native

> This repository holds the open-source (MIT) bindings and viewer components of **NexPDF**, a commercial PDF SDK.
> The NexPDF engine it calls is proprietary and distributed separately as binaries; viewing works
> without a key, and every other feature needs a NexPDF license key. The engine for each release is
> attached to this repository's [Releases](../../releases). Synced from the NexPDF source tree at
> commit `b61e37f`.


The whole NexPDF SDK on iOS and Android from React Native: viewing, annotations, forms, signatures (PAdES, PKCS#12, LTV), redaction, OCR, Office conversion, reflow, measurements, page backgrounds.

```ts
import { NexPdf } from '@nexdevit/nexpdf-react-native';

await NexPdf.activateLicense(licenseXml, 'com.acme.app');   // bundle id / package name
const doc = await NexPdf.open(base64Pdf);                    // PDF, or .docx/.xlsx/.pptx (converted)
const png = await doc.renderPage(0, 150);                    // base64 PNG
await doc.addHighlight(0, [72, 700, 300, 716]);
const report = await doc.runOcr({ languages: 'por+eng' });
const signed = await doc.sign(p12Base64, 'password', { reason: 'Approved' });
await doc.close();
```

Every function of the C SDK is a method of `PdfDocument` (or of `NexPdf.api`), generated from `nexpdf.h`. Options are the same JSON as in the C, Android and iOS SDKs. Byte buffers travel as base64; for large documents use files instead (see [Timeouts and large documents](#timeouts-and-large-documents)).

## How it works

One native method, `invoke(json)`, calls `nexpdf_invoke` in the Rust core. That keeps both native modules small: `ios/NexPdf.m` and `android/…/NexPdfModule.java`. Calls run on a background serial queue.

## Setup

- **Android:** autolinked. The module depends on the NexPDF Android SDK (`:nexpdf-android` project or the `dev.nexpdf:nexpdf-android` AAR).
- **iOS:** run `scripts/build-ios-xcframework.sh`, which writes `sdks/swift/NexPdfCore.xcframework`. Add the core and reader pods to the app's Podfile, then run `pod install`:

  ```ruby
  pod 'NexPdf',   :path => '<NexPDF SDK>/sdks/swift'
  pod 'NexPdfUI', :path => '<NexPDF SDK>/sdks/swift'
  ```

## Ready-made reader

`NexPdfReader.open` presents the full NexPDF reader screen, the same one as in the iOS and Android SDKs. You customise it with the shared UI configuration: modes, hidden items, your own buttons, tools, theme, accent colour and language. See sdks/ui-config.

```ts
import { NexPdfReader } from '@nexdevit/nexpdf-react-native';

const sub = NexPdfReader.addListener('customItemTapped', ({ id }) => console.log('tapped', id));
await NexPdfReader.open({
  document: base64Pdf,
  fileName: 'contract.pdf',
  config: {
    modeConfig: { availableModes: ['viewer', 'annotations'] },
    toolbarConfig: { customItems: [{ id: 'send', title: 'Send', icon: 'send', location: 'top' }] },
    globalConfig: { accentColor: '#0F766E', language: 'pt' },
  },
});
```

### Getting the edited document back

`open` only presents the reader. `openForResult` resolves when the reader is closed, with what the user changed:

```ts
const r = await NexPdfReader.openForResult({ document: base64Pdf, fileName: 'contract.pdf' });
if (r.modified) save(r.document!);   // base64 PDF; r.fileName; document is null when nothing changed
```

Android returns the saved file through `setResult` (the reader is asked for it with `EXTRA_RETURN_DOCUMENT`), iOS through the reader's `onFinish`. The bytes travel in a temporary file in the caches directory and are read once, as base64, by `readResultFile`, which also deletes the file; no events carry the document. One reader can be open for a result at a time. If the React instance is destroyed meanwhile the promise rejects.

For large documents, give the reader a file and take the result as a file, so no PDF crosses the bridge:

```ts
const r = await NexPdfReader.openForResult({ documentPath: fileUri, result: 'file' });
if (r.modified) {
  const doc = await NexPdf.openFile(r.path!);   // or move/copy r.path with your file library
  await doc.saveToFile(fileUri);
  await doc.close();
  await NexPdfReader.discardResult(r.path!);
}
```

`documentPath` takes a path or a `file://` URI, and on Android also a `content://` URI (the reader reads it itself). With `result: 'file'`, `path` is the saved PDF in the app's cache directory; it is yours until you call `discardResult`.

## Collaboration (sync)

`NexPdfSync` keeps a document in sync with a NexPDF WebViewer server: local annotations, comments, form values, bookmarks and page changes are pushed, and other people's changes are applied as they arrive. It uses a WebSocket (`/api/sync/ws`), or Server-Sent Events read through `XMLHttpRequest` plus POST when the socket cannot be opened. The protocol and API match the web, iOS and Android clients.

```ts
import { NexPdf, NexPdfSync } from '@nexdevit/nexpdf-react-native';

const sync = new NexPdfSync(null, { url: 'https://host/s/<session>', token, name: 'Ana' });
const doc = await NexPdf.open(await sync.downloadDocument());   // base64; sets sync.seq
await sync.attach(doc);
sync.on('remote', () => redraw());
sync.on('presence', (peers) => showCursors(peers));
await sync.connect();                                           // online (WebSocket or SSE)
await sync.run(() => doc.addHighlight(0, [72, 700, 300, 716])); // edits between the client's engine calls
await sync.flush();                                             // or let the 1 s timer push
await sync.setPresence({ page: 0, cursor: { x: 100, y: 200 } });
sync.close();
```

Options: `clientId`, `name`, `color`, `token`, `since`, `flushInterval` (ms; 0 = only `flush()`), `reconnectDelay`, `transport` (`'auto' | 'websocket' | 'sse'`), `idleTimeout` (ms, default 45000: a connection silent for that long is reopened from the last `seq`; a WebSocket gets a presence heartbeat because React Native hides ping frames), `requestTimeout` (ms, default 30000: a push, presence or download with no answer fails, and a push is sent again by the next `flush()`).

A batch that the engine fails to apply is not skipped: `seq` stays before it, later batches wait, and the connection is reopened so the server resends it. Events: `remote`, `pushed`, `conflict`, `presence`, `status`, `reload` (download the document again and `attach` it), `error`.

Tests: `npm test` (the sync client logic and the call timeout, under Node.js) and `scripts/sync-e2e.sh react-native` at the repository root (the SDK's TypeScript with the real engine against a server).

## Timeouts and large documents

Every native call fails with `NexPdfError` if the native side does not answer within 120 s; change it with `setCallTimeout(ms)` (0 = no limit). The native call keeps running on its worker, only the wait ends. Raise it for long jobs such as OCR of a large document. PDF bytes passed as base64 cost memory and JS-thread time, so large documents should go through files:

- `NexPdf.openFile(pathOrFileUri, password?)` opens a PDF, or a JPEG / PNG / TIFF as a PDF; the native side reads the file. Word / Excel / PowerPoint and e-books still open from bytes with `NexPdf.open`.
- `doc.saveToFile(pathOrFileUri)` saves as `saveBytes` would (a signed document stays valid), replacing the file atomically, so it may be the file the document was opened from.
- `NexPdfReader.open` / `openForResult` with `documentPath`, and `openForResult({ result: 'file' })` (above).

Paths and `file://` URIs are accepted; `content://`, `ph://` and web URIs are not files the engine can open (except as the reader's `documentPath` on Android), so copy those into the app's cache first.

## Your own time-stamp authority

Signatures at B-T, B-LT or B-LTA and document time-stamps normally need `tsa_url`. With `NexPdf.setTsaCallback` the app gets the time-stamps itself (an authenticated company TSA, a proxy, a test TSA), as the native SDKs' `nexpdf_set_tsa_callback` does:

```ts
import { NexPdf } from '@nexdevit/nexpdf-react-native';

await NexPdf.setTsaCallback(async (request: Uint8Array) => {   // DER RFC 3161 TimeStampReq
  const res = await fetch('https://tsa.example.com', {
    method: 'POST', headers: { 'Content-Type': 'application/timestamp-query', Authorization: token }, body: request,
  });
  return new Uint8Array(await res.arrayBuffer());              // DER TimeStampResp
}, { timeoutMs: 60000 });
const signed = await doc.sign(p12, password, { level: 'B-T' }); // no tsa_url
await NexPdf.setTsaCallback(null);                             // back to tsa_url
```

It is process-wide and used by every call without `tsa_url` (`tsa_url` always wins). The engine call waits for the answer on the module's worker thread (Android: its executor; iOS: a work queue apart from the bridge's method queue), never on the JS thread: the request goes to JavaScript as a `NexPdfTsaRequest` event and the answer comes back through `resolveTsa`. A thrown error, an empty answer or no answer within `timeoutMs` (default 60 s) fails that call with "TSA callback failed". The function must not call NexPDF itself (that call would queue behind the one waiting for the time-stamp).

Tests: `scripts/tsa-callback-e2e.sh react-native` at the repository root runs the Android bridge (`NexPdfTsaBridge`) on the JVM, the iOS bridge (`NexPdfTsaBridge.swift`) with `swift test` and `src/tsa.ts` under Node.js, each with the real engine and a test TSA.

## Regenerating

After the C API changes, run `python3 scripts/gen_invoke.py` at the repository root. It rewrites `crates/nexpdf-ffi/src/invoke.rs` and `src/generated.ts`.
