import { PDFDocument } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { CropOptions } from '../../../shared/types';

export async function cropProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: CropOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, options }, 'Starting Crop PDF');

  if (!inputFileKeys.length) throw new Error('No input file provided for crop');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const bytes = await fs.promises.readFile(localInputPath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pageCount = pdf.getPageCount();

    const targetPages = options.pages?.length
      ? options.pages.map((p) => p - 1).filter((i) => i >= 0 && i < pageCount)
      : Array.from({ length: pageCount }, (_, i) => i);

    if (!targetPages.length) throw new Error('No valid pages to crop');

    for (const idx of targetPages) {
      const page = pdf.getPage(idx);
      const { width, height } = page.getSize();

      let x = 0;
      let y = 0;
      let w = width;
      let h = height;

      if (options.box) {
        const bx = Math.min(Math.max(options.box.x, 0), 1);
        const by = Math.min(Math.max(options.box.y, 0), 1);
        const bw = Math.min(Math.max(options.box.width, 0.01), 1 - bx);
        const bh = Math.min(Math.max(options.box.height, 0.01), 1 - by);
        // UI uses top-left origin; PDF crop box uses bottom-left.
        x = bx * width;
        w = bw * width;
        h = bh * height;
        y = height - by * height - h;
      } else {
        const mt = Math.max(0, options.marginTop ?? 0);
        const mr = Math.max(0, options.marginRight ?? 0);
        const mb = Math.max(0, options.marginBottom ?? 0);
        const ml = Math.max(0, options.marginLeft ?? 0);
        x = ml;
        y = mb;
        w = Math.max(1, width - ml - mr);
        h = Math.max(1, height - mt - mb);
      }

      page.setCropBox(x, y, w, h);
      page.setMediaBox(x, y, w, h);
    }

    const outBytes = await pdf.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `crop_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, outBytes);

    const key = `pdf-saas-results/job-${jobId}/crop_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
