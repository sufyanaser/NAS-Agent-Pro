import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import type { Job, Config } from './types.js';
import { ExecutionPolicy } from './policy.js';

type BrowserStep =
  | { action: 'click'; selector: string }
  | { action: 'fill'; selector: string; value: string }
  | { action: 'press'; selector: string; value: string }
  | { action: 'wait_for'; selector: string };

function stepsFromJob(job: Job): BrowserStep[] {
  const value: unknown = job.prompt ? JSON.parse(job.prompt) : [];
  if (!Array.isArray(value) || value.length > 20) throw new Error('Browser steps must be an array of up to 20 actions');
  for (const step of value) {
    if (!step || typeof step !== 'object') throw new Error('Invalid browser action');
    const item = step as Record<string, unknown>;
    if (!['click', 'fill', 'press', 'wait_for'].includes(String(item.action)) ||
        typeof item.selector !== 'string' || item.selector.length === 0 || item.selector.length > 500) {
      throw new Error('Invalid browser action');
    }
    if ((item.action === 'fill' || item.action === 'press') &&
        (typeof item.value !== 'string' || item.value.length > 10_000)) throw new Error('Invalid browser action value');
  }
  return value as BrowserStep[];
}

export async function runBrowserTask(job: Job, policy: ExecutionPolicy, config: Config, signal: AbortSignal): Promise<string> {
  const url = new URL(job.source);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid browser URL');
  const steps = stepsFromJob(job);
  if (job.destination) {
    if (!/\.png$/i.test(job.destination)) throw new Error('Screenshot destination must be a .png file');
    policy.write(job.destination);
  }
  const browser = await chromium.launch(config.browserExecutable
    ? { executablePath: config.browserExecutable, headless: true }
    : { channel: 'msedge', headless: true });
  const abort = (): void => { void browser.close(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    for (const step of steps) {
      signal.throwIfAborted();
      const locator = page.locator(step.selector).first();
      if (step.action === 'click') await locator.click();
      if (step.action === 'fill') await locator.fill(step.value);
      if (step.action === 'press') await locator.press(step.value);
      if (step.action === 'wait_for') await locator.waitFor();
    }
    signal.throwIfAborted();
    const result: Record<string, unknown> = {
      url: page.url(), title: await page.title(),
      text: (await page.locator('body').innerText()).slice(0, 40_000),
      verified: true,
    };
    if (job.destination) {
      const image = await page.screenshot({ fullPage: true, type: 'png' });
      signal.throwIfAborted();
      const screenshot = policy.write(job.destination);
      await writeFile(screenshot, image, { flag: 'wx', mode: 0o600 });
      result.screenshot = screenshot;
      result.screenshotSha256 = createHash('sha256').update(image).digest('hex');
    }
    return JSON.stringify(result);
  } finally {
    signal.removeEventListener('abort', abort);
    await browser.close();
  }
}
