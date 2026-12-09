export type JobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type Plan = 'FREE' | 'PRO' | 'ENTERPRISE';

export type ToolName =
  | 'merge'
  | 'split'
  | 'compress'
  | 'jpgToPdf'
  | 'pdfToJpg'
  | 'rotate'
  | 'watermark'
  | 'protect'
  | 'unlock'
  | 'pageNumbers'
  | 'officeConvert'
  | 'ocr'
  | 'organize'
  | 'crop'
  | 'redact'
  | 'editPdf'
  | 'fillPdf'
  | 'pdfToMarkdown'
  | 'compare'
  | 'htmlToPdf'
  | 'pdfa'
  | 'repair'
  | 'scanToPdf'
  | 'workflow';

export type WatermarkPosition =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right';

export type OfficeTargetFormat = 'docx' | 'pptx' | 'xlsx';

export interface MergeOptions {
  // Order of files to merge
  order?: number[];
}

export interface SplitOptions {
  // e.g. "1-5", "6-10", "1,3,5" or array of ranges
  ranges: string[];
}

export interface CompressOptions {
  // preset: screen (low res / small), ebook (medium res), printer (high res), prepress (color preserved)
  quality: 'low' | 'medium' | 'high';
}

export interface JpgToPdfOptions {
  // page layout / scaling options
  fit?: 'fill' | 'contain' | 'cover';
  orientation?: 'portrait' | 'landscape';
}

export interface PdfToJpgOptions {
  // DPI resolution
  dpi?: number;
}

export interface RotateOptions {
  // rotation angle: 90, 180, 270 (degrees clockwise)
  angle: 90 | 180 | 270;
  // Apply to specific pages (1-indexed), empty/omitted means all pages
  pages?: number[];
}

export interface WatermarkOptions {
  /** Text stamp. Required when no image input is provided. */
  text?: string;
  fontSize?: number;
  opacity?: number; // 0.0 to 1.0
  position: WatermarkPosition;
  /** When true (or when a second image input is present), stamp an image overlay. */
  useImage?: boolean;
}

export interface ProtectOptions {
  userPassword?: string;
  ownerPassword?: string;
  permissions?: {
    print?: boolean;
    modify?: boolean;
    copy?: boolean;
  };
}

export interface UnlockOptions {
  /** Current open/user password for the encrypted PDF. */
  password: string;
}

export interface PageNumbersOptions {
  position?:
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'bottom-left'
    | 'bottom-center'
    | 'bottom-right';
  startAt?: number;
  fontSize?: number;
  /** `number` → "3"; `page-of-total` → "3 / 12" */
  format?: 'number' | 'page-of-total';
}

export interface OfficeConvertOptions {
  direction: 'to-pdf' | 'from-pdf';
  /** Required when direction is from-pdf. */
  targetFormat?: OfficeTargetFormat;
}

export interface OcrOptions {
  // Languages to use: "eng", "hin", etc.
  languages: string[];
}

/** 1-indexed page order to keep (omit pages to delete). */
export interface OrganizeOptions {
  pages: number[];
}

/**
 * Crop margins in PDF points, or a normalized box (0–1) applied to selected pages.
 * Prefer `box` when set; otherwise use margin insets.
 */
export interface CropOptions {
  pages?: number[];
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
  /** Normalized page box: x,y,width,height in 0–1 of page size. */
  box?: { x: number; y: number; width: number; height: number };
}

export interface RedactRegion {
  /** 1-indexed page */
  page: number;
  /** Normalized 0–1 coords (origin top-left in UI → converted in worker). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RedactOptions {
  regions: RedactRegion[];
}

export interface EditPdfStamp {
  type: 'text' | 'image';
  page: number;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text?: string;
  fontSize?: number;
  color?: string; // #RRGGBB
}

export interface EditPdfOptions {
  stamps: EditPdfStamp[];
}

/** Fill AcroForm fields by name, then flatten. */
export interface FillPdfOptions {
  values: Record<string, string | boolean>;
  flatten?: boolean;
}

export interface PdfToMarkdownOptions {
  /** Include simple heading heuristics from font size when available. */
  structured?: boolean;
}

export interface CompareOptions {
  /** Ignore whitespace-only line changes. */
  ignoreWhitespace?: boolean;
}

export interface HtmlToPdfOptions {
  url?: string;
  html?: string;
  landscape?: boolean;
  /** CSS print page format, e.g. A4 */
  format?: 'A4' | 'Letter';
}

export interface PdfaOptions {
  /** Ghostscript PDF/A level */
  level?: '1b' | '2b';
}

export interface RepairOptions {
  /** Attempt object-stream rewrite even if qpdf --check is clean. */
  force?: boolean;
}

export interface ScanToPdfOptions extends JpgToPdfOptions {}

export interface WorkflowStep {
  tool: Exclude<ToolName, 'workflow' | 'htmlToPdf' | 'compare' | 'merge' | 'jpgToPdf' | 'scanToPdf'>;
  options?: Record<string, any>;
}

export interface WorkflowOptions {
  steps: WorkflowStep[];
}

export type ToolOptions =
  | MergeOptions
  | SplitOptions
  | CompressOptions
  | JpgToPdfOptions
  | PdfToJpgOptions
  | RotateOptions
  | WatermarkOptions
  | ProtectOptions
  | UnlockOptions
  | PageNumbersOptions
  | OfficeConvertOptions
  | OcrOptions
  | OrganizeOptions
  | CropOptions
  | RedactOptions
  | EditPdfOptions
  | FillPdfOptions
  | PdfToMarkdownOptions
  | CompareOptions
  | HtmlToPdfOptions
  | PdfaOptions
  | RepairOptions
  | ScanToPdfOptions
  | WorkflowOptions;

export interface JobPayload {
  jobId: string;
  userId: string | null;
  /** Owning org when user is on ENTERPRISE BYOC; null = platform storage. */
  organizationId?: string | null;
  /** Immutable storage binding that owns input/output keys for this job. */
  storageBindingId?: string | null;
  tool: ToolName;
  inputFiles: string[]; // Object keys
  options: Record<string, any>;
}
