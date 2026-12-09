import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { HtmlToPdfOptions } from '../../../shared/types';

export async function htmlToPdfProcessor(
  jobId: string,
  _inputFileKeys: string[],
  options: HtmlToPdfOptions
): Promise<{ outputFileKey: string }> {
  const url = String(options.url || '').trim();
  const html = String(options.html || '').trim();
  if (!url && !html) throw new Error('Provide a URL or HTML content');
  if (url && !/^https?:\/\//i.test(url)) throw new Error('URL must start with http:// or https://');

  logger.info({ jobId, hasUrl: !!url }, 'Starting HTML → PDF');

  let outPath = '';
  let browser: any = null;

  try {
    const puppeteer = await import('puppeteer');
    browser = await puppeteer.default.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
    const page = await browser.newPage();
    if (url) {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 60_000 });
    } else {
      await page.setContent(html, { waitUntil: 'networkidle0', timeout: 60_000 });
    }

    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `htmlpdf_${crypto.randomUUID()}.pdf`);

    await page.pdf({
      path: outPath,
      format: options.format === 'Letter' ? 'Letter' : 'A4',
      landscape: Boolean(options.landscape),
      printBackground: true,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
    });

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('HTML to PDF produced an empty file');
    }

    const key = `pdf-saas-results/job-${jobId}/html_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        /* ignore */
      }
    }
    if (outPath) cleanupLocalFile(outPath);
  }
}
