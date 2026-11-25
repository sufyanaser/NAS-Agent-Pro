import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { Config } from './types.js';
import { assertPublicUrl, type NetGuardOptions } from './netguard.js';
import { startGuardProxy, type GuardProxy } from './guard-proxy.js';

/**
 * Authorized-browser channel for ordinary ChatGPT and Claude conversations. There is no official API for the chats a
 * person has in these products, so the only route to them is the owner's own signed-in browser. This driver uses a
 * dedicated browser profile that the owner signs in to once, by hand (`bridge-login`). It never reads or exports
 * cookies, storage or tokens, never fills a credential, and stops with `needs_human` at a sign-in page or a
 * verification challenge: it does not try to get past either. Top-level navigation stays on the platform's own hosts,
 * and every connection goes through the public-only guard proxy.
 */

export type Platform = 'chatgpt' | 'claude';

export interface PlatformSpec {
  platform: Platform;
  /** Hosts the browser may navigate to at top level. Sub-resources are not limited by this list. */
  hosts: string[];
  base: string;
  newChat: string;
  conversationUrl(id: string): string;
  idFromUrl(url: string): string | null;
  composer: string[];
  send: string[];
  stop: string[];
  userMessage: string;
  assistantMessage: string;
  link: string;
  /** Pages that mean "not signed in". */
  loginUrl: RegExp;
}

