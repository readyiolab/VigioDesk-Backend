import { PDFDocument, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { RedactOptions } from '../../../shared/types';

export async function redactProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: RedactOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, regionCount: options.regions?.length }, 'Starting Redact PDF');

  if (!inputFileKeys.length) throw new Error('No input file provided for redact');
  const regions = Array.isArray(options.regions) ? options.regions : [];
  if (!regions.length) throw new Error('Add at least one redaction region');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const bytes = await fs.promises.readFile(localInputPath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pageCount = pdf.getPageCount();

    for (const region of regions) {
      const pageIndex = Number(region.page) - 1;
      if (pageIndex < 0 || pageIndex >= pageCount) continue;
      const page = pdf.getPage(pageIndex);
      const { width, height } = page.getSize();

      const nx = Math.min(Math.max(region.x, 0), 1);
      const ny = Math.min(Math.max(region.y, 0), 1);
      const nw = Math.min(Math.max(region.width, 0.005), 1 - nx);
      const nh = Math.min(Math.max(region.height, 0.005), 1 - ny);

      const w = nw * width;
      const h = nh * height;
      const x = nx * width;
      const y = height - ny * height - h;

      // Burn-in black box (irreversible visual redaction for this pass).
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        color: rgb(0, 0, 0),
        borderWidth: 0,
      });
    }

    const outBytes = await pdf.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `redact_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, outBytes);

    const key = `pdf-saas-results/job-${jobId}/redact_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
