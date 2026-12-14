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

  logger.info({ jobId, hasUrl: !!url, htmlLen: html.length }, 'Starting HTML → PDF');

  let outPath = '';
  let browser: any = null;

  try {
    const puppeteer = await import('puppeteer');
    browser = await puppeteer.default.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--font-render-hinting=none',
      ],
    });
    const page = await browser.newPage();
    const landscape = Boolean(options.landscape);
    await page.setViewport({
      width: landscape ? 1280 : 1024,
      height: landscape ? 800 : 1400,
      deviceScaleFactor: 1,
    });
    // Use screen styles — print CSS often hides the whole page (blank PDF).
    await page.emulateMediaType('screen');

    if (url) {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 90_000 });
    } else {
      // Wrap fragments so they always render as a full document.
      const doc = /<html[\s>]/i.test(html)
        ? html
        : `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>
            html,body{margin:0;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
            font-size:16px;line-height:1.5;color:#111;background:#fff}
            img,svg,video,canvas{max-width:100%;height:auto}
          </style></head><body>${html}</body></html>`;
      await page.setContent(doc, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      // Allow fonts / late layout after DOM ready
      await new Promise((r) => setTimeout(r, 400));
    }

    try {
      await page.evaluate(async () => {
        // @ts-ignore - browser context
        if (document.fonts?.ready) await document.fonts.ready;
        const total = Math.max(
          // @ts-ignore
          document.body?.scrollHeight || 0,
          // @ts-ignore
          document.documentElement?.scrollHeight || 0
        );
        const step = 800;
        for (let y = 0; y < Math.min(total, 12000); y += step) {
          // @ts-ignore
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 40));
        }
        // @ts-ignore
        window.scrollTo(0, 0);
      });
    } catch {
      /* optional enrichment */
    }

    // Guard against blank pages (blocked URL, empty body, etc.).
    const contentCheck = await page.evaluate(() => {
      // @ts-ignore
      const body = document.body;
      if (!body) return { ok: false, reason: 'no-body' };
      const text = (body.innerText || '').replace(/\s+/g, ' ').trim();
      const hasMedia = !!body.querySelector('img,svg,canvas,video,iframe');
      return {
        ok: text.length >= 2 || hasMedia,
        textLen: text.length,
        hasMedia,
      };
    });
    if (!contentCheck?.ok) {
      throw new Error(
        url
          ? 'The page loaded with no visible content (site may block headless browsers). Try pasting HTML instead, or use a public URL.'
          : 'HTML produced no visible content to print. Check that your HTML has body text or images.'
      );
    }

    const tempDir = path.join(process.cwd(), 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
    outPath = path.join(tempDir, `htmlpdf_${crypto.randomUUID()}.pdf`);

    await page.pdf({
      path: outPath,
      format: options.format === 'Letter' ? 'Letter' : 'A4',
      landscape,
      printBackground: true,
      // false: CSS @page size often collapses to a blank sheet
      preferCSSPageSize: false,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
    });

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('HTML to PDF produced an empty file');
    }
    // Tiny PDFs are almost always blank shells
    if (fs.statSync(outPath).size < 800) {
      throw new Error('HTML to PDF produced a blank PDF. The page content could not be rendered.');
    }

    logger.info(
      { jobId, bytes: fs.statSync(outPath).size, textLen: contentCheck.textLen },
      'HTML → PDF rendered'
    );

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