export const PLATFORMS: Record<Platform, PlatformSpec> = {
  chatgpt: {
    platform: 'chatgpt', hosts: ['chatgpt.com', 'chat.openai.com', 'auth.openai.com', 'openai.com'],
    base: 'https://chatgpt.com/', newChat: 'https://chatgpt.com/',
    conversationUrl: (id) => `https://chatgpt.com/c/${id}`,
    idFromUrl: (url) => /\/c\/([0-9a-f-]{8,64})(?:[/?#]|$)/i.exec(url)?.[1] ?? null,
    composer: ['#prompt-textarea', 'div[contenteditable="true"][role="textbox"]', 'textarea'],
    send: ['[data-testid="send-button"]', 'button[aria-label*="Send"]'],
    stop: ['[data-testid="stop-button"]', 'button[aria-label*="Stop"]'],
    userMessage: '[data-message-author-role="user"]', assistantMessage: '[data-message-author-role="assistant"]',
    link: 'a[href*="/c/"]', loginUrl: /(auth\.openai\.com|\/auth\/login|\/log-in)/i,
  },
  claude: {
    platform: 'claude', hosts: ['claude.ai'],
    base: 'https://claude.ai/', newChat: 'https://claude.ai/new',
    conversationUrl: (id) => `https://claude.ai/chat/${id}`,
    idFromUrl: (url) => /\/chat\/([0-9a-f-]{8,64})(?:[/?#]|$)/i.exec(url)?.[1] ?? null,
    composer: ['div[contenteditable="true"][role="textbox"]', 'div.ProseMirror[contenteditable="true"]', '[data-testid="chat-input"]', 'textarea'],
    send: ['button[aria-label="Send message"]', 'button[aria-label*="Send"]'],
    stop: ['button[aria-label="Stop response"]', 'button[aria-label*="Stop"]'],
    userMessage: '[data-testid="user-message"]', assistantMessage: '.font-claude-response, [data-testid="assistant-message"]',
    link: 'a[href*="/chat/"]', loginUrl: /(\/login|\/logout|accounts\.google\.com)/i,
  },
};

/** The platform needs a person: signed out, or showing a verification challenge. Never retried or worked around. */
export class NeedsHuman extends Error {
  constructor(readonly reason: string) {
    super(`needs_human: ${reason}. Nothing was bypassed. A person must finish this in the bridge browser profile (npm run cli -- bridge-login <platform>); NAS Agent Pro never enters credentials or solves verification challenges.`);
  }
}

export interface WebChatOptions {
  stateDir: string;
  spec: PlatformSpec;
  headless: boolean;
  minActionDelayMs: number;
  responseTimeoutMs: number;
  browserExecutable?: string;
  /** Tests only: serve the platform from a local address and run without a signed-in profile. */
  testMode?: boolean;
  /** Tests only: override network guard options (e.g. custom resolver for redirect tests). */
  guard?: NetGuardOptions;
}

/** Caches public-URL checks keyed by protocol and host so non-HTTP/WS schemes cannot reuse a cached public host. */
export function createUrlChecker(guard: NetGuardOptions): (target: URL) => Promise<void> {
  const decisions = new Map<string, Promise<void>>();
  return (target: URL): Promise<void> => {
    const key = `${target.protocol}//${target.host}`;
    let decision = decisions.get(key);
    if (!decision) { decision = assertPublicUrl(target, guard); decisions.set(key, decision); }
    return decision;
  };
}

export interface ChatMessage { role: 'user' | 'assistant'; text: string }
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function profileDirFor(stateDir: string, platform: Platform): string { return join(stateDir, 'browser-profiles', platform); }

export class WebChat {
  private context?: BrowserContext;
  private proxy?: GuardProxy;
  private page?: Page;
  private lastAction = 0;
  constructor(private readonly options: WebChatOptions) {}

  private get spec(): PlatformSpec { return this.options.spec; }

  private async pause(): Promise<void> {
    const wait = this.lastAction + this.options.minActionDelayMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastAction = Date.now();
  }

  async open(): Promise<void> {
    const profile = profileDirFor(this.options.stateDir, this.spec.platform);
    if (!this.options.testMode && !existsSync(profile)) throw new NeedsHuman(`no signed-in browser profile exists for ${this.spec.platform}`);
    mkdirSync(profile, { recursive: true });
    const guard: NetGuardOptions = this.options.guard ?? { allowPrivate: this.options.testMode === true, allowedHosts: [] };
    this.proxy = await startGuardProxy(guard);
    // In Chromium proxy syntax, `<-loopback>` subtracts the implicit loopback bypass so loopback/redirects go THROUGH the guard proxy.
    const network = {
      proxy: { server: `http://127.0.0.1:${this.proxy.port}`, bypass: '<-loopback>' },
      args: [
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ...(this.options.testMode ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1']),
      ],
    };
    const launch = this.options.browserExecutable ? { executablePath: this.options.browserExecutable } : { channel: 'msedge' as const };
    this.context = await chromium.launchPersistentContext(profile, { ...launch, headless: this.options.headless, acceptDownloads: false, serviceWorkers: 'block', ...network });
    const allowed = new Set(this.spec.hosts);
    const checkPublic = createUrlChecker(guard);
    // Top-level navigation stays on the platform, and every subresource/frame/WebSocket must pass the public network guard.
    await this.context.route('**/*', async (route) => {
      const request = route.request();
      let target: URL;
      try { target = new URL(request.url()); } catch { await route.abort('blockedbyclient'); return; }
      if (['data:', 'blob:', 'about:'].includes(target.protocol)) { await route.continue(); return; }
      const host = target.hostname.toLowerCase();
      if (request.isNavigationRequest() && request.frame().parentFrame() === null) {
        const local = this.options.testMode === true && (host === '127.0.0.1' || host === 'localhost');
        if (!local && ![...allowed].some((entry) => host === entry || host.endsWith(`.${entry}`))) { await route.abort('blockedbyclient'); return; }
      }
      try { await checkPublic(target); await route.continue(); }
      catch { await route.abort('blockedbyclient'); }
    });
    await this.context.routeWebSocket(/.*/, async (socket) => {
      try { await checkPublic(new URL(socket.url())); socket.connectToServer(); }
      catch { await socket.close(); }
    });
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    this.page.setDefaultTimeout(15_000);
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    await this.proxy?.close().catch(() => undefined);
  }

  private get tab(): Page { if (!this.page) throw new Error('The browser is not open'); return this.page; }

  /** Signed out, or a verification challenge: stop and say so. */
  private async assertUsable(): Promise<void> {
    const page = this.tab;
    const url = page.url();
    if (this.spec.loginUrl.test(url)) throw new NeedsHuman('the platform is showing its sign-in page');
    const title = (await page.title().catch(() => '')).toLowerCase();
    const challenge = /just a moment|attention required|are you (a )?human|verify you are human|security check/.test(title)
      || (await page.locator('iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]').count().catch(() => 0)) > 0;
    if (challenge) throw new NeedsHuman('the platform is showing a verification challenge');
  }

  private async go(url: string): Promise<void> {
    await this.pause();
    await this.tab.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await this.tab.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    await this.assertUsable();
  }

  private async firstVisible(selectors: string[], timeoutMs = 10_000): Promise<ReturnType<Page['locator']>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const selector of selectors) {
        const locator = this.tab.locator(selector).first();
        if (await locator.isVisible().catch(() => false)) return locator;
      }
      await sleep(250);
    }
    await this.assertUsable();
    throw new Error(`The page did not show the expected control (${selectors[0]}). The platform's layout may have changed.`);
  }

  private async anyVisible(selectors: string[]): Promise<boolean> {
    for (const selector of selectors) if (await this.tab.locator(selector).first().isVisible().catch(() => false)) return true;
    return false;
  }

  /** Conversations listed in the platform's sidebar: the id, address and title as shown. */
  async discover(limit: number): Promise<{ externalId: string; url: string; title: string }[]> {
    await this.go(this.spec.base);
    await this.firstVisible(this.spec.composer, 15_000).catch(() => undefined);
    const spec = this.spec;
    const links = await this.tab.$$eval(spec.link, (nodes) => nodes.map((node) => ({ href: (node as HTMLAnchorElement).href, title: ((node as HTMLElement).innerText || '').trim().split('\n')[0] ?? '' })));
    const found = new Map<string, { externalId: string; url: string; title: string }>();
    for (const link of links) {
      const externalId = spec.idFromUrl(link.href);
      if (externalId && !found.has(externalId)) found.set(externalId, { externalId, url: spec.conversationUrl(externalId), title: link.title.slice(0, 200) });
      if (found.size >= limit) break;
    }
    return [...found.values()];
  }

  async messages(): Promise<ChatMessage[]> {
    const spec = this.spec;
    return this.tab.evaluate(({ user, assistant }) => {
      const out: { role: 'user' | 'assistant'; text: string }[] = [];
      for (const node of Array.from(document.querySelectorAll(`${user}, ${assistant}`))) {
        const el = node as HTMLElement;
        out.push({ role: el.matches(user) ? 'user' : 'assistant', text: (el.innerText || '').trim() });
      }
      return out;
    }, { user: spec.userMessage, assistant: spec.assistantMessage });
  }

  /** Opens one conversation and returns what is on screen. */
  async extract(externalId: string): Promise<ChatMessage[]> {
    await this.go(this.spec.conversationUrl(externalId));
    await this.tab.locator(`${this.spec.userMessage}, ${this.spec.assistantMessage}`).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    return this.messages();
  }

  /**
   * Sends one message and waits for the answer to finish: the stop control gone and the text unchanged for two checks.
   * `externalId` null starts a new conversation; the id the platform assigned is returned.
   */
  async send(externalId: string | null, text: string): Promise<{ externalId: string | null; url: string | null; response: string; complete: boolean; messages: ChatMessage[] }> {
    await this.go(externalId ? this.spec.conversationUrl(externalId) : this.spec.newChat);
    const baseline = (await this.messages()).filter((message) => message.role === 'assistant').length;
    const composer = await this.firstVisible(this.spec.composer, 15_000);
    await this.pause();
    await composer.click();
    await composer.fill(text);
    await this.pause();
    const sendButton = await this.firstVisible(this.spec.send, 8_000).catch(() => undefined);
    if (sendButton) await sendButton.click(); else await composer.press('Enter');
    const deadline = Date.now() + this.options.responseTimeoutMs;
    let last = ''; let stable = 0;
    let complete = false;
    while (Date.now() < deadline) {
      await sleep(1_000);
      await this.assertUsable();
      const all = await this.messages();
      const assistant = all.filter((message) => message.role === 'assistant');
      const streaming = await this.anyVisible(this.spec.stop);
      const current = assistant.length > baseline ? assistant[assistant.length - 1]!.text : '';
      if (current && !streaming) { stable = current === last ? stable + 1 : 0; if (stable >= 2) { complete = true; break; } } else stable = 0;
      last = current;
    }
    const messages = await this.messages();
    const answers = messages.filter((message) => message.role === 'assistant');
    const id = this.spec.idFromUrl(this.tab.url()) ?? externalId;
    return { externalId: id, url: id ? this.spec.conversationUrl(id) : null, response: answers.length > baseline ? answers[answers.length - 1]!.text : '', complete, messages };
  }
}

/**
 * Interactive sign-in by the owner: opens the platform in a visible browser with the dedicated profile and waits until
 * the owner closes it. Nothing is typed or read by this program; the owner signs in themselves.
 */
export async function bridgeLogin(config: Config, platform: Platform): Promise<void> {
  const spec = PLATFORMS[platform];
  const profile = profileDirFor(config.stateDir, platform);
  mkdirSync(profile, { recursive: true });
  const launch = config.browserExecutable ? { executablePath: config.browserExecutable } : { channel: 'msedge' as const };
  const context = await chromium.launchPersistentContext(profile, { ...launch, headless: false });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(spec.base).catch(() => undefined);
  console.error(`Sign in to ${platform} in the browser window that opened. Close the window when you are done.`);
  await new Promise<void>((done) => context.on('close', () => done()));
}
