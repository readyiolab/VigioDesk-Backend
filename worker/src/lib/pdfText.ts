import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { executeBinary } from './exec';
import { cleanupLocalFile } from '../storage/s3';

export class PdfTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfTextError';
  }
}

export type ExtractPdfTextOptions = {
  /** When true, empty text throws instead of returning "". */
  requireText?: boolean;
};

/**
 * PDF text extraction via poppler `pdftotext`.
 * Throws a clear error if the binary is missing or (optionally) if there is no text layer.
 */
export async function extractPdfText(
  localPdfPath: string,
  opts: ExtractPdfTextOptions = {}
): Promise<string> {
  const outPath = path.join(path.dirname(localPdfPath), `txt_${crypto.randomUUID()}.txt`);
  try {
    try {
      await executeBinary('pdftotext', ['-layout', '-enc', 'UTF-8', localPdfPath, outPath]);
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (msg.includes('ENOENT')) {
        throw new PdfTextError(
          'Poppler pdftotext is not installed on the worker. Install Poppler and ensure pdftotext is on PATH.'
        );
      }
      throw new PdfTextError(`pdftotext failed: ${msg}`);
    }

    if (!fs.existsSync(outPath)) {
      if (opts.requireText) {
        throw new PdfTextError('No extractable text. Run OCR first.');
      }
      return '';
    }
    const text = (await fs.promises.readFile(outPath, 'utf8')).trim();
    if (!text && opts.requireText) {
      throw new PdfTextError('No extractable text. Run OCR first.');
    }
    return text;
  } finally {
    cleanupLocalFile(outPath);
  }
}
