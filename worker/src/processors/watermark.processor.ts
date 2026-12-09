import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { WatermarkOptions, WatermarkPosition } from '../../../shared/types';

function resolveTextAnchor(
  position: WatermarkPosition,
  width: number,
  height: number,
  textWidth: number,
  textHeight: number
): { x: number; y: number; rotate: boolean } {
  const margin = 30;
  switch (position) {
    case 'top-left':
      return { x: margin, y: height - textHeight - margin, rotate: false };
    case 'top':
      return { x: (width - textWidth) / 2, y: height - textHeight - margin, rotate: false };
    case 'top-right':
      return { x: width - textWidth - margin, y: height - textHeight - margin, rotate: false };
    case 'left':
      return { x: margin, y: (height - textHeight) / 2, rotate: false };
    case 'right':
      return { x: width - textWidth - margin, y: (height - textHeight) / 2, rotate: false };
    case 'bottom-left':
      return { x: margin, y: margin, rotate: false };
    case 'bottom':
      return { x: (width - textWidth) / 2, y: margin, rotate: false };
    case 'bottom-right':
      return { x: width - textWidth - margin, y: margin, rotate: false };
    case 'center':
    default:
      return { x: (width - textWidth) / 2, y: (height - textHeight) / 2, rotate: true };
  }
}

function resolveImageAnchor(
  position: WatermarkPosition,
  pageW: number,
  pageH: number,
  imgW: number,
  imgH: number
): { x: number; y: number } {
  const margin = 30;
  switch (position) {
    case 'top-left':
      return { x: margin, y: pageH - imgH - margin };
    case 'top':
      return { x: (pageW - imgW) / 2, y: pageH - imgH - margin };
    case 'top-right':
      return { x: pageW - imgW - margin, y: pageH - imgH - margin };
    case 'left':
      return { x: margin, y: (pageH - imgH) / 2 };
    case 'right':
      return { x: pageW - imgW - margin, y: (pageH - imgH) / 2 };
    case 'bottom-left':
      return { x: margin, y: margin };
    case 'bottom':
      return { x: (pageW - imgW) / 2, y: margin };
    case 'bottom-right':
      return { x: pageW - imgW - margin, y: margin };
    case 'center':
    default:
      return { x: (pageW - imgW) / 2, y: (pageH - imgH) / 2 };
  }
}

export async function watermarkProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: WatermarkOptions
): Promise<{ outputFileKey: string }> {
  logger.info(
    { jobId, text: options.text, useImage: options.useImage, position: options.position },
    'Starting Watermark PDF processing'
  );

  if (inputFileKeys.length === 0) {
    throw new Error('No input file provided for watermark operation');
  }

  const imageKey = inputFileKeys.length > 1 ? inputFileKeys[1] : undefined;
  const useImage = Boolean(options.useImage || imageKey);
  const text = (options.text || '').trim();

  if (!useImage && !text) {
    throw new Error('Provide watermark text or an image');
  }

  let localInputPath = '';
  let localImagePath = '';
  let watermarkedLocalPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const fileBytes = await fs.promises.readFile(localInputPath);
    const pdfDoc = await PDFDocument.load(fileBytes, { ignoreEncryption: true });

    const fontSize = options.fontSize || 36;
    const opacity = options.opacity !== undefined ? options.opacity : 0.3;
    const position = (options.position || 'center') as WatermarkPosition;

    let embeddedImage: Awaited<ReturnType<PDFDocument['embedPng']>> | null = null;
    let imgNaturalW = 0;
    let imgNaturalH = 0;

    if (useImage) {
      if (!imageKey) {
        throw new Error('Image watermark requires an image file');
      }
      localImagePath = await downloadFromS3(imageKey);
      const imgBytes = await fs.promises.readFile(localImagePath);
      const ext = path.extname(localImagePath).toLowerCase();
      try {
        if (ext === '.png') {
          embeddedImage = await pdfDoc.embedPng(imgBytes);
        } else {
          embeddedImage = await pdfDoc.embedJpg(imgBytes);
        }
      } catch {
        // Fallback: try the other format if extension lied
        try {
          embeddedImage = await pdfDoc.embedPng(imgBytes);
        } catch {
          embeddedImage = await pdfDoc.embedJpg(imgBytes);
        }
      }
      imgNaturalW = embeddedImage.width;
      imgNaturalH = embeddedImage.height;
    }

    const font = useImage ? null : await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const pageCount = pdfDoc.getPageCount();

    for (let i = 0; i < pageCount; i++) {
      const page = pdfDoc.getPage(i);
      const { width, height } = page.getSize();

      if (embeddedImage) {
        const maxW = Math.min(width * 0.45, imgNaturalW);
        const scale = maxW / imgNaturalW;
        const drawW = imgNaturalW * scale;
        const drawH = imgNaturalH * scale;
        const { x, y } = resolveImageAnchor(position, width, height, drawW, drawH);
        page.drawImage(embeddedImage, {
          x,
          y,
          width: drawW,
          height: drawH,
          opacity,
        });
        continue;
      }

      const textWidth = font!.widthOfTextAtSize(text, fontSize);
      const textHeight = fontSize;
      const anchor = resolveTextAnchor(position, width, height, textWidth, textHeight);

      if (anchor.rotate) {
        page.drawText(text, {
          x: width / 2 - textWidth / 2 + 30,
          y: height / 2 - textHeight / 2 - 30,
          size: fontSize,
          font: font!,
          color: rgb(0.5, 0.5, 0.5),
          opacity,
          rotate: degrees(45),
        });
      } else {
        page.drawText(text, {
          x: anchor.x,
          y: anchor.y,
          size: fontSize,
          font: font!,
          color: rgb(0.5, 0.5, 0.5),
          opacity,
        });
      }
    }

    const watermarkedBytes = await pdfDoc.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    watermarkedLocalPath = path.join(tempDir, `watermark_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(watermarkedLocalPath, watermarkedBytes);

    const destinationKey = `pdf-saas-results/job-${jobId}/watermarked_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(watermarkedLocalPath, destinationKey, 'application/pdf');
    return { outputFileKey };
  } finally {
    cleanupLocalFile(localInputPath);
    if (localImagePath) cleanupLocalFile(localImagePath);
    if (watermarkedLocalPath) cleanupLocalFile(watermarkedLocalPath);
  }
}
