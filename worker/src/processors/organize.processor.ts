import { PDFDocument } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { OrganizeOptions } from '../../../shared/types';

export async function organizeProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: OrganizeOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, pages: options.pages }, 'Starting Organize PDF');

  if (!inputFileKeys.length) throw new Error('No input file provided for organize');
  const pages = Array.isArray(options.pages) ? options.pages : [];
  if (!pages.length) throw new Error('Provide at least one page to keep');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const bytes = await fs.promises.readFile(localInputPath);
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const max = src.getPageCount();

    const indices: number[] = [];
    for (const p of pages) {
      const idx = Number(p) - 1;
      if (idx < 0 || idx >= max) {
        throw new Error(`Page ${p} is out of range (document has ${max} pages)`);
      }
      indices.push(idx);
    }

    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, indices);
    copied.forEach((page) => out.addPage(page));
    const outBytes = await out.save();

    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `organize_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, outBytes);

    const key = `pdf-saas-results/job-${jobId}/organize_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
