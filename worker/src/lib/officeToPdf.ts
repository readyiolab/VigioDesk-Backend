import fs from 'fs';
import path from 'path';
import { executeBinary } from './exec';

async function runLibreOffice(args: string[]): Promise<void> {
  const loBinary = process.platform === 'win32' ? 'soffice' : 'libreoffice';
  try {
    await executeBinary(loBinary, args);
  } catch (loErr: any) {
    const msg = String(loErr?.message || loErr);
    if (process.platform === 'win32' && msg.includes('ENOENT')) {
      try {
        await executeBinary('libreoffice', args);
        return;
      } catch (fallbackErr: any) {
        const fb = String(fallbackErr?.message || fallbackErr);
        if (fb.includes('ENOENT')) {
          throw new Error(
            'LibreOffice is not installed on the worker (soffice / libreoffice not found on PATH). Install LibreOffice to enable Office Convert.'
          );
        }
        throw fallbackErr;
      }
    }
    if (msg.includes('ENOENT')) {
      throw new Error(
        'LibreOffice is not installed on the worker (soffice / libreoffice not found on PATH). Install LibreOffice to enable Office Convert.'
      );
    }
    throw loErr;
  }
}

/**
 * Converts a local Office file (.docx, etc.) to PDF via LibreOffice headless.
 * Returns the path to the generated PDF in the same temp directory.
 */
export async function convertOfficeFileToPdf(localInputPath: string): Promise<string> {
  const tempDir = path.dirname(localInputPath);
  const inputBasename = path.basename(localInputPath, path.extname(localInputPath));
  const convertedLocalPath = path.join(tempDir, `${inputBasename}.pdf`);

  await runLibreOffice(['--headless', '--convert-to', 'pdf', '--outdir', tempDir, localInputPath]);

  if (!fs.existsSync(convertedLocalPath) || fs.statSync(convertedLocalPath).size === 0) {
    throw new Error('LibreOffice failed to generate converted PDF');
  }

  return convertedLocalPath;
}

const OFFICE_MIME: Record<'docx' | 'pptx' | 'xlsx', string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/**
 * Converts a local PDF to Word / PowerPoint / Excel via LibreOffice.
 * Quality depends on LibreOffice's PDF import filter; layout is best-effort.
 */
export async function convertPdfToOffice(
  localInputPath: string,
  targetFormat: 'docx' | 'pptx' | 'xlsx'
): Promise<{ path: string; mime: string }> {
  const tempDir = path.dirname(localInputPath);
  const inputBasename = path.basename(localInputPath, path.extname(localInputPath));
  const convertedLocalPath = path.join(tempDir, `${inputBasename}.${targetFormat}`);

  await runLibreOffice([
    '--headless',
    '--convert-to',
    targetFormat,
    '--outdir',
    tempDir,
    localInputPath,
  ]);

  if (!fs.existsSync(convertedLocalPath) || fs.statSync(convertedLocalPath).size === 0) {
    throw new Error(`LibreOffice failed to convert PDF to ${targetFormat.toUpperCase()}`);
  }

  return { path: convertedLocalPath, mime: OFFICE_MIME[targetFormat] };
}
