import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { RepairOptions } from '../../../shared/types';

export async function repairProcessor(
  jobId: string,
  inputFileKeys: string[],
  _options: RepairOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId }, 'Starting Repair PDF');
  if (!inputFileKeys.length) throw new Error('No input file provided');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `repair_${crypto.randomUUID()}.pdf`);

    // qpdf rewrite is a common salvage path for corrupt linearization / streams.
    try {
      await executeBinary('qpdf', [
        '--object-streams=generate',
        '--compress-streams=y',
        '--recompress-flate',
        '--',
        localInputPath,
        outPath,
      ]);
    } catch (err: any) {
      // Last resort: ignore warnings and force write what can be recovered.
      logger.warn({ jobId, err }, 'qpdf repair soft-failed; retrying with --warning-exit-0');
      await executeBinary('qpdf', [
        '--warning-exit-0',
        '--object-streams=generate',
        '--',
        localInputPath,
        outPath,
      ]);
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
