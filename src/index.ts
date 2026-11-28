/**
 * @nexdevit/nexpdf-react-native — the full NexPDF SDK for React Native (iOS and Android).
 *
 *   import { NexPdf } from '@nexdevit/nexpdf-react-native';
 *   await NexPdf.activateLicense(LICENSE_XML);              // bundle id / package name checked
 *   const doc = await NexPdf.open(base64Pdf);
 *   const report = await doc.ocr({ languages: 'por+eng' });
 *   const png = await doc.renderPage(0, 150);              // base64 PNG
 *   await doc.close();
 *
 * The ready-made reader UI: `NexPdfReader.open({ document, config })` (see reader.ts).
 *
 * Every function of the C SDK is available on documents and on `NexPdf.api`, with the same JSON
 * options. Byte buffers (PDF, PNG, DOCX…) travel as base64 strings.
 */
import { Platform } from 'react-native';
import { call, NexPdfError, setDocumentFactory } from './bridge';
import { api, GeneratedDocument } from './generated';
import { isEbookZipBase64 } from './zipKind';

export { NexPdfError };
export { NexPdfReader, type OpenReaderOptions } from './reader';
export type * from './ui-config';

type Rect = [llx: number, lly: number, urx: number, ury: number];
const parse = <T = any>(s: string | null | undefined): T => (s ? JSON.parse(s) : (null as T));
const json = (o: unknown): string | null => (o == null ? null : typeof o === 'string' ? o : JSON.stringify(o));

/**
 * How a page is displayed (crop box clipped to the media box, /Rotate, /UserUnit) and the
 * transform between PDF user space and the displayed page: origin at the top-left of the page as
 * shown, y down, `scale` pixels per point. Rects in PDF space are `[llx, lly, urx, ury]`.
 */
export class PageView {
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly userUnit: number;
  readonly crop: Rect;
  /** PDF user space to display points: x' = a·x + c·y + e, y' = b·x + d·y + f. */
  readonly toDisplay: [number, number, number, number, number, number];

  constructor(j: { width: number; height: number; rotation?: number; user_unit?: number; crop?: number[]; to_display?: number[] }) {
    this.width = j.width;
    this.height = j.height;
    this.rotation = j.rotation ?? 0;
    this.userUnit = j.user_unit ?? 1;
    this.crop = (j.crop ?? [0, 0, j.width, j.height]) as Rect;
    this.toDisplay = (j.to_display ?? [1, 0, 0, -1, 0, j.height]) as PageView['toDisplay'];
  }

  private get det(): number { const m = this.toDisplay; return m[0] * m[3] - m[1] * m[2]; }
  /** PDF point to display pixels. */
  toView(x: number, y: number, scale = 1): [number, number] {
    const m = this.toDisplay;
    return [(m[0] * x + m[2] * y + m[4]) * scale, (m[1] * x + m[3] * y + m[5]) * scale];
  }
  /** Display pixels (e.g. a tap) to a PDF point. */
  toPdf(vx: number, vy: number, scale = 1): [number, number] {
    const m = this.toDisplay, x = vx / scale - m[4], y = vy / scale - m[5];
    return [(m[3] * x - m[2] * y) / this.det, (m[0] * y - m[1] * x) / this.det];
  }
  /** A displacement on screen (pixels) as a displacement in PDF space. */
  deltaToPdf(dx: number, dy: number, scale = 1): [number, number] {
    const m = this.toDisplay, k = this.det * scale;
    return [(m[3] * dx - m[2] * dy) / k, (m[0] * dy - m[1] * dx) / k];
  }
  /** PDF rect to `{ left, top, width, height }` in display pixels. */
  rectToView([llx, lly, urx, ury]: Rect, scale = 1) {
    const [ax, ay] = this.toView(llx, lly, scale), [bx, by] = this.toView(urx, ury, scale);
    return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  }
  /** Display rect (any two corners, pixels) to a PDF rect. */
  rectToPdf(x1: number, y1: number, x2: number, y2: number, scale = 1): Rect {
    const [ax, ay] = this.toPdf(x1, y1, scale), [bx, by] = this.toPdf(x2, y2, scale);
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  }
}

