import { PDFDocument } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { MergeOptions } from '../../../shared/types';

export async function mergeProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: MergeOptions,
  onProgress?: (pct: number) => Promise<void> | void
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, fileCount: inputFileKeys.length }, 'Starting Merge PDF processing');

  const localPaths: string[] = [];
  let mergedLocalPath = '';

  try {
    // 1. Download all files from S3 with bounded concurrency
    const DOWNLOAD_CONCURRENCY = 4;
    const downloaded: string[] = new Array(inputFileKeys.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, inputFileKeys.length) }, async () => {
        while (next < inputFileKeys.length) {
          const i = next++;
          downloaded[i] = await downloadFromS3(inputFileKeys[i]!);
        }
      })
    );
    localPaths.push(...downloaded);
    await onProgress?.(45);

    // 2. Sort files if order is provided
    let sortedPaths = [...localPaths];
    if (options.order && options.order.length === localPaths.length) {
      sortedPaths = options.order.map((index) => localPaths[index]!);
    }

    const tempDir = path.join(process.cwd(), 'temp');
    mergedLocalPath = path.join(tempDir, `merged_${crypto.randomUUID()}.pdf`);

    // 3. Prefer qpdf (constant RAM, much faster on large PDFs); fallback to pdf-lib.
    let mergedWithQpdf = false;
    try {
      await executeBinary(
        'qpdf',
        ['--empty', '--pages', ...sortedPaths, '--', mergedLocalPath],
        { timeout: 120_000 }
      );
      mergedWithQpdf =
        fs.existsSync(mergedLocalPath) && fs.statSync(mergedLocalPath).size > 0;
    } catch {
      mergedWithQpdf = false;
    }

    if (!mergedWithQpdf) {
      const mergedPdf = await PDFDocument.create();
      for (const filePath of sortedPaths) {
        const fileBytes = await fs.promises.readFile(filePath);
        const pdf = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
        const copiedPages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
        copiedPages.forEach((page) => mergedPdf.addPage(page));
      }
      const mergedBytes = await mergedPdf.save();
      await fs.promises.writeFile(mergedLocalPath, mergedBytes);
    }

    await onProgress?.(85);

    // 4. Upload to S3
    const destinationKey = `pdf-saas-results/job-${jobId}/merged_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(mergedLocalPath, destinationKey, 'application/pdf');

    return { outputFileKey };
  } finally {
    // Cleanup temporary files
    localPaths.forEach((p) => cleanupLocalFile(p));
    if (mergedLocalPath) {
      cleanupLocalFile(mergedLocalPath);
    }
  }
}
