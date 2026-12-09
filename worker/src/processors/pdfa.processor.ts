import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { PdfaOptions } from '../../../shared/types';

export async function pdfaProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: PdfaOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId, level: options.level }, 'Starting PDF/A conversion');
  if (!inputFileKeys.length) throw new Error('No input file provided');

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `pdfa_${crypto.randomUUID()}.pdf`);

    const level = options.level === '1b' ? '1' : '2';
    const gsBinary = process.platform === 'win32' ? 'gswin64c' : 'gs';
    const args = [
      '-dPDFA=' + level,
      '-dBATCH',
      '-dNOPAUSE',
      '-dNOOUTERSAVE',
      '-sColorConversionStrategy=RGB',
      '-sDEVICE=pdfwrite',
      '-dPDFACompatibilityPolicy=1',
      `-sOutputFile=${outPath}`,
      localInputPath,
    ];

    try {
      await executeBinary(gsBinary, args);
    } catch (err: any) {
      if (process.platform === 'win32' && String(err?.message || '').includes('ENOENT')) {
        await executeBinary('gs', args);
      } else {
        throw err;
      }
    }

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('PDF/A conversion produced an empty file');
    }

    const key = `pdf-saas-results/job-${jobId}/pdfa_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
