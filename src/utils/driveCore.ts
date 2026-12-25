import type { EngineTelemetry, ProtectionProfile } from '../types';

export const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|apng|avif|heic|heif|jxl|bmp|tiff?|svg)$/i;

export class AntiRiskControlQueue {
  protected active = 0;
  private queue: Array<() => void> = [];
  private lastDispatchAt = 0;
  private backoffUntil: number | null = null;
  protected profile: ProtectionProfile = 'balanced';

  setProfile(profile: ProtectionProfile) {
    this.profile = profile;
  }

  getProfileParams() {
    switch (this.profile) {
      case 'safe':
        return { maxConcurrent: 1, minDelayMs: 260, jitterMs: 140 };
      case 'fast':
        return { maxConcurrent: 4, minDelayMs: 65, jitterMs: 45 };
      case 'balanced':
      default:
        return { maxConcurrent: 2, minDelayMs: 130, jitterMs: 80 };
    }
  }

  triggerBackoff(seconds = 6) {
    this.backoffUntil = Date.now() + seconds * 1000;
  }

  async schedule<T>(task: () => Promise<T>): Promise<T> {
    const { maxConcurrent, minDelayMs, jitterMs } = this.getProfileParams();

    if (this.active >= maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }

    this.active += 1;
    try {
      const now = Date.now();
      if (this.backoffUntil && now < this.backoffUntil) {
        await new Promise((r) => setTimeout(r, this.backoffUntil! - now));
      }

      const elapsed = Date.now() - this.lastDispatchAt;
      const desiredWait = minDelayMs + Math.floor(Math.random() * jitterMs);
      if (elapsed < desiredWait) {
        await new Promise((r) => setTimeout(r, desiredWait - elapsed));
      }
      this.lastDispatchAt = Date.now();

      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  protected buildTelemetry(
    cacheBytesUsed: number,
    cacheEntries: number,
    cacheMaxBytes: number
  ): EngineTelemetry {
    return {
      profile: this.profile,
      activeRequests: this.active,
      queuedRequests: this.queue.length,
      cacheBytesUsed,
      cacheEntries,
      cacheMaxBytes,
      backoffUntil: this.backoffUntil,
    };
  }
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function safeDecodeUriPath(rawPath: string): string {
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return rawPath;
  }
}

export function buildWebdavTargetUrl(baseUrl: string, targetPath: string): string {
  const parsedBase = new URL(baseUrl);
  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  const cleanTarget = (targetPath.startsWith('/') ? targetPath : `/${targetPath}`).replace(/\/+$/, '');
  let finalPath = cleanTarget || '/';
  if (basePath && basePath !== '/' && finalPath !== basePath && !finalPath.startsWith(`${basePath}/`)) {
    finalPath = `${basePath}${finalPath}`;
  }
  const encodedPath =
    finalPath
      .split('/')
      .map((seg) => (seg ? encodeURIComponent(seg) : ''))
      .join('/') || '/';
  return `${parsedBase.origin}${encodedPath}`;
}

export interface WebdavEntry {
  name: string;
  href: string;
  isDir: boolean;
  size: number;
}

export function parseWebdavXmlEntries(xml: string, propfindUrl: string): WebdavEntry[] {
  const entries: WebdavEntry[] = [];
  const responseBlocks = xml.match(/<(?:\w+:)?response\b[\s\S]*?<\/(?:\w+:)?response>/gi) ?? [];
  const baseClean = safeDecodeUriPath(new URL(propfindUrl).pathname).replace(/\/+$/, '');

  for (const block of responseBlocks) {
    const hrefMatch = block.match(/<(?:\w+:)?href>([\s\S]*?)<\/(?:\w+:)?href>/i);
    if (!hrefMatch) continue;
    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    const isDir = /<(?:\w+:)?collection\b/i.test(block) || rawHref.endsWith('/');
    const sizeMatch = block.match(/<(?:\w+:)?getcontentlength>(\d+)<\/(?:\w+:)?getcontentlength>/i);
    const decodedPath = safeDecodeUriPath(rawHref.replace(/^https?:\/\/[^/]+/, '')).replace(/\/+$/, '');
    if (decodedPath === baseClean) continue;
    const name = decodedPath.split('/').filter(Boolean).pop() ?? '';
    if (!name) continue;
    entries.push({
      name,
      href: decodedPath,
      isDir,
      size: sizeMatch ? Number(sizeMatch[1]) : 0,
    });
  }
  return entries;
}

export function encodeUtf8Base64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function encodeBasicAuthHeader(username?: string, password?: string): string | undefined {
  if (!username && !password) return undefined;
  const bytes = new TextEncoder().encode(`${username ?? ''}:${password ?? ''}`);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(bin)}`;
}
