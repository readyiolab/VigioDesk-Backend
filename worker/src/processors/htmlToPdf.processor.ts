import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { uploadToS3, cleanupLocalFile } from '../storage/s3';
import { logger } from '../lib/logger';
import { HtmlToPdfOptions } from '../../../shared/types';

// Managed shared Chromium instance — avoids spawning a +300MB browser per job.
let sharedBrowser: any = null;
let sharedBrowserLaunch: Promise<any> | null = null;
let pagesRendered = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const MAX_PAGES_BEFORE_RECYCLE = 40;
const IDLE_CLOSE_MS = 60_000;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b! >= 16 && b! <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b! >= 64 && b! <= 127) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true;
  if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
  return false;
}

async function assertSafePublicUrl(rawUrl: string): Promise<void> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL must start with http:// or https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Private or internal URLs are not allowed.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private or internal IP addresses are not allowed.');
    return;
  }
  const addrs = await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('URL resolves to a private or blocked address.');
  }
}

async function getBrowser(): Promise<any> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (sharedBrowser && sharedBrowser.connected && pagesRendered < MAX_PAGES_BEFORE_RECYCLE) {
    return sharedBrowser;
  }
  if (sharedBrowser) {
    await sharedBrowser.close().catch(() => undefined);
    sharedBrowser = null;
    pagesRendered = 0;
  }
  if (!sharedBrowserLaunch) {
    sharedBrowserLaunch = (async () => {
      const puppeteer = await import('puppeteer');
      const b = await puppeteer.default.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--font-render-hinting=none',
        ],
      });
      b.on('disconnected', () => {
        if (sharedBrowser === b) sharedBrowser = null;
      });
      sharedBrowser = b;
      pagesRendered = 0;
      return b;
    })().finally(() => {
      sharedBrowserLaunch = null;
    });
  }
  return sharedBrowserLaunch;
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const b = sharedBrowser;
    sharedBrowser = null;
    pagesRendered = 0;
    if (b) void b.close().catch(() => undefined);
  }, IDLE_CLOSE_MS);
}

export async function closeHtmlToPdfBrowser(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const b = sharedBrowser;
  sharedBrowser = null;
  pagesRendered = 0;
  if (b) await b.close().catch(() => undefined);
}

export async function htmlToPdfProcessor(
  jobId: string,
  _inputFileKeys: string[],
  options: HtmlToPdfOptions,
  onProgress?: (pct: number) => Promise<void> | void
): Promise<{ outputFileKey: string }> {
  const url = String(options.url || '').trim();
  const html = String(options.html || '').trim();
  if (!url && !html) throw new Error('Provide a URL or HTML content');
  if (url) await assertSafePublicUrl(url);

  logger.info({ jobId, hasUrl: !!url, htmlLen: html.length }, 'Starting HTML → PDF');

  let outPath = '';
  let page: any = null;

  try {
    const browser = await getBrowser();
    page = await browser.newPage();
    pagesRendered += 1;

    const landscape = Boolean(options.landscape);
    await page.setViewport({
      width: landscape ? 1280 : 1024,
      height: landscape ? 800 : 1400,
      deviceScaleFactor: 1,
    });
    // Use screen styles — print CSS often hides the whole page (blank PDF).
    await page.emulateMediaType('screen');

    if (url) {
      // Abort requests to private/metadata IPs (defense against redirects/subresources).
      await page.setRequestInterception(true);
      page.on('request', (req: any) => {
        try {
          const reqUrl = new URL(req.url());
          if (reqUrl.protocol === 'http:' || reqUrl.protocol === 'https:') {
            const h = reqUrl.hostname.toLowerCase();
            if (h === 'localhost' || (net.isIP(h) && isPrivateIp(h))) {
              void req.abort();
              return;
            }
          }
          void req.continue();
        } catch {
          void req.continue();
        }
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await new Promise((r) => setTimeout(r, 800));
    } else {
      // Wrap fragments so they always render as a full document.
      const doc = /<html[\s>]/i.test(html)
        ? html
        : `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>
            html,body{margin:0;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
            font-size:16px;line-height:1.5;color:#111;background:#fff}
            img,svg,video,canvas{max-width:100%;height:auto}
          </style></head><body>${html}</body></html>`;
      await page.setContent(doc, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      // Allow fonts / late layout after DOM ready
      await new Promise((r) => setTimeout(r, 400));
    }

    await onProgress?.(55);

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

    await onProgress?.(85);
    const key = `pdf-saas-results/job-${jobId}/html_${Date.now()}.pdf`;
    return { outputFileKey: await uploadToS3(outPath, key, 'application/pdf') };
  } finally {
    if (page) {
      await page.close().catch(() => undefined);
    }
    scheduleIdleClose();
    if (outPath) cleanupLocalFile(outPath);
  }
}
