import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { UnlockOptions } from '../../../shared/types';

export async function unlockProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: UnlockOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId }, 'Starting Unlock PDF processing');

  if (inputFileKeys.length === 0) {
    throw new Error('No input file provided for unlock');
  }

  const password = String(options.password || '');
  if (!password) {
    throw new Error('Password is required to unlock this PDF');
  }

  let localInputPath = '';
  let unlockedLocalPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);

    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    unlockedLocalPath = path.join(tempDir, `unlocked_${crypto.randomUUID()}.pdf`);

    // qpdf --password=... --decrypt in.pdf out.pdf
    try {
      await executeBinary('qpdf', [
        `--password=${password}`,
        '--decrypt',
        localInputPath,
        unlockedLocalPath,
      ]);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (/invalid password|incorrect password|password/i.test(msg)) {
        throw new Error('Incorrect password for this PDF');
      }
      throw new Error('Could not unlock this PDF. Check the password and try again.');
    }

    if (!fs.existsSync(unlockedLocalPath) || fs.statSync(unlockedLocalPath).size === 0) {
      throw new Error('Unlock produced an empty file');
    }

    const destinationKey = `pdf-saas-results/job-${jobId}/unlocked_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(unlockedLocalPath, destinationKey, 'application/pdf');
    return { outputFileKey };
  } finally {
    cleanupLocalFile(localInputPath);
    if (unlockedLocalPath) cleanupLocalFile(unlockedLocalPath);
  }
}
