import { PDFDocument } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { FillPdfOptions } from '../../../shared/types';

export async function fillPdfProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: FillPdfOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId }, 'Starting Fill PDF (AcroForm)');

  if (!inputFileKeys.length) throw new Error('No input file provided for form fill');
  const values = options.values || {};

  let localInputPath = '';
  let outPath = '';

  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const bytes = await fs.promises.readFile(localInputPath);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const form = pdf.getForm();
    const fields = form.getFields();

    if (!fields.length) {
      throw new Error('This PDF has no fillable form fields');
    }

    for (const field of fields) {
      const name = field.getName();
      if (!(name in values)) continue;
      const raw = values[name];
      const ctor = field.constructor.name;

      try {
        if (ctor.includes('CheckBox')) {
          const box = form.getCheckBox(name);
          if (raw === true || raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') {
            box.check();
          } else {
            box.uncheck();
          }
        } else if (ctor.includes('Dropdown')) {
          form.getDropdown(name).select(String(raw));
        } else if (ctor.includes('RadioGroup')) {
          form.getRadioGroup(name).select(String(raw));
        } else if (ctor.includes('OptionList')) {
          form.getOptionList(name).select(String(raw));
        } else {
          form.getTextField(name).setText(String(raw ?? ''));
        }
      } catch (err) {
        logger.warn({ jobId, name, err }, 'Skipping form field that could not be filled');
      }
    }

    if (options.flatten !== false) {
      form.flatten();
    }

    const outBytes = await pdf.save();
    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `fill_${crypto.randomUUID()}.pdf`);
    await fs.promises.writeFile(outPath, outBytes);

    const key = `pdf-saas-results/job-${jobId}/fill_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
