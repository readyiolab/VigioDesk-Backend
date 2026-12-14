import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { executeBinary } from '../lib/exec';
import { logger } from '../lib/logger';
import { findRgbIccProfile, writePdfaDefPs } from '../lib/pdfaDef';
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
  let defPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `pdfa_${crypto.randomUUID()}.pdf`);

    const icc = findRgbIccProfile();
    if (!icc) {
      throw new Error(
        'PDF/A conversion needs an ICC profile. Install Ghostscript (with iccprofiles) or set PDFA_ICC_PROFILE to an sRGB .icc file.'
      );
    }
    defPath = writePdfaDefPs(icc, `job-${jobId}`);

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
      defPath,
      localInputPath,
    ];

    try {
      await executeBinary(gsBinary, args, { timeout: 120_000 });
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (msg.includes('ENOENT') || /was not found \(ENOENT\)/i.test(msg)) {
        if (process.platform === 'win32') {
          try {
            await executeBinary('gs', args, { timeout: 120_000 });
          } catch (err2: any) {
            const msg2 = String(err2?.message || err2);
            if (msg2.includes('ENOENT') || /was not found \(ENOENT\)/i.test(msg2)) {
              throw new Error(
                'Ghostscript is not installed on the worker (gswin64c / gs not found on PATH). Install Ghostscript to enable PDF/A.'
              );
            }
            throw err2;
          }
        } else {
          throw new Error(
            'Ghostscript is not installed on the worker (gs not found on PATH). Install Ghostscript to enable PDF/A.'
          );
        }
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
    if (defPath) cleanupLocalFile(defPath);
  }
}
