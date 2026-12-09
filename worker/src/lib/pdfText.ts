import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { executeBinary } from './exec';
import { cleanupLocalFile } from '../storage/s3';

/** Best-effort PDF text extraction via poppler `pdftotext`. */
export async function extractPdfText(localPdfPath: string): Promise<string> {
  const outPath = path.join(
    path.dirname(localPdfPath),
    `txt_${crypto.randomUUID()}.txt`
  );
  try {
    await executeBinary('pdftotext', ['-layout', '-enc', 'UTF-8', localPdfPath, outPath]);
    if (!fs.existsSync(outPath)) return '';
    return (await fs.promises.readFile(outPath, 'utf8')).trim();
  } catch {
    return '';
  } finally {
    cleanupLocalFile(outPath);
  }
}
