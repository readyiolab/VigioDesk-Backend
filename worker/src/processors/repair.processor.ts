import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { RepairOptions } from '../../../shared/types';

async function repairWithPdfLib(localInputPath: string, outPath: string): Promise<void> {
  const bytes = await fs.promises.readFile(localInputPath);
  const pdf = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const outBytes = await pdf.save({ useObjectStreams: true });
  await fs.promises.writeFile(outPath, outBytes);
}

export async function repairProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: RepairOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, force: options.force }, 'Starting Repair PDF');
  if (!inputFileKeys.length) throw new Error('No input file provided');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `repair_${crypto.randomUUID()}.pdf`);

    let usedQpdf = false;
    try {
      await executeBinary('qpdf', [
        '--object-streams=generate',
        '--compress-streams=y',
        '--recompress-flate',
        '--',
        localInputPath,
        outPath,
      ]);
      usedQpdf = true;
    } catch (err: any) {
      const msg = String(err?.message || err);
      const missing = msg.includes('ENOENT') || /was not found \(ENOENT\)/i.test(msg);
      if (!missing) {
        try {
          logger.warn({ jobId, err }, 'qpdf repair soft-failed; retrying with --warning-exit-0');
          await executeBinary('qpdf', [
            '--warning-exit-0',
            '--object-streams=generate',
            '--',
            localInputPath,
            outPath,
          ]);
          usedQpdf = true;
        } catch (err2: any) {
          logger.warn({ jobId, err: err2 }, 'qpdf rewrite failed; falling back to pdf-lib');
        }
      } else {
        logger.warn({ jobId }, 'qpdf not installed; falling back to pdf-lib repair');
      }
    }

    if (!usedQpdf || !fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      try {
        await repairWithPdfLib(localInputPath, outPath);
      } catch (libErr: any) {
        throw new Error(
          `Repair failed. ${usedQpdf ? '' : 'qpdf is not available and '}pdf-lib could not rebuild the file: ${
            libErr?.message || libErr
          }`
        );
      }
    }

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('Repair produced an empty file');
    }

    const key = `pdf-saas-results/job-${jobId}/repaired_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
