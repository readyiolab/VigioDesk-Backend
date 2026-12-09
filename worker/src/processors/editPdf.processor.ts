import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { EditPdfOptions } from '../../../shared/types';

function parseColor(hex?: string) {
  const raw = (hex || '#111827').replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const n = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return rgb(0.07, 0.09, 0.15);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export async function editPdfProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: EditPdfOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, stamps: options.stamps?.length }, 'Starting Edit PDF');

  if (!inputFileKeys.length) throw new Error('No input file provided for edit');
  const stamps = Array.isArray(options.stamps) ? options.stamps : [];
  if (!stamps.length) throw new Error('Add at least one text or image stamp');

  let localInputPath = '';
  const imagePaths: string[] = [];
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const bytes = await fs.promises.readFile(localInputPath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const pageCount = pdf.getPageCount();

    // Optional image inputs follow the PDF (inputFiles[1..]) for image stamps in order.
    let nextImageIdx = 1;

    for (const stamp of stamps) {
      const pageIndex = Number(stamp.page) - 1;
      if (pageIndex < 0 || pageIndex >= pageCount) continue;
      const page = pdf.getPage(pageIndex);
      const { width, height } = page.getSize();

      const nx = Math.min(Math.max(stamp.x, 0), 1);
      const ny = Math.min(Math.max(stamp.y, 0), 1);

      if (stamp.type === 'image') {
        if (nextImageIdx >= inputFileKeys.length) {
          throw new Error('Image stamp is missing an uploaded image file');
        }
        const imgPath = await downloadFromS3(inputFileKeys[nextImageIdx++]);
        imagePaths.push(imgPath);
        const imgBytes = await fs.promises.readFile(imgPath);
        let embedded;
        try {
          embedded = await pdf.embedPng(imgBytes);
        } catch {
          embedded = await pdf.embedJpg(imgBytes);
        }
        const drawW = Math.max(12, (stamp.width ?? 0.2) * width);
        const drawH = Math.max(12, (stamp.height ?? 0.1) * height);
        const x = nx * width;
        const y = height - ny * height - drawH;
        page.drawImage(embedded, { x, y, width: drawW, height: drawH });
        continue;
      }

      const text = String(stamp.text || '').trim();
      if (!text) continue;
      const fontSize = stamp.fontSize && stamp.fontSize > 0 ? stamp.fontSize : 14;
      const x = nx * width;
      const y = height - ny * height - fontSize;
      page.drawText(text, {
        x,
        y,
        size: fontSize,
        font,
        color: parseColor(stamp.color),
      });
    }

    const outBytes = await pdf.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `edit_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, outBytes);

    const key = `pdf-saas-results/job-${jobId}/edit_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    imagePaths.forEach((p) => cleanupLocalFile(p));
    if (outPath) cleanupLocalFile(outPath);
  }
}
