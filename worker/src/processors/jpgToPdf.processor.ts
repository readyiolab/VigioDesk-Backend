import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { JpgToPdfOptions } from '../../../shared/types';

const PAGE_PORTRAIT = { w: 595.28, h: 841.89 }; // A4
const PAGE_LANDSCAPE = { w: 841.89, h: 595.28 };

function drawRect(
  fit: 'fill' | 'contain' | 'cover',
  pageW: number,
  pageH: number,
  imgW: number,
  imgH: number
): { x: number; y: number; width: number; height: number } {
  if (fit === 'fill') {
    return { x: 0, y: 0, width: pageW, height: pageH };
  }

  const scaleContain = Math.min(pageW / imgW, pageH / imgH);
  const scaleCover = Math.max(pageW / imgW, pageH / imgH);
  const scale = fit === 'cover' ? scaleCover : scaleContain;
  const width = imgW * scale;
  const height = imgH * scale;
  return {
    x: (pageW - width) / 2,
    y: (pageH - height) / 2,
    width,
    height,
  };
}

export async function jpgToPdfProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: JpgToPdfOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, imageCount: inputFileKeys.length, options }, 'Starting JPG to PDF processing');

  const localPaths: string[] = [];
  let pdfLocalPath = '';

  try {
    const DOWNLOAD_CONCURRENCY = 4;
    const downloaded: string[] = new Array(inputFileKeys.length);
    let nextIdx = 0;
    await Promise.all(
      Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, inputFileKeys.length) }, async () => {
        while (nextIdx < inputFileKeys.length) {
          const i = nextIdx++;
          downloaded[i] = await downloadFromS3(inputFileKeys[i]);
        }
      })
    );
    localPaths.push(...downloaded);

    const pdfDoc = await PDFDocument.create();
    const fit = options.fit || 'contain';
    const orientation = options.orientation || 'portrait';
    const pageSize = orientation === 'landscape' ? PAGE_LANDSCAPE : PAGE_PORTRAIT;

    for (const imgPath of localPaths) {
      const sharpImg = sharp(imgPath);
      const metadata = await sharpImg.metadata();
      const imgW = metadata.width || 600;
      const imgH = metadata.height || 800;
      const jpegBuffer = await sharpImg.jpeg({ quality: 90 }).toBuffer();
      const embeddedJpg = await pdfDoc.embedJpg(jpegBuffer);

      const page = pdfDoc.addPage([pageSize.w, pageSize.h]);
      const box = drawRect(fit, pageSize.w, pageSize.h, imgW, imgH);
      page.drawImage(embeddedJpg, box);
    }

    const pdfBytes = await pdfDoc.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    pdfLocalPath = path.join(tempDir, `jpg_to_pdf_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(pdfLocalPath, pdfBytes);

    const destinationKey = `pdf-saas-results/job-${jobId}/converted_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(pdfLocalPath, destinationKey, 'application/pdf');
    return { outputFileKey };
  } finally {
    localPaths.forEach((p) => cleanupLocalFile(p));
    if (pdfLocalPath) cleanupLocalFile(pdfLocalPath);
  }
}
