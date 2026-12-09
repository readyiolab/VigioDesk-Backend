import path from 'path';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { convertOfficeFileToPdf, convertPdfToOffice } from '../lib/officeToPdf';
import { OfficeConvertOptions, OfficeTargetFormat } from '../../../shared/types';

const FROM_PDF_FORMATS: OfficeTargetFormat[] = ['docx', 'pptx', 'xlsx'];

export async function officeConvertProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: OfficeConvertOptions
): Promise<{ outputFileKey: string }> {
  const direction = options.direction || 'to-pdf';
  logger.info({ jobId, direction, targetFormat: options.targetFormat }, 'Starting Office convert');

  if (inputFileKeys.length === 0) {
    throw new Error('No input file provided for Office conversion');
  }

  let localInputPath = '';
  let convertedLocalPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);

    if (direction === 'from-pdf') {
      const targetFormat = options.targetFormat;
      if (!targetFormat || !FROM_PDF_FORMATS.includes(targetFormat)) {
        throw new Error('PDF conversion requires targetFormat: docx, pptx, or xlsx');
      }
      const ext = path.extname(localInputPath).toLowerCase();
      if (ext !== '.pdf') {
        throw new Error('from-pdf conversion requires a PDF input file');
      }

      const converted = await convertPdfToOffice(localInputPath, targetFormat);
      convertedLocalPath = converted.path;
      const destinationKey = `pdf-saas-results/job-${jobId}/converted_${Date.now()}.${targetFormat}`;
      const outputFileKey = await uploadToS3(convertedLocalPath, destinationKey, converted.mime);
      return { outputFileKey };
    }

    // Office → PDF
    const ext = path.extname(localInputPath).toLowerCase();
    if (!['.docx', '.pptx', '.xlsx', '.doc', '.ppt', '.xls', '.odt', '.odp', '.ods'].includes(ext)) {
      throw new Error('to-pdf conversion requires a Word, Excel, or PowerPoint file');
    }

    convertedLocalPath = await convertOfficeFileToPdf(localInputPath);
    const destinationKey = `pdf-saas-results/job-${jobId}/converted_${Date.now()}.pdf`;
    const outputFileKey = await uploadToS3(convertedLocalPath, destinationKey, 'application/pdf');
    return { outputFileKey };
  } finally {
    cleanupLocalFile(localInputPath);
    if (convertedLocalPath) {
      cleanupLocalFile(convertedLocalPath);
    }
  }
}
