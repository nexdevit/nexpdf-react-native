/**
 * NexPDF UI configuration — the same shape on Web, iOS, Android, Flutter and React Native.
 * JSON Schema: sdks/ui-config/schema.json. Unknown keys and ids are ignored.
 */

export type ViewerMode =
  | 'viewer'
  | 'annotations'
  | 'content'
  | 'pages'
  | 'forms'
  | 'signatures'
  | 'security'
  | 'redaction'
  | 'measurement'
  | 'ai';

export type AnnotationTool =
  | 'note' | 'ink' | 'inkHighlight' | 'eraser'
  | 'highlight' | 'underline' | 'strikeout' | 'squiggly'
  | 'square' | 'circle' | 'arc' | 'polygon' | 'cloud' | 'polyline' | 'line' | 'arrow'
  | 'freetext' | 'callout' | 'stamp' | 'signature' | 'image' | 'link';

export type FormTool = 'text' | 'checkbox' | 'radio' | 'listbox' | 'combobox' | 'button' | 'signature' | 'barcode';

/** Built-in items that `hiddenItems` / `disableElements` can hide. */
export type ToolbarItem =
  | 'brand' | 'modeSwitcher' | 'undo' | 'redo' | 'search' | 'pages' | 'more' | 'open' | 'download' | 'share'
  | 'theme' | 'language' | 'zoom' | 'layout' | 'rotate' | 'navPanel' | 'pageNav' | 'inspector' | 'license'
  | `menu.${string}` | `custom.${string}`;

export interface CustomItem {
  /** Returned in the `customItemTapped` event. */
  id: string;
  title: string;
  /** Built-in icon name, e.g. send, check, info, star, share, download, bookmark. */
  icon?: string;
  /** top: header; toolbar: the mode's tool row; more: the More menu (default). */
  location?: 'top' | 'toolbar' | 'more';
  /** toolbar location: only in these modes. */
  modes?: ViewerMode[];
}

export interface NexPdfUIConfig {
  modeConfig?: {
    initialMode?: ViewerMode;
    availableModes?: ViewerMode[];
    /** Viewing only: no editing modes, undo/redo or open. */
    readOnly?: boolean;
  };
  toolbarConfig?: {
    hiddenItems?: ToolbarItem[];
    customItems?: CustomItem[];
  };
  annotationsConfig?: {
    availableTools?: AnnotationTool[];
    defaultColor?: string;
    defaultOpacity?: number;
    colorPalette?: string[];
    defaultFontSize?: number;
    stamps?: string[];
  };
  formsConfig?: { availableTools?: FormTool[] };
  readerConfig?: {
    layout?: 'single' | 'continuous' | 'double';
    /** fit-width, fit-page or a factor such as "1.25". */
    zoom?: string;
    nightMode?: boolean;
  };
  globalConfig?: {
    themeMode?: 'system' | 'light' | 'dark';
    accentColor?: string;
    /** en, pt, es, a code from `languages`, or 'system'. */
    language?: string;
    /** Per language: string key → replacement. */
    strings?: Record<string, Record<string, string>>;
    /** Extra languages; missing keys fall back to English. */
    languages?: Record<string, { name: string; strings?: Record<string, string> }>;
    brand?: { title?: string; logoText?: string; logoUrl?: string };
    /** Web only (ignored on mobile): CSS custom properties, e.g. { '--r': '4px' }. */
    cssVariables?: Record<string, string>;
    /** Web only (ignored on mobile): extra stylesheet text. */
    customCss?: string;
  };
}

export interface DocumentInfo {
  filename: string;
  pageCount: number;
  canUndo: boolean;
  canRedo: boolean;
}

/** Events the native reader sends (same names and fields as the web viewer). */
export interface NexPdfReaderEvents {
  documentLoaded: DocumentInfo;
  documentChanged: DocumentInfo;
  modeChanged: { mode: ViewerMode };
  pageChanged: { page: number; pageCount: number };
  customItemTapped: { id: string; mode: ViewerMode; page: number };
  /** The reader screen was closed. */
  closed: { filename?: string };
}
