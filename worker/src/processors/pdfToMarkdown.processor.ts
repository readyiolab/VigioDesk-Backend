import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { downloadFromS3, uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { extractPdfText } from '../lib/pdfText';
import { PdfToMarkdownOptions } from '../../../shared/types';

function toMarkdown(text: string, structured: boolean): string {
  if (!text.trim()) {
    return '# PDF\n\n_(No extractable text layer. Run OCR first.)_\n';
  }
  if (!structured) {
    return `# Document\n\n${text}\n`;
  }

  const lines = text.split(/\r?\n/);
  const out: string[] = ['# Document', ''];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push('');
      continue;
    }
    if (/^[A-Z0-9][A-Z0-9 \-_/&]{8,}$/.test(trimmed) && trimmed.length < 80) {
      out.push(`## ${trimmed}`);
      out.push('');
      continue;
    }
    if (/^\d+(\.\d+)*\s+\S/.test(trimmed)) {
      out.push(`### ${trimmed}`);
      out.push('');
      continue;
    }
    if (/^([-*•]|\d+\.)\s+/.test(trimmed)) {
      out.push(`- ${trimmed.replace(/^([-*•]|\d+\.)\s+/, '')}`);
      continue;
    }
    out.push(trimmed);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

export async function pdfToMarkdownProcessor(
  jobId: string,
  inputFileKeys: string[],
  options: PdfToMarkdownOptions
): Promise<{ outputFileKey: string }> {
  logger.info({ jobId }, 'Starting PDF → Markdown');
  if (!inputFileKeys.length) throw new Error('No input file provided');

  let localInputPath = '';
  let outPath = '';
  try {
    localInputPath = await downloadFromS3(inputFileKeys[0]);
    const text = await extractPdfText(localInputPath);
    const md = toMarkdown(text, options.structured !== false);

    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `md_${crypto.randomUUID()}.md`);
    await fs.promises.writeFile(outPath, md, 'utf8');

    const key = `pdf-saas-results/job-${jobId}/document_${Date.now()}.md`;
    return {
      outputFileKey: await uploadToS3(outPath, key, 'text/markdown; charset=utf-8'),
    };
  } finally {
    cleanupLocalFile(localInputPath);
    if (outPath) cleanupLocalFile(outPath);
  }
}
