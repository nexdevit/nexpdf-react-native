# @nexdevit/nexpdf-react-native

> This repository holds the open-source (MIT) bindings and viewer components of **NexPDF**, a commercial PDF SDK.
> The NexPDF engine it calls is proprietary and distributed separately as binaries; viewing works
> without a key, and every other feature needs a NexPDF license key. The engine for each release is
> attached to this repository's [Releases](../../releases). Synced from the NexPDF source tree at
> commit `1fafee2`.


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

Every function of the C SDK is a method of `PdfDocument` (or of `NexPdf.api`), generated from `nexpdf.h`. Options are the same JSON as in the C, Android and iOS SDKs. Byte buffers travel as base64.

## How it works

One native method, `invoke(json)`, calls `nexpdf_invoke` in the Rust core. That keeps both native modules small: `ios/NexPdf.m` and `android/…/NexPdfModule.java`. Calls run on a background serial queue.

## Setup

- **Android:** autolinked. The module depends on the NexPDF Android SDK (`:nexpdf-android` project or the `com.nexdevit:nexpdf-android` AAR).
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

## Regenerating

After the C API changes, run `python3 scripts/gen_invoke.py` at the repository root. It rewrites `crates/nexpdf-ffi/src/invoke.rs` and `src/generated.ts`.
