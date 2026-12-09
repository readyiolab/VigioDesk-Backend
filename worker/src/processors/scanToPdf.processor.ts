import { jpgToPdfProcessor } from './jpgToPdf.processor';
import { ScanToPdfOptions } from '../../../shared/types';

/** Scan → PDF is the image→PDF path with scan-oriented defaults. */
export async function scanToPdfProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: ScanToPdfOptions
): Promise<{ outputFileKey: string }> {
  return jpgToPdfProcessor(jobId, inputFileKeys, {
    fit: options.fit || 'contain',
    orientation: options.orientation || 'portrait',
  });
}
