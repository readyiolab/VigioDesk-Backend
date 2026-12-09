import { logger } from '../lib/logger';
import { WorkflowOptions, ToolName } from '../../../shared/types';
import { mergeProcessor } from './merge.processor';
import { splitProcessor } from './split.processor';
import { compressProcessor } from './compress.processor';
import { rotateProcessor } from './rotate.processor';
import { watermarkProcessor } from './watermark.processor';
import { protectProcessor } from './protect.processor';
import { unlockProcessor } from './unlock.processor';
import { pageNumbersProcessor } from './pageNumbers.processor';
import { ocrProcessor } from './ocr.processor';
import { organizeProcessor } from './organize.processor';
import { cropProcessor } from './crop.processor';
import { redactProcessor } from './redact.processor';
import { editPdfProcessor } from './editPdf.processor';
import { fillPdfProcessor } from './fillPdf.processor';
import { pdfaProcessor } from './pdfa.processor';
import { repairProcessor } from './repair.processor';
import { pdfToMarkdownProcessor } from './pdfToMarkdown.processor';

type Proc = (
  jobId: string,
  inputFiles: string[],
  options: any
) => Promise<{ outputFileKey: string }>;

const STEP_PROCESSORS: Partial<Record<ToolName, Proc>> = {
  merge: mergeProcessor,
  split: splitProcessor,
  compress: compressProcessor,
  rotate: rotateProcessor,
  watermark: watermarkProcessor,
  protect: protectProcessor,
  unlock: unlockProcessor,
  pageNumbers: pageNumbersProcessor,
  ocr: ocrProcessor,
  organize: organizeProcessor,
  crop: cropProcessor,
  redact: redactProcessor,
  editPdf: editPdfProcessor,
  fillPdf: fillPdfProcessor,
  pdfa: pdfaProcessor,
  repair: repairProcessor,
  pdfToMarkdown: pdfToMarkdownProcessor,
};

const BLOCKED = new Set<ToolName>([
  'workflow',
  'htmlToPdf',
  'compare',
  'jpgToPdf',
  'scanToPdf',
  'officeConvert',
  'pdfToJpg',
]);

export async function workflowProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: WorkflowOptions
): Promise<{ outputFileKey: string }> {
  const steps = Array.isArray(options.steps) ? options.steps : [];
  if (!steps.length) throw new Error('Workflow requires at least one step');
  if (!inputFileKeys.length) throw new Error('Workflow requires an input PDF');

  logger.info({ jobId, stepCount: steps.length }, 'Starting workflow');

  let currentKey = inputFileKeys[0];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const tool = step.tool as ToolName;
    if (!tool || BLOCKED.has(tool)) {
      throw new Error(`Workflow step ${i + 1} uses an unsupported tool`);
    }
    const proc = STEP_PROCESSORS[tool];
    if (!proc) throw new Error(`Workflow step ${i + 1}: no processor for ${tool}`);

    logger.info({ jobId, step: i + 1, tool }, 'Workflow step');
    const result = await proc(`${jobId}-s${i + 1}`, [currentKey], step.options || {});
    currentKey = result.outputFileKey;
  }

  return { outputFileKey: currentKey };
}
