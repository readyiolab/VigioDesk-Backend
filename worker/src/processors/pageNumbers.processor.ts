import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { PageNumbersOptions } from '../../../shared/types';

export async function pageNumbersProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: PageNumbersOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, options }, 'Starting Page Numbers processing');

  if (inputFileKeys.length === 0) {
    throw new Error('No input file provided for page numbers');
  }

  let localInputPath = '';
  let outputLocalPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const fileBytes = await fs.promises.readFile(localInputPath);
    const pdfDoc = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pageCount = pdfDoc.getPageCount();

    const fontSize = options.fontSize && options.fontSize > 0 ? options.fontSize : 12;
    const startAt = options.startAt && options.startAt > 0 ? options.startAt : 1;
    const format = options.format === 'page-of-total' ? 'page-of-total' : 'number';
    const position = options.position || 'bottom-center';
    const margin = 28;

    for (let i = 0; i < pageCount; i++) {
      const page = pdfDoc.getPage(i);
      const { width, height } = page.getSize();
      const pageLabel =
        format === 'page-of-total'
          ? `${startAt + i} / ${pageCount}`
          : String(startAt + i);
      const textWidth = font.widthOfTextAtSize(pageLabel, fontSize);

      let x = (width - textWidth) / 2;
      let y = margin;

      switch (position) {
        case 'top-left':
          x = margin;
          y = height - margin - fontSize;
          break;
        case 'top-center':
          x = (width - textWidth) / 2;
          y = height - margin - fontSize;
          break;
        case 'top-right':
          x = width - textWidth - margin;
          y = height - margin - fontSize;
          break;
        case 'bottom-left':
          x = margin;
          y = margin;
          break;
        case 'bottom-right':
          x = width - textWidth - margin;
          y = margin;
          break;
        case 'bottom-center':
        default:
          x = (width - textWidth) / 2;
          y = margin;
          break;
      }

      page.drawText(pageLabel, {
        x,
        y,
        size: fontSize,
        font,
        color: rgb(0.25, 0.25, 0.25),
      });
    }

    const outBytes = await pdfDoc.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outputLocalPath = path.join(tempDir, `pagenumbers_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outputLocalPath, outBytes);

    const destinationKey = `pdf-saas-results/job-${jobId}/pagenumbers_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(outputLocalPath, destinationKey, 'application/pdf');
    return { outputFileKey };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outputLocalPath) cleanupLocalFile(outputLocalPath);
  }
}
