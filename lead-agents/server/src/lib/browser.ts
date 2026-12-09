import type { Browser } from 'playwright';
import { config } from '../config.js';
import { logger } from './logger.js';

let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = import('playwright')
      .then(({ chromium }) => chromium.launch({ headless: true }))
      .catch((error: unknown) => {
        browserPromise = null;
        throw new Error(
          `Playwright Chromium is not available (${error instanceof Error ? error.message : String(error)}). Run: npx playwright install chromium`,
        );
      });
  }
  return browserPromise;
}

export async function renderPage(url: string): Promise<{ html: string; finalUrl: string; status: number }> {
  const browser = await getBrowser();
  const context = await browser.newContext({ userAgent: config.userAgent, javaScriptEnabled: true });
  // Only the document and its scripts/XHR: skip images, media and fonts.
  await context.route('**/*', (route) => {
    const type = route.request().resourceType();
    return ['image', 'media', 'font'].includes(type) ? route.abort() : route.continue();
  });
  const page = await context.newPage();
  try {
    // Sites with analytics or polling never reach "networkidle": load the document, then give
    // client-side rendering up to 8 seconds to settle.
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    const html = await page.content();
    return { html, finalUrl: page.url(), status: response?.status() ?? 200 };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function closeBrowser(): Promise<void> {
  if (!browserPromise) return;
  try {
    const browser = await browserPromise;
    await browser.close();
  } catch (error) {
    logger.debug({ err: error }, 'browser close failed');
  } finally {
    browserPromise = null;
  }
}