export class PdfDocument extends GeneratedDocument {
  /** Displayed page size in points: the crop box (clipped to the media box), after /Rotate and /UserUnit. */
  async pageSize(page: number) {
    const [width, height] = await Promise.all([this.pageWidth(page), this.pageHeight(page)]);
    return { width, height };
  }
  /** How a page is displayed, and the transform between PDF and display coordinates (see PageView). */
  async pageView(page: number): Promise<PageView> {
    return new PageView(parse(await this.pageViewJson(page)) ?? (await this.pageSize(page)));
  }
  /** Base64 PNG of a page. */
  renderPage(page: number, dpi = 150): Promise<string> { return this.renderPagePng(page, dpi); }
  async annotations(page: number) { return parse(await this.annotationsJson(page)); }
  async search(query: string) { return parse(await this.searchJson(query)); }
  async formFields() { return parse(await this.formFieldsJson()); }
  async measurements() { return parse(await this.measurementsJson()); }
  async metadata() { return parse(await this.metadataJson()); }
  async attachments() { return parse(await this.attachmentsJson()); }

  async addHighlight(page: number, rect: Rect, color = '#FFD400') {
    return this.addAnnotation(page, 'Highlight', color, 1, '', ...rect);
  }
  async measure(page: number, m: { kind: 'distance' | 'perimeter' | 'area'; points: Array<[number, number]>; unit?: string; per_point?: number; label?: string }) {
    return parse(await this.addMeasurement(page, json(m)));
  }
  /** `{ engine: 'builtin' | 'tesseract' | 'auto', languages, dpi, pages, force }` */
  async runOcr(options?: { engine?: string; languages?: string; dpi?: number; pages?: number[]; force?: boolean }) {
    return parse<{ engine: string; pages: number; skipped: number; words: number; confidence: number; text: string[] }>(await this.ocr(json(options ?? {})));
  }
  reflowHtml(options?: { pages?: number[]; images?: boolean; full_page?: boolean; title?: string }) {
    return this.toReflowHtml(json(options ?? {}));
  }
  setBackground(options: { color?: string | null; fit?: string; scale?: number; opacity?: number; pages?: number[] }, image?: { rgbBase64: string; width: number; height: number }) {
    return this.setPageBackground(json(options), image?.rgbBase64 ?? '', image?.width ?? 0, image?.height ?? 0);
  }
  /** Signs with a PKCS#12 identity (base64 .p12). Returns the signed file as base64. */
  sign(p12Base64: string, password: string, options?: Record<string, unknown>) { return this.signPkcs12(p12Base64, password, json(options ?? {})); }
  close(): Promise<boolean> { return call<boolean>('close', [this.id]); }
}

setDocumentFactory((id) => new PdfDocument(id));

export const NexPdf = {
  /** The whole generated API (static functions). */
  api,
  /** Activates a license XML or key for this app (package name / bundle id). Returns 2 (licensed) or 1 (trial). */
  activateLicense(keyOrXml: string, appId: string): Promise<number> {
    return call<number>('license_activate', [keyOrXml, Platform.OS === 'ios' ? 'ios' : 'android', appId]);
  },
  async licenseStatus() { return parse(await call<string>('license_status_json', [])); },
  version: () => call<string>('version', []),
  /** Opens a PDF (or Word / Excel / PowerPoint, an EPUB / FictionBook / XPS book or a CBZ comic, converted) from base64. */
  async open(base64: string, password?: string): Promise<PdfDocument> {
    if (base64.startsWith('UEsDB')) {
      const ebook = isEbookZipBase64(base64);
      return (await (ebook ? api.openEbook(base64) : api.openOffice(base64))) as PdfDocument;
    }
    return (await (password ? api.openBytesWithPassword(base64, password) : api.openBytes(base64))) as PdfDocument;
  },
  fromHtml: (html: string) => api.fromHtml(html) as Promise<PdfDocument>,
  async verifySignatures(signedPdfBase64: string) { return parse(await api.verifySignaturesJson(signedPdfBase64)); },
};

export default NexPdf;
