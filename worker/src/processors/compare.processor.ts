import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { extractPdfText } from '../lib/pdfText';
import { CompareOptions } from '../../../shared/types';

function normalizeLines(text: string, ignoreWhitespace: boolean): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => (ignoreWhitespace ? l.replace(/\s+/g, ' ').trim() : l))
    .filter((l) => (ignoreWhitespace ? l.length > 0 : true));
}

function diffLines(a: string[], b: string[]): string[] {
  const out: string[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined && right !== undefined) {
      out.push(`+ ${right}`);
    } else if (right === undefined && left !== undefined) {
      out.push(`- ${left}`);
    } else if (left !== right) {
      out.push(`- ${left}`);
      out.push(`+ ${right}`);
    }
  }
  return out.slice(0, 800);
}

export async function compareProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: CompareOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId }, 'Starting Compare PDF');
  if (inputFileKeys.length < 2) throw new Error('Compare requires two PDF files');

  let leftPath = '';
  let rightPath = '';
  let outPath = '';

  try {
    leftPath = await downloadFromS3(inputFileKeys[0]);
    rightPath = await downloadFromS3(inputFileKeys[1]);
    const ignoreWs = options.ignoreWhitespace !== false;
    // requireText on the first file so missing pdftotext / empty scans fail clearly.
    const leftText = await extractPdfText(leftPath, { requireText: true });
    const rightText = await extractPdfText(rightPath, { requireText: true });
    const diffs = diffLines(normalizeLines(leftText, ignoreWs), normalizeLines(rightText, ignoreWs));

    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Courier);
    const fontSize = 9;
    const margin = 40;
    let page = pdf.addPage([612, 792]);
    let y = 752;

    const write = (line: string, color = rgb(0.1, 0.1, 0.1)) => {
      if (y < margin + fontSize) {
        page = pdf.addPage([612, 792]);
        y = 752;
      }
      const clipped = line.length > 95 ? `${line.slice(0, 92)}...` : line;
      page.drawText(clipped, { x: margin, y, size: fontSize, font, color });
      y -= fontSize + 3;
    };

    write('PDF comparison report', rgb(0.05, 0.2, 0.55));
    y -= 8;
    write(`Left:  ${path.basename(leftPath)}`);
    write(`Right: ${path.basename(rightPath)}`);
    y -= 8;

    if (!leftText && !rightText) {
      write('No extractable text in either PDF. Run OCR first for scanned files.');
    } else if (!diffs.length) {
      write('No textual differences detected.');
    } else {
      write(`Changes (${diffs.length} lines):`);
      y -= 4;
      for (const line of diffs) {
        const color = line.startsWith('+')
          ? rgb(0.05, 0.45, 0.2)
          : line.startsWith('-')
            ? rgb(0.65, 0.1, 0.1)
            : rgb(0.15, 0.15, 0.15);
        write(line, color);
      }
    }

    const bytes = await pdf.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `compare_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, bytes);

    const key = `pdf-saas-results/job-${jobId}/compare_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(leftPath);
    cleanupLocalFile(rightPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
