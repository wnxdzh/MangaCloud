import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';
import QRCode from 'qrcode';
import type {
  AuthorFolder,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  MangaImageItem,
  ProtectionProfile,
  YearFolder,
} from '../src/types';
import { parseDatePrefix, sortMangaImages } from '../src/utils/dateSort';

const ALLOW_LAN_DRIVES = process.env.ALLOW_LAN_DRIVES === 'true';
const PERSIST_DRIVES = process.env.PERSIST_DRIVES === 'true';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));

// ---------------------------------------------------------------------------
// 1. Security: SSRF, LAN Guard & WebDAV/XML URL Helpers
// ---------------------------------------------------------------------------

const PROVIDER_HOST_ALLOWLIST: Record<string, RegExp[]> = {
  quark: [/(^|\.)quark\.cn$/i, /(^|\.)uc\.cn$/i, /(^|\.)ucweb\.com$/i],
  baidu: [/(^|\.)baidu\.com$/i, /(^|\.)baidupcs\.com$/i, /(^|\.)bdstatic\.com$/i],
  gdrive: [/(^|\.)googleapis\.com$/i, /(^|\.)googleusercontent\.com$/i, /(^|\.)google\.com$/i],
  aliyun: [/(^|\.)alipan\.com$/i, /(^|\.)aliyundrive\.com$/i, /(^|\.)aliyuncs\.com$/i],
  drive115: [/(^|\.)115\.com$/i, /(^|\.)115cdn\.net$/i],
};

function isForbiddenMetaOrLoopbackIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:')) return true;
    if (lower.startsWith('::ffff:')) {
      return isForbiddenMetaOrLoopbackIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

function isPrivateLanIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateLanIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  provider?: DriveProvider,
  options?: { allowLan?: boolean }
): Promise<URL> {
  const allowLan = Boolean(options?.allowLan);
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的服务器地址格式');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('仅允许使用 HTTP 或 HTTPS 协议');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('安全策略禁止访问本机或元数据地址');
  }
  if (hostname.endsWith('.local') && !allowLan) {
    throw new Error('安全策略禁止访问局域网 mDNS 地址（自建 Docker 可开启 ALLOW_LAN_DRIVES=true）');
  }

  if (provider && PROVIDER_HOST_ALLOWLIST[provider]) {
    const allowed = PROVIDER_HOST_ALLOWLIST[provider].some((re) => re.test(hostname));
    if (!allowed) {
      throw new Error(`域名不在 ${provider} 官方安全白名单内`);
    }
  }

  const checkIp = (ip: string, viaDns: boolean) => {
    if (isForbiddenMetaOrLoopbackIp(ip)) {
      throw new Error(viaDns ? '目标域名解析到了受保护的环回或元数据地址，已拦截' : '安全策略禁止访问环回或云元数据 IP');
    }
    if (!allowLan && isPrivateLanIp(ip)) {
      throw new Error(
        viaDns
          ? '目标域名解析到了内网地址，已拦截（自建 Docker 可开启 ALLOW_LAN_DRIVES=true）'
          : '安全策略禁止访问私有网段 IP（自建 NAS Docker 可开启 ALLOW_LAN_DRIVES=true）'
      );
    }
  };

  if (net.isIP(hostname)) {
    checkIp(hostname, false);
  } else {
    try {
      const lookup = await dns.lookup(hostname, { all: true });
      for (const record of lookup) {
        checkIp(record.address, true);
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes('安全策略') || err.message.includes('已拦截'))) {
        throw err;
      }
      throw new Error('无法解析目标服务器域名');
    }
  }

  return parsed;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function safeDecodeUriPath(rawPath: string): string {
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return rawPath;
  }
}

function buildWebdavTargetUrl(baseUrl: string, targetPath: string): string {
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

// ---------------------------------------------------------------------------
// 2. Anti-Risk-Control Adaptive Throttle Queue + Bounded LRU RAM Image Cache
// ---------------------------------------------------------------------------

interface CacheEntry {
  buffer: Buffer;
  contentType: string;
  lastUsed: number;
}

export class AntiRiskControlEngine {
  private cache = new Map<string, CacheEntry>();
  private cacheBytes = 0;
  private readonly maxCacheBytes = 64 * 1024 * 1024; // 64 MB RAM ceiling (zero phone storage)
  private readonly maxEntries = 120;

  private active = 0;
  private queue: Array<() => void> = [];
  private lastDispatchAt = 0;
  private backoffUntil: number | null = null;
  private profile: ProtectionProfile = 'balanced';

  setProfile(profile: ProtectionProfile) {
    this.profile = profile;
  }

  private getProfileParams() {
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

  getFromCache(key: string): CacheEntry | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    hit.lastUsed = Date.now();
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit;
  }

  putInCache(key: string, buffer: Buffer, contentType: string) {
    if (buffer.length > 12 * 1024 * 1024) return; // Skip abnormally huge single image
    const existing = this.cache.get(key);
    if (existing) {
      this.cacheBytes -= existing.buffer.length;
      this.cache.delete(key);
    }
    this.cache.set(key, { buffer, contentType, lastUsed: Date.now() });
    this.cacheBytes += buffer.length;

    while (this.cacheBytes > this.maxCacheBytes || this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      const old = this.cache.get(oldestKey);
      if (old) this.cacheBytes -= old.buffer.length;
      this.cache.delete(oldestKey);
    }
  }

  clearCache() {
    this.cache.clear();
    this.cacheBytes = 0;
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

  getTelemetry(): EngineTelemetry {
    return {
      cacheEntries: this.cache.size,
      cacheBytesUsed: this.cacheBytes,
      cacheMaxBytes: this.maxCacheBytes,
      activeRequests: this.active,
      queuedRequests: this.queue.length,
      backoffUntil: this.backoffUntil && this.backoffUntil > Date.now() ? this.backoffUntil : null,
      profile: this.profile,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Built-in Curated Demo Cloud Space (Author -> Year -> Date-Prefixed Pages)
// ---------------------------------------------------------------------------

const GENERATED_ASSETS = {
  tokyoRain: '/src/assets/images/manga_cover_tokyo_rain_1798082539609.jpg',
  rooftopDusk: '/src/assets/images/manga_page_rooftop_dusk_1798082518686.jpg',
  shrineSnow: '/src/assets/images/manga_page_shrine_snow_1798082519232.jpg',
  celestialAtelier: '/src/assets/images/manga_cover_celestial_atelier_1798082519737.jpg',
  trainWindow: '/src/assets/images/manga_page_train_window_1798082521540.jpg',
  kyotoTea: '/src/assets/images/manga_cover_kyoto_tea_1798082520202.jpg',
};

function parseFormatMeta(fileName: string): { format: string; isAnimated: boolean } {
  const m = fileName.match(/\.([a-z0-9]+)$/i);
  const ext = (m?.[1] ?? 'JPG').toUpperCase();
  const format = ext === 'JPEG' ? 'JPG' : ext === 'TIF' ? 'TIFF' : ext;
  return { format, isAnimated: format === 'GIF' || format === 'APNG' };
}

function makeDemoImage(
  driveId: string,
  authorId: string,
  authorName: string,
  year: string,
  fileName: string,
  imageUrl: string,
  sizeBytes: number
): MangaImageItem {
  const parsed = parseDatePrefix(fileName, year);
  const fmt = parseFormatMeta(fileName);
  return {
    id: `demo_${authorId}_${year}_${fileName}`,
    driveId,
    provider: 'demo',
    authorId,
    authorName,
    year,
    fileName,
    format: fmt.format,
    isAnimated: fmt.isAnimated,
    fullPath: `/漫画书库/${authorName}/${year}/${fileName}`,
    datePrefix: parsed.dateLabel,
    sortTimestamp: parsed.timestamp,
    sizeBytes,
    width: 1200,
    height: 1600,
    imageUrl,
    thumbUrl: imageUrl,
  };
}

export function createInitialDemoAuthors(driveId: string): AuthorFolder[] {
  const specs: Array<{
    id: string;
    name: string;
    cover: string;
    years: Array<{ year: string; files: Array<[string, string, number]> }>;
  }> = [
    {
      id: 'author_kurose',
      name: '黑濑雨生 · Kurose',
      cover: GENERATED_ASSETS.tokyoRain,
      years: [
        {
          year: '2026',
          files: [
            ['2026.12.24_深夜雨巷_01.webp', GENERATED_ASSETS.tokyoRain, 1_140_210],
            ['2026.12.24_深夜雨巷_02.webp', GENERATED_ASSETS.rooftopDusk, 1_020_440],
            ['2026.12.24_深夜雨巷_03.gif', GENERATED_ASSETS.kyotoTea, 2_715_900],
            ['2026.12.21_冬至雪社_01.avif', GENERATED_ASSETS.shrineSnow, 912_880],
            ['2026.12.21_冬至雪社_02.png', GENERATED_ASSETS.trainWindow, 1_834_200],
            ['2026.11.18_海港黄昏_01.jpg', GENERATED_ASSETS.rooftopDusk, 1_688_120],
            ['2026.11.18_海港黄昏_02.webp', GENERATED_ASSETS.tokyoRain, 1_295_300],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.12.30_除夕古道_01.jpg', GENERATED_ASSETS.shrineSnow, 1_945_000],
            ['2025.12.30_除夕古道_02.jpg', GENERATED_ASSETS.kyotoTea, 1_612_400],
            ['2025.08.14_夏末电车_01.jpg', GENERATED_ASSETS.trainWindow, 1_490_800],
            ['2025.08.14_夏末电车_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_580_920],
          ],
        },
      ],
    },
    {
      id: 'author_hoshino',
      name: '星野琉璃 · Hoshino',
      cover: GENERATED_ASSETS.celestialAtelier,
      years: [
        {
          year: '2026',
          files: [
            ['2026.12.23_云端星图室_01.jpg', GENERATED_ASSETS.celestialAtelier, 2_120_500],
            ['2026.12.23_云端星图室_02.jpg', GENERATED_ASSETS.trainWindow, 1_644_000],
            ['2026.12.19_临海列车_01.jpg', GENERATED_ASSETS.trainWindow, 1_590_200],
            ['2026.12.19_临海列车_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_720_300],
            ['2026.10.05_秋日玻璃坊_01.jpg', GENERATED_ASSETS.celestialAtelier, 2_045_100],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.11.09_初雪鸟居_01.jpg', GENERATED_ASSETS.shrineSnow, 1_880_000],
            ['2025.06.22_梅雨茶寮_01.jpg', GENERATED_ASSETS.kyotoTea, 1_540_600],
            ['2025.06.22_梅雨茶寮_02.jpg', GENERATED_ASSETS.celestialAtelier, 1_920_400],
          ],
        },
        {
          year: '2024',
          files: [
            ['2024.12.25_冬日手稿_01.jpg', GENERATED_ASSETS.shrineSnow, 1_760_200],
            ['2024.09.12_海风日记_01.jpg', GENERATED_ASSETS.rooftopDusk, 1_610_500],
          ],
        },
      ],
    },
    {
      id: 'author_shirakawa',
      name: '白川茶寮 · Shirakawa',
      cover: GENERATED_ASSETS.kyotoTea,
      years: [
        {
          year: '2026',
          files: [
            ['2026.12.24_京都雨窗_01.jpg', GENERATED_ASSETS.kyotoTea, 1_690_400],
            ['2026.12.24_京都雨窗_02.jpg', GENERATED_ASSETS.shrineSnow, 1_920_100],
            ['2026.12.15_旧街灯影_01.jpg', GENERATED_ASSETS.tokyoRain, 1_855_300],
            ['2026.12.15_旧街灯影_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_640_800],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.10.18_山涧石阶_01.jpg', GENERATED_ASSETS.shrineSnow, 1_810_200],
            ['2025.04.03_春潮电车_01.jpg', GENERATED_ASSETS.trainWindow, 1_520_900],
          ],
        },
      ],
    },
  ];

  return specs.map((spec) => {
    const years: YearFolder[] = spec.years
      .map((y) => {
        const rawImages = y.files.map(([name, url, size]) =>
          makeDemoImage(driveId, spec.id, spec.name, y.year, name, url, size)
        );
        const sorted = sortMangaImages(rawImages, 'date_desc');
        return {
          year: y.year,
          path: `/漫画书库/${spec.name}/${y.year}`,
          folderId: `${spec.id}_${y.year}`,
          imageCount: sorted.length,
          latestDate: sorted[0]?.datePrefix ?? null,
          coverUrl: sorted[0]?.imageUrl ?? spec.cover,
          images: sorted,
        };
      })
      .sort((a, b) => Number(b.year) - Number(a.year));

    const allImages = years.flatMap((y) => y.images);
    const newest = sortMangaImages(allImages, 'date_desc')[0];

    return {
      id: spec.id,
      driveId,
      provider: 'demo',
      name: spec.name,
      path: `/漫画书库/${spec.name}`,
      coverUrl: newest?.imageUrl ?? spec.cover,
      totalImages: allImages.length,
      latestDate: newest?.datePrefix ?? null,
      years,
    };
  });
}

// ---------------------------------------------------------------------------
// 4. Session & Connected Cloud Drive Store (In-Memory, Never Logged)
// ---------------------------------------------------------------------------

export interface StoredDriveCredentials {
  account: DriveAccount;
  /** Secret auth payload kept strictly server-side */
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
  /** Server-side map of itemId -> upstream low-bandwidth thumbnail URL (never exposed raw to client) */
  thumbUrlMap?: Map<string, string>;
  demoAuthors?: AuthorFolder[];
  demoTrash?: MangaImageItem[];
}

export interface PendingQrSession {
  qrId: string;
  provider: DriveProvider;
  createdAt: number;
  expiresAt: number;
  upstreamToken?: string;
  upstreamSign?: string;
  rootPath: string;
  status: 'pending' | 'scanned' | 'confirmed' | 'expired' | 'fallback_needed';
}

export interface UserSession {
  token: string;
  createdAt: number;
  drives: Map<string, StoredDriveCredentials>;
  qrSessions: Map<string, PendingQrSession>;
  engine: AntiRiskControlEngine;
}

// Supports all major static, animated, next-gen, and Apple native image formats
const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|apng|avif|heic|heif|jxl|bmp|tiff?|svg)$/i;

interface PersistedDriveRecord {
  account: DriveAccount;
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
}

export class CloudDriveHub {
  private sessions = new Map<string, UserSession>();
  private persistedDrives = new Map<string, PersistedDriveRecord>();
  private persistFilePath = path.join(DATA_DIR, 'drives.json');

  constructor() {
    if (PERSIST_DRIVES) {
      this.loadPersistedDrives();
    }
  }

  private loadPersistedDrives() {
    try {
      if (!fs.existsSync(this.persistFilePath)) return;
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const items = JSON.parse(raw) as PersistedDriveRecord[];
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item?.account?.id) {
            this.persistedDrives.set(item.account.id, item);
          }
        }
      }
    } catch (err) {
      console.warn('Warning: failed to read persisted drives:', err instanceof Error ? err.message : err);
    }
  }

  private savePersistedDrives() {
    if (!PERSIST_DRIVES) return;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload = JSON.stringify(Array.from(this.persistedDrives.values()), null, 2);
      fs.writeFileSync(this.persistFilePath, payload, { encoding: 'utf-8', mode: 0o600 });
    } catch (err) {
      console.warn('Warning: failed to write persisted drives:', err instanceof Error ? err.message : err);
    }
  }

  createSession(): { token: string; drives: DriveAccount[] } {
    const token = crypto.randomBytes(24).toString('hex');
    const demoId = 'drive_demo_cloud';
    const demoAccount: DriveAccount = {
      id: demoId,
      provider: 'demo',
      name: '漫境示例云库',
      accountLabel: '内置演示 · 作者/年份结构',
      rootPath: '/漫画书库',
      connectedAt: new Date().toISOString(),
      isDemo: true,
      quotaUsedLabel: '零手机占用 · 即刻体验',
    };

    const drives = new Map<string, StoredDriveCredentials>();
    const initialAccounts: DriveAccount[] = [];

    if (PERSIST_DRIVES) {
      for (const rec of this.persistedDrives.values()) {
        drives.set(rec.account.id, {
          account: rec.account,
          cookie: rec.cookie,
          accessToken: rec.accessToken,
          baseUrl: rec.baseUrl,
          username: rec.username,
          password: rec.password,
          rootFolderId: rec.rootFolderId,
          thumbUrlMap: new Map(),
        });
        initialAccounts.push(rec.account);
      }
    }

    drives.set(demoId, {
      account: demoAccount,
      demoAuthors: createInitialDemoAuthors(demoId),
      demoTrash: [],
    });
    initialAccounts.push(demoAccount);

    const session: UserSession = {
      token,
      createdAt: Date.now(),
      drives,
      qrSessions: new Map(),
      engine: new AntiRiskControlEngine(),
    };
    this.sessions.set(token, session);

    // Prune stale sessions (> 12h) to bound memory
    const cutoff = Date.now() - 12 * 60 * 60 * 1000;
    for (const [k, s] of this.sessions.entries()) {
      if (s.createdAt < cutoff) this.sessions.delete(k);
    }

    return { token, drives: initialAccounts };
  }

  getSession(token: string | undefined): UserSession | null {
    if (!token) return null;
    return this.sessions.get(token) ?? null;
  }

  // -------------------------------------------------------------------------
  // QR Login Initiation (Quark / Baidu) with Graceful Fallback
  // -------------------------------------------------------------------------
  async initQrLogin(session: UserSession, provider: DriveProvider, rootPath: string) {
    const qrId = crypto.randomBytes(12).toString('hex');
    const expiresInSec = 180;

    if (provider === 'quark') {
      try {
        const initUrl = `https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=${crypto.randomUUID()}`;
        await assertSafeOutboundUrl(initUrl, 'quark');
        const resp = await fetch(initUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: 'https://pan.quark.cn/',
          },
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          const json = (await resp.json()) as {
            status?: number;
            data?: { members?: { token?: string } };
          };
          const qToken = json?.data?.members?.token;
          if (qToken) {
            const scanUrl = `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(qToken)}&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`;
            const qrDataUrl = await QRCode.toDataURL(scanUrl, {
              width: 280,
              margin: 2,
              color: { dark: '#111111', light: '#FFFFFF' },
            });
            session.qrSessions.set(qrId, {
              qrId,
              provider,
              createdAt: Date.now(),
              expiresAt: Date.now() + expiresInSec * 1000,
              upstreamToken: qToken,
              rootPath: rootPath || '/漫画',
              status: 'pending',
            });
            return {
              qrId,
              provider,
              qrDataUrl,
              status: 'pending' as const,
              expiresInSec,
              message: '请打开手机「夸克 App」扫描二维码确认登录',
            };
          }
        }
      } catch {
        // Fall through to graceful fallback QR + guidance
      }
    }

    if (provider === 'baidu') {
      try {
        const initUrl = `https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=${crypto.randomUUID()}&apiver=v3&tt=${Date.now()}`;
        await assertSafeOutboundUrl(initUrl, 'baidu');
        const resp = await fetch(initUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: 'https://pan.baidu.com/',
          },
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          const json = (await resp.json()) as { imgurl?: string; sign?: string };
          if (json?.sign) {
            const scanUrl = `https://passport.baidu.com/v3/login/api/auth/?tpl=netdisk&sign=${encodeURIComponent(json.sign)}`;
            const qrDataUrl = await QRCode.toDataURL(scanUrl, {
              width: 280,
              margin: 2,
              color: { dark: '#111111', light: '#FFFFFF' },
            });
            session.qrSessions.set(qrId, {
              qrId,
              provider,
              createdAt: Date.now(),
              expiresAt: Date.now() + expiresInSec * 1000,
              upstreamSign: json.sign,
              rootPath: rootPath || '/漫画',
              status: 'pending',
            });
            return {
              qrId,
              provider,
              qrDataUrl,
              status: 'pending' as const,
              expiresInSec,
              message: '请打开手机「百度网盘 App」扫描二维码确认登录',
            };
          }
        }
      } catch {
        // Fall through to graceful fallback guidance
      }
    }

    // Graceful fallback when cloud container egress cannot reach mainland QR auth gateway
    const fallbackUrl =
      provider === 'quark'
        ? 'https://pan.quark.cn/'
        : provider === 'baidu'
          ? 'https://pan.baidu.com/'
          : 'https://alist.nn.ci/';
    const qrDataUrl = await QRCode.toDataURL(fallbackUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#111111', light: '#FFFFFF' },
    });

    session.qrSessions.set(qrId, {
      qrId,
      provider,
      createdAt: Date.now(),
      expiresAt: Date.now() + expiresInSec * 1000,
      rootPath: rootPath || '/漫画',
      status: 'fallback_needed',
    });

    return {
      qrId,
      provider,
      qrDataUrl,
      status: 'fallback_needed' as const,
      expiresInSec,
      message:
        '当前云端服务器节点无法直连扫码接口，推荐切换到「Cookie / Token 直连」或通过「AList / WebDAV」挂载（最稳且不易触发网盘风控）。',
    };
  }

  async pollQrLogin(session: UserSession, qrId: string) {
    const qr = session.qrSessions.get(qrId);
    if (!qr) {
      return { status: 'expired' as const, message: '二维码会话不存在或已过期，请刷新重试' };
    }
    if (Date.now() > qr.expiresAt) {
      session.qrSessions.delete(qrId);
      return { status: 'expired' as const, message: '二维码已过期，请点击刷新' };
    }
    if (qr.status === 'fallback_needed') {
      return {
        status: 'fallback_needed' as const,
        message: '建议使用 Cookie / Token 或 AList / WebDAV 完成授权连接',
      };
    }

    if (qr.provider === 'quark' && qr.upstreamToken) {
      try {
        const pollUrl = `https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=532&v=1.2&token=${encodeURIComponent(qr.upstreamToken)}&request_id=${crypto.randomUUID()}`;
        await assertSafeOutboundUrl(pollUrl, 'quark');
        const resp = await fetch(pollUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: 'https://pan.quark.cn/',
          },
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          const json = (await resp.json()) as {
            status?: number;
            data?: { members?: { service_ticket?: string } };
          };
          const ticket = json?.data?.members?.service_ticket;
          if (json?.status === 2000000 && ticket) {
            // Exchange service ticket for pan.quark.cn session cookies
            const exchangeUrl = `https://pan.quark.cn/account/info?st=${encodeURIComponent(ticket)}&lw=scan`;
            await assertSafeOutboundUrl(exchangeUrl, 'quark');
            const exResp = await fetch(exchangeUrl, {
              headers: { Referer: 'https://pan.quark.cn/' },
              signal: AbortSignal.timeout(5000),
            });
            const setCookies = exResp.headers.getSetCookie?.() ?? [];
            const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
            if (cookieHeader) {
              const drive = this.attachDrive(session, {
                provider: 'quark',
                name: '夸克网盘（扫码）',
                accountLabel: '扫码授权已连接',
                rootPath: qr.rootPath,
                cookie: cookieHeader,
              });
              session.qrSessions.delete(qrId);
              return { status: 'confirmed' as const, message: '夸克网盘扫码登录成功', drive };
            }
          }
          if (json?.status === 50004002) {
            return { status: 'expired' as const, message: '二维码已过期，请刷新' };
          }
          return { status: 'pending' as const, message: '等待手机夸克 App 扫描确认…' };
        }
      } catch {
        return {
          status: 'fallback_needed' as const,
          message: '扫码状态轮询受限，建议改用 Cookie 或 AList / WebDAV 连接',
        };
      }
    }

    return { status: 'pending' as const, message: '等待手机扫描确认…' };
  }

  // -------------------------------------------------------------------------
  // Attach Manual / Cookie / Token / WebDAV / AList Drive
  // -------------------------------------------------------------------------
  attachDrive(
    session: UserSession,
    opts: {
      provider: DriveProvider;
      name: string;
      accountLabel: string;
      rootPath: string;
      cookie?: string;
      accessToken?: string;
      baseUrl?: string;
      username?: string;
      password?: string;
      rootFolderId?: string;
    }
  ): DriveAccount {
    const id = `drive_${opts.provider}_${crypto.randomBytes(5).toString('hex')}`;
    const account: DriveAccount = {
      id,
      provider: opts.provider,
      name: opts.name.trim() || this.defaultProviderTitle(opts.provider),
      accountLabel: opts.accountLabel.trim() || '云端已连接',
      rootPath: opts.rootPath.trim() || '/',
      connectedAt: new Date().toISOString(),
    };

    const record: StoredDriveCredentials = {
      account,
      cookie: opts.cookie?.trim(),
      accessToken: opts.accessToken?.trim(),
      baseUrl: opts.baseUrl?.trim().replace(/\/+$/, ''),
      username: opts.username?.trim(),
      password: opts.password,
      rootFolderId: opts.rootFolderId?.trim() || '0',
      thumbUrlMap: new Map(),
    };
    session.drives.set(id, record);

    if (PERSIST_DRIVES) {
      this.persistedDrives.set(id, {
        account,
        cookie: record.cookie,
        accessToken: record.accessToken,
        baseUrl: record.baseUrl,
        username: record.username,
        password: record.password,
        rootFolderId: record.rootFolderId,
      });
      this.savePersistedDrives();
      for (const s of this.sessions.values()) {
        if (s !== session) {
          s.drives.set(id, { ...record, thumbUrlMap: new Map() });
        }
      }
    }

    return account;
  }

  removeDrive(session: UserSession, driveId: string): boolean {
    const entry = session.drives.get(driveId);
    if (!entry || entry.account.isDemo) return false;
    const deleted = session.drives.delete(driveId);
    if (PERSIST_DRIVES && this.persistedDrives.has(driveId)) {
      this.persistedDrives.delete(driveId);
      this.savePersistedDrives();
      for (const s of this.sessions.values()) {
        s.drives.delete(driveId);
      }
    }
    return deleted;
  }

  private defaultProviderTitle(provider: DriveProvider): string {
    const map: Record<DriveProvider, string> = {
      demo: '漫境示例云库',
      quark: '夸克网盘',
      baidu: '百度网盘',
      gdrive: 'Google Drive 谷歌网盘',
      alist: 'AList / OpenList',
      webdav: 'WebDAV 云盘',
      aliyun: '阿里云盘',
      drive115: '115 网盘',
    };
    return map[provider];
  }

  // -------------------------------------------------------------------------
  // Fetch Author -> Year -> Image Tree for Any Connected Drive
  // -------------------------------------------------------------------------
  async listLibrary(session: UserSession, driveId: string): Promise<AuthorFolder[]> {
    const stored = session.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');

    if (stored.account.provider === 'demo') {
      return stored.demoAuthors ?? [];
    }

    if (stored.account.provider === 'quark') {
      return this.listQuarkLibrary(session, stored);
    }

    if (stored.account.provider === 'baidu') {
      return this.listBaiduLibrary(session, stored);
    }

    if (stored.account.provider === 'gdrive') {
      return this.listGoogleDriveLibrary(session, stored);
    }

    if (stored.account.provider === 'alist') {
      return this.listAlistLibrary(session, stored);
    }

    if (stored.account.provider === 'webdav') {
      return this.listWebdavLibrary(session, stored);
    }

    throw new Error('该网盘请优先通过 AList / WebDAV 协议挂载以获得最佳速度与防风控体验');
  }

  // --- Quark Drive Real Connector ---
  private async quarkFetchJson<T>(session: UserSession, stored: StoredDriveCredentials, url: string, init?: RequestInit): Promise<T> {
    await assertSafeOutboundUrl(url, 'quark');
    return session.engine.schedule(async () => {
      const resp = await fetch(url, {
        ...init,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://pan.quark.cn/',
          Cookie: stored.cookie ?? '',
          ...(init?.headers ?? {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      if (resp.status === 429 || resp.status === 403) {
        session.engine.triggerBackoff(10);
        throw new Error('夸克网盘触发限流保护，已自动进入冷却退避');
      }
      if (!resp.ok) {
        throw new Error(`夸克网盘请求失败 (HTTP ${resp.status})`);
      }
      return (await resp.json()) as T;
    });
  }

  private async listQuarkDir(session: UserSession, stored: StoredDriveCredentials, pdirFid: string) {
    const url = `https://drive-pc.quark.cn/1/clouddrive/file/sort?pr=ucpro&fr=pc&pdir_fid=${encodeURIComponent(pdirFid)}&_page=1&_size=200&_fetch_total=1&_sort=file_type:asc,updated_at:desc`;
    const data = await this.quarkFetchJson<{
      code?: number;
      message?: string;
      data?: {
        list?: Array<{
          fid: string;
          file_name: string;
          dir: boolean;
          size?: number;
          preview_url?: string;
          big_thumbnail?: string;
        }>;
      };
    }>(session, stored, url);
    if (data.code && data.code !== 0) {
      throw new Error(data.message || '夸克 Cookie 可能已失效，请重新登录');
    }
    return data.data?.list ?? [];
  }

  private async listQuarkLibrary(session: UserSession, stored: StoredDriveCredentials): Promise<AuthorFolder[]> {
    const rootFid = stored.rootFolderId || '0';
    const rootItems = await this.listQuarkDir(session, stored, rootFid);
    const authorDirs = rootItems.filter((item) => item.dir);

    const authors: AuthorFolder[] = [];
    for (const authorDir of authorDirs.slice(0, 30)) {
      const subItems = await this.listQuarkDir(session, stored, authorDir.fid);
      const yearDirs = subItems.filter((i) => i.dir);
      const directImages = subItems.filter((i) => !i.dir && IMAGE_EXT_REGEX.test(i.file_name));

      const years: YearFolder[] = [];
      for (const yDir of yearDirs) {
        const files = await this.listQuarkDir(session, stored, yDir.fid);
        const images = sortMangaImages(
          files
            .filter((f) => !f.dir && IMAGE_EXT_REGEX.test(f.file_name))
            .map((f) => {
              const parsed = parseDatePrefix(f.file_name, yDir.file_name);
              const itemId = `${stored.account.id}_${f.fid}`;
              const upstreamThumb = f.big_thumbnail || f.preview_url;
              if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
                stored.thumbUrlMap.set(itemId, upstreamThumb);
              }
              const origUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.fid)}&variant=original`;
              const thumbUrl = upstreamThumb
                ? `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.fid)}&id=${encodeURIComponent(itemId)}&variant=thumb`
                : origUrl;
              return {
                id: itemId,
                driveId: stored.account.id,
                provider: 'quark' as const,
                authorId: authorDir.fid,
                authorName: authorDir.file_name,
                year: yDir.file_name,
                fileName: f.file_name,
                fullPath: `${stored.account.rootPath}/${authorDir.file_name}/${yDir.file_name}/${f.file_name}`,
                datePrefix: parsed.dateLabel,
                sortTimestamp: parsed.timestamp,
                sizeBytes: f.size ?? 0,
                width: 1200,
                height: 1600,
                imageUrl: origUrl,
                thumbUrl,
                remoteFid: f.fid,
              };
            }),
          'date_desc'
        );
        if (images.length > 0) {
          years.push({
            year: yDir.file_name,
            path: `${stored.account.rootPath}/${authorDir.file_name}/${yDir.file_name}`,
            folderId: yDir.fid,
            imageCount: images.length,
            latestDate: images[0]?.datePrefix ?? null,
            coverUrl: images[0]?.thumbUrl ?? '',
            images,
          });
        }
      }

      if (directImages.length > 0) {
        const images = sortMangaImages(
          directImages.map((f) => {
            const parsed = parseDatePrefix(f.file_name);
            const itemId = `${stored.account.id}_${f.fid}`;
            const upstreamThumb = f.big_thumbnail || f.preview_url;
            if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, upstreamThumb);
            }
            const origUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.fid)}&variant=original`;
            const thumbUrl = upstreamThumb
              ? `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.fid)}&id=${encodeURIComponent(itemId)}&variant=thumb`
              : origUrl;
            return {
              id: itemId,
              driveId: stored.account.id,
              provider: 'quark' as const,
              authorId: authorDir.fid,
              authorName: authorDir.file_name,
              year: '未分类年份',
              fileName: f.file_name,
              fullPath: `${stored.account.rootPath}/${authorDir.file_name}/${f.file_name}`,
              datePrefix: parsed.dateLabel,
              sortTimestamp: parsed.timestamp,
              sizeBytes: f.size ?? 0,
              width: 1200,
              height: 1600,
              imageUrl: origUrl,
              thumbUrl,
              remoteFid: f.fid,
            };
          }),
          'date_desc'
        );
        years.push({
          year: '未分类年份',
          path: `${stored.account.rootPath}/${authorDir.file_name}`,
          folderId: authorDir.fid,
          imageCount: images.length,
          latestDate: images[0]?.datePrefix ?? null,
          coverUrl: images[0]?.thumbUrl ?? '',
          images,
        });
      }

      years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
      const allImgs = years.flatMap((y) => y.images);
      const newest = sortMangaImages(allImgs, 'date_desc')[0];
      if (allImgs.length > 0) {
        authors.push({
          id: authorDir.fid,
          driveId: stored.account.id,
          provider: 'quark',
          name: authorDir.file_name,
          path: `${stored.account.rootPath}/${authorDir.file_name}`,
          coverUrl: newest?.thumbUrl ?? '',
          totalImages: allImgs.length,
          latestDate: newest?.datePrefix ?? null,
          years,
        });
      }
    }
    return authors;
  }

  // --- Baidu Netdisk Real Connector ---
  private async listBaiduDir(session: UserSession, stored: StoredDriveCredentials, dirPath: string) {
    const encodedDir = encodeURIComponent(dirPath);
    const url = stored.accessToken
      ? `https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=${encodedDir}&order=name&limit=500&access_token=${encodeURIComponent(stored.accessToken)}`
      : `https://pan.baidu.com/api/list?dir=${encodedDir}&order=name&num=500&web=1`;
    await assertSafeOutboundUrl(url, 'baidu');

    return session.engine.schedule(async () => {
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'pan.baidu.com',
          Referer: 'https://pan.baidu.com/disk/main',
          ...(stored.cookie ? { Cookie: stored.cookie } : {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      if (resp.status === 429 || resp.status === 403) {
        session.engine.triggerBackoff(12);
        throw new Error('百度网盘触发频率限制，已自动启用退避冷却');
      }
      const data = (await resp.json()) as {
        errno?: number;
        list?: Array<{
          fs_id: number;
          path: string;
          server_filename: string;
          isdir: number;
          size?: number;
          thumbs?: { url3?: string; url2?: string };
        }>;
      };
      if (data.errno && data.errno !== 0) {
        throw new Error(`百度网盘返回错误码 ${data.errno}，请检查 Token/Cookie 或根目录路径`);
      }
      return data.list ?? [];
    });
  }

  private async listBaiduLibrary(session: UserSession, stored: StoredDriveCredentials): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/漫画';
    const rootItems = await this.listBaiduDir(session, stored, rootPath);
    const authorDirs = rootItems.filter((i) => i.isdir === 1);

    const authors: AuthorFolder[] = [];
    for (const authorDir of authorDirs.slice(0, 30)) {
      const subItems = await this.listBaiduDir(session, stored, authorDir.path);
      const yearDirs = subItems.filter((i) => i.isdir === 1);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.listBaiduDir(session, stored, yDir.path);
        const images = sortMangaImages(
          files
            .filter((f) => f.isdir === 0 && IMAGE_EXT_REGEX.test(f.server_filename))
            .map((f) => {
              const parsed = parseDatePrefix(f.server_filename, yDir.server_filename);
              const itemId = `${stored.account.id}_${f.fs_id}`;
              const upstreamThumb = f.thumbs?.url3 || f.thumbs?.url2;
              if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
                stored.thumbUrlMap.set(itemId, upstreamThumb);
              }
              const origUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&path=${encodeURIComponent(f.path)}&fid=${encodeURIComponent(String(f.fs_id))}&variant=original`;
              const thumbUrl = upstreamThumb
                ? `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&path=${encodeURIComponent(f.path)}&fid=${encodeURIComponent(String(f.fs_id))}&id=${encodeURIComponent(itemId)}&variant=thumb`
                : origUrl;
              return {
                id: itemId,
                driveId: stored.account.id,
                provider: 'baidu' as const,
                authorId: String(authorDir.fs_id),
                authorName: authorDir.server_filename,
                year: yDir.server_filename,
                fileName: f.server_filename,
                fullPath: f.path,
                datePrefix: parsed.dateLabel,
                sortTimestamp: parsed.timestamp,
                sizeBytes: f.size ?? 0,
                width: 1200,
                height: 1600,
                imageUrl: origUrl,
                thumbUrl,
                remoteFid: String(f.fs_id),
              };
            }),
          'date_desc'
        );
        if (images.length > 0) {
          years.push({
            year: yDir.server_filename,
            path: yDir.path,
            folderId: String(yDir.fs_id),
            imageCount: images.length,
            latestDate: images[0]?.datePrefix ?? null,
            coverUrl: images[0]?.thumbUrl ?? '',
            images,
          });
        }
      }

      years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
      const allImgs = years.flatMap((y) => y.images);
      const newest = sortMangaImages(allImgs, 'date_desc')[0];
      if (allImgs.length > 0) {
        authors.push({
          id: String(authorDir.fs_id),
          driveId: stored.account.id,
          provider: 'baidu',
          name: authorDir.server_filename,
          path: authorDir.path,
          coverUrl: newest?.thumbUrl ?? '',
          totalImages: allImgs.length,
          latestDate: newest?.datePrefix ?? null,
          years,
        });
      }
    }
    return authors;
  }

  // --- Google Drive v3 Real Connector (Standalone Token Mode) ---
  private async listGoogleDriveDir(
    session: UserSession,
    stored: StoredDriveCredentials,
    folderId: string
  ) {
    if (!stored.accessToken) {
      throw new Error('缺少 Google Drive Access Token');
    }
    const cleanId = folderId.trim() || 'root';
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      throw new Error('无效的 Google Drive 文件夹 ID 格式');
    }
    const q = `'${cleanId}' in parents and trashed = false`;
    const params = new URLSearchParams({
      q,
      pageSize: '500',
      orderBy: 'folder,name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: 'files(id,name,mimeType,size,thumbnailLink,imageMediaMetadata(width,height))',
    });
    const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
    await assertSafeOutboundUrl(url, 'gdrive');

    return session.engine.schedule(async () => {
      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${stored.accessToken}`,
        },
        signal: AbortSignal.timeout(12000),
      });
      if (resp.status === 401) {
        throw new Error('Google Drive Access Token 已过期或无效，请更新 Token 或通过 AList 长期挂载');
      }
      if (resp.status === 429 || resp.status === 403) {
        session.engine.triggerBackoff(8);
        throw new Error('Google Drive 触发频率限制，已自动进入冷却退避');
      }
      if (!resp.ok) {
        throw new Error(`Google Drive 目录读取失败 (HTTP ${resp.status})`);
      }
      const json = (await resp.json()) as {
        files?: Array<{
          id: string;
          name: string;
          mimeType: string;
          size?: string;
          thumbnailLink?: string;
          imageMediaMetadata?: { width?: number; height?: number };
        }>;
      };
      return json.files ?? [];
    });
  }

  private async listGoogleDriveLibrary(
    session: UserSession,
    stored: StoredDriveCredentials
  ): Promise<AuthorFolder[]> {
    const FOLDER_MIME = 'application/vnd.google-apps.folder';
    const rootId =
      stored.rootFolderId && stored.rootFolderId !== '0' ? stored.rootFolderId : 'root';
    const rootItems = await this.listGoogleDriveDir(session, stored, rootId);
    const authorDirs = rootItems.filter((i) => i.mimeType === FOLDER_MIME);

    const buildItem = (
      f: {
        id: string;
        name: string;
        size?: string;
        thumbnailLink?: string;
        imageMediaMetadata?: { width?: number; height?: number };
      },
      authorId: string,
      authorName: string,
      yearLabel: string,
      fullPath: string
    ): MangaImageItem => {
      const parsed = parseDatePrefix(f.name, yearLabel === '未分类年份' ? undefined : yearLabel);
      const itemId = `${stored.account.id}_${f.id}`;
      const upstreamThumb = f.thumbnailLink
        ? f.thumbnailLink.replace(/=s\d+$/, '=s480')
        : undefined;
      if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
        stored.thumbUrlMap.set(itemId, upstreamThumb);
      }
      const origUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.id)}&variant=original`;
      const thumbUrl = upstreamThumb
        ? `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&fid=${encodeURIComponent(f.id)}&id=${encodeURIComponent(itemId)}&variant=thumb`
        : origUrl;
      return {
        id: itemId,
        driveId: stored.account.id,
        provider: 'gdrive',
        authorId,
        authorName,
        year: yearLabel,
        fileName: f.name,
        fullPath,
        datePrefix: parsed.dateLabel,
        sortTimestamp: parsed.timestamp,
        sizeBytes: Number(f.size ?? 0),
        width: f.imageMediaMetadata?.width ?? 1200,
        height: f.imageMediaMetadata?.height ?? 1600,
        imageUrl: origUrl,
        thumbUrl,
        remoteFid: f.id,
      };
    };

    const authors: AuthorFolder[] = [];
    for (const authorDir of authorDirs.slice(0, 35)) {
      const subItems = await this.listGoogleDriveDir(session, stored, authorDir.id);
      const yearDirs = subItems.filter((i) => i.mimeType === FOLDER_MIME);
      const directImgs = subItems.filter(
        (i) => i.mimeType !== FOLDER_MIME && IMAGE_EXT_REGEX.test(i.name)
      );

      const years: YearFolder[] = [];
      for (const yDir of yearDirs) {
        const files = await this.listGoogleDriveDir(session, stored, yDir.id);
        const images = sortMangaImages(
          files
            .filter((f) => f.mimeType !== FOLDER_MIME && IMAGE_EXT_REGEX.test(f.name))
            .map((f) =>
              buildItem(
                f,
                authorDir.id,
                authorDir.name,
                yDir.name,
                `${stored.account.rootPath}/${authorDir.name}/${yDir.name}/${f.name}`
              )
            ),
          'date_desc'
        );
        if (images.length > 0) {
          years.push({
            year: yDir.name,
            path: `${stored.account.rootPath}/${authorDir.name}/${yDir.name}`,
            folderId: yDir.id,
            imageCount: images.length,
            latestDate: images[0]?.datePrefix ?? null,
            coverUrl: images[0]?.thumbUrl ?? '',
            images,
          });
        }
      }

      if (directImgs.length > 0) {
        const images = sortMangaImages(
          directImgs.map((f) =>
            buildItem(
              f,
              authorDir.id,
              authorDir.name,
              '未分类年份',
              `${stored.account.rootPath}/${authorDir.name}/${f.name}`
            )
          ),
          'date_desc'
        );
        years.push({
          year: '未分类年份',
          path: `${stored.account.rootPath}/${authorDir.name}`,
          folderId: authorDir.id,
          imageCount: images.length,
          latestDate: images[0]?.datePrefix ?? null,
          coverUrl: images[0]?.thumbUrl ?? '',
          images,
        });
      }

      years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
      const allImgs = years.flatMap((y) => y.images);
      const newest = sortMangaImages(allImgs, 'date_desc')[0];
      if (allImgs.length > 0) {
        authors.push({
          id: authorDir.id,
          driveId: stored.account.id,
          provider: 'gdrive',
          name: authorDir.name,
          path: `${stored.account.rootPath}/${authorDir.name}`,
          coverUrl: newest?.thumbUrl ?? '',
          totalImages: allImgs.length,
          latestDate: newest?.datePrefix ?? null,
          years,
        });
      }
    }

    return authors;
  }

  // --- AList / OpenList Real Connector (Supports Quark, Baidu, Google Drive, Aliyun, 115) ---
  private async alistListDir(session: UserSession, stored: StoredDriveCredentials, targetPath: string) {
    if (!stored.baseUrl) throw new Error('缺少 AList 服务器地址');
    const url = `${stored.baseUrl}/api/fs/list`;
    await assertSafeOutboundUrl(url, 'alist', { allowLan: ALLOW_LAN_DRIVES });

    return session.engine.schedule(async () => {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
        },
        body: JSON.stringify({ path: targetPath, page: 1, per_page: 500, refresh: false }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) throw new Error(`AList 接口返回 HTTP ${resp.status}`);
      const json = (await resp.json()) as {
        code: number;
        message: string;
        data?: { content?: Array<{ name: string; size: number; is_dir: boolean; sign?: string; thumb?: string }> };
      };
      if (json.code !== 200) throw new Error(json.message || 'AList 列表读取失败');
      return json.data?.content ?? [];
    });
  }

  private async listAlistLibrary(session: UserSession, stored: StoredDriveCredentials): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/';
    const rootItems = await this.alistListDir(session, stored, rootPath);
    const authorDirs = rootItems.filter((i) => i.is_dir);
    const authors: AuthorFolder[] = [];

    const mapAlistImages = (
      dirPath: string,
      authorId: string,
      authorName: string,
      yearLabel: string,
      entries: Array<{ name: string; size: number; is_dir: boolean; thumb?: string }>
    ) =>
      sortMangaImages(
        entries
          .filter((f) => !f.is_dir && IMAGE_EXT_REGEX.test(f.name))
          .map((f) => {
            const fullPath = `${dirPath.replace(/\/$/, '')}/${f.name}`;
            const parsed = parseDatePrefix(f.name, yearLabel);
            const itemId = `${stored.account.id}_${Buffer.from(fullPath).toString('base64url')}`;
            if (f.thumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, f.thumb);
            }
            const origUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&path=${encodeURIComponent(fullPath)}&variant=original`;
            const thumbUrl = f.thumb
              ? `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&path=${encodeURIComponent(fullPath)}&id=${encodeURIComponent(itemId)}&variant=thumb`
              : origUrl;
            return {
              id: itemId,
              driveId: stored.account.id,
              provider: 'alist' as const,
              authorId,
              authorName,
              year: yearLabel,
              fileName: f.name,
              fullPath,
              datePrefix: parsed.dateLabel,
              sortTimestamp: parsed.timestamp,
              sizeBytes: f.size ?? 0,
              width: 1200,
              height: 1600,
              imageUrl: origUrl,
              thumbUrl,
            };
          }),
        'date_desc'
      );

    for (const authorDir of authorDirs.slice(0, 40)) {
      const authorPath = `${rootPath.replace(/\/$/, '')}/${authorDir.name}`;
      const subItems = await this.alistListDir(session, stored, authorPath);
      const yearDirs = subItems.filter((i) => i.is_dir);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const yearPath = `${authorPath}/${yDir.name}`;
        const files = await this.alistListDir(session, stored, yearPath);
        const images = mapAlistImages(yearPath, authorPath, authorDir.name, yDir.name, files);
        if (images.length > 0) {
          years.push({
            year: yDir.name,
            path: yearPath,
            folderId: yearPath,
            imageCount: images.length,
            latestDate: images[0]?.datePrefix ?? null,
            coverUrl: images[0]?.thumbUrl ?? '',
            images,
          });
        }
      }

      // Support 2-level folder layout (Author / images) alongside 3-level (Author / Year / images)
      const looseImages = mapAlistImages(authorPath, authorPath, authorDir.name, '精选合集', subItems);
      if (looseImages.length > 0) {
        years.push({
          year: '精选合集',
          path: authorPath,
          folderId: `${authorPath}::__loose__`,
          imageCount: looseImages.length,
          latestDate: looseImages[0]?.datePrefix ?? null,
          coverUrl: looseImages[0]?.thumbUrl ?? '',
          images: looseImages,
        });
      }

      years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
      const allImgs = years.flatMap((y) => y.images);
      const newest = sortMangaImages(allImgs, 'date_desc')[0];
      if (allImgs.length > 0) {
        authors.push({
          id: authorPath,
          driveId: stored.account.id,
          provider: 'alist',
          name: authorDir.name,
          path: authorPath,
          coverUrl: newest?.thumbUrl ?? '',
          totalImages: allImgs.length,
          latestDate: newest?.datePrefix ?? null,
          years,
        });
      }
    }
    return authors;
  }

  // --- WebDAV Real Connector ---
  private async webdavPropfind(session: UserSession, stored: StoredDriveCredentials, relPath: string) {
    if (!stored.baseUrl) throw new Error('缺少 WebDAV 服务器地址');
    const targetUrl = buildWebdavTargetUrl(stored.baseUrl, relPath);
    const propfindUrl = targetUrl.endsWith('/') ? targetUrl : `${targetUrl}/`;
    await assertSafeOutboundUrl(propfindUrl, 'webdav', { allowLan: ALLOW_LAN_DRIVES });

    const authHeader =
      stored.username || stored.password
        ? `Basic ${Buffer.from(`${stored.username ?? ''}:${stored.password ?? ''}`).toString('base64')}`
        : undefined;

    return session.engine.schedule(async () => {
      const resp = await fetch(propfindUrl, {
        method: 'PROPFIND',
        headers: {
          Depth: '1',
          ...(authHeader ? { Authorization: authHeader } : {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok && resp.status !== 207) {
        throw new Error(`WebDAV 请求失败 (HTTP ${resp.status})`);
      }
      const xml = await resp.text();
      const entries: Array<{ name: string; href: string; isDir: boolean; size: number }> = [];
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
    });
  }

  private async listWebdavLibrary(session: UserSession, stored: StoredDriveCredentials): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/';
    const rootItems = await this.webdavPropfind(session, stored, rootPath);
    const authorDirs = rootItems.filter((i) => i.isDir);
    const authors: AuthorFolder[] = [];

    const mapWebdavImages = (
      authorId: string,
      authorName: string,
      yearLabel: string,
      entries: Array<{ name: string; href: string; isDir: boolean; size: number }>
    ) =>
      sortMangaImages(
        entries
          .filter((f) => !f.isDir && IMAGE_EXT_REGEX.test(f.name))
          .map((f) => {
            const parsed = parseDatePrefix(f.name, yearLabel);
            const proxyUrl = `/api/proxy/image?driveId=${encodeURIComponent(stored.account.id)}&path=${encodeURIComponent(f.href)}`;
            return {
              id: `${stored.account.id}_${Buffer.from(f.href).toString('base64url')}`,
              driveId: stored.account.id,
              provider: 'webdav' as const,
              authorId,
              authorName,
              year: yearLabel,
              fileName: f.name,
              fullPath: f.href,
              datePrefix: parsed.dateLabel,
              sortTimestamp: parsed.timestamp,
              sizeBytes: f.size,
              width: 1200,
              height: 1600,
              imageUrl: proxyUrl,
              thumbUrl: proxyUrl,
            };
          }),
        'date_desc'
      );

    for (const authorDir of authorDirs.slice(0, 40)) {
      const subItems = await this.webdavPropfind(session, stored, authorDir.href);
      const yearDirs = subItems.filter((i) => i.isDir);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.webdavPropfind(session, stored, yDir.href);
        const images = mapWebdavImages(authorDir.href, authorDir.name, yDir.name, files);
        if (images.length > 0) {
          years.push({
            year: yDir.name,
            path: yDir.href,
            folderId: yDir.href,
            imageCount: images.length,
            latestDate: images[0]?.datePrefix ?? null,
            coverUrl: images[0]?.thumbUrl ?? '',
            images,
          });
        }
      }

      const looseImages = mapWebdavImages(authorDir.href, authorDir.name, '精选合集', subItems);
      if (looseImages.length > 0) {
        years.push({
          year: '精选合集',
          path: authorDir.href,
          folderId: `${authorDir.href}::__loose__`,
          imageCount: looseImages.length,
          latestDate: looseImages[0]?.datePrefix ?? null,
          coverUrl: looseImages[0]?.thumbUrl ?? '',
          images: looseImages,
        });
      }

      years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
      const allImgs = years.flatMap((y) => y.images);
      const newest = sortMangaImages(allImgs, 'date_desc')[0];
      if (allImgs.length > 0) {
        authors.push({
          id: authorDir.href,
          driveId: stored.account.id,
          provider: 'webdav',
          name: authorDir.name,
          path: authorDir.href,
          coverUrl: newest?.thumbUrl ?? '',
          totalImages: allImgs.length,
          latestDate: newest?.datePrefix ?? null,
          years,
        });
      }
    }
    return authors;
  }

  // -------------------------------------------------------------------------
  // Batch Delete Images (Cloud + Demo with Safe Undo)
  // -------------------------------------------------------------------------
  async deleteImages(
    session: UserSession,
    driveId: string,
    targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
  ): Promise<{ deletedIds: string[]; message: string }> {
    const stored = session.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');
    if (targets.length === 0) return { deletedIds: [], message: '未选择任何图片' };

    if (stored.account.provider === 'demo') {
      const targetSet = new Set(targets.map((t) => t.id));
      const deletedIds: string[] = [];
      for (const author of stored.demoAuthors ?? []) {
        for (const year of author.years) {
          const kept: MangaImageItem[] = [];
          for (const img of year.images) {
            if (targetSet.has(img.id)) {
              stored.demoTrash?.push(img);
              deletedIds.push(img.id);
            } else {
              kept.push(img);
            }
          }
          year.images = kept;
          year.imageCount = kept.length;
          year.latestDate = kept[0]?.datePrefix ?? null;
          if (kept[0]) year.coverUrl = kept[0].imageUrl;
        }
        const allRemaining = author.years.flatMap((y) => y.images);
        author.totalImages = allRemaining.length;
        const newest = sortMangaImages(allRemaining, 'date_desc')[0];
        author.latestDate = newest?.datePrefix ?? null;
        if (newest) author.coverUrl = newest.imageUrl;
      }
      return {
        deletedIds,
        message: `已从云端书库移除 ${deletedIds.length} 张图片（支持撤销恢复）`,
      };
    }

    if (stored.account.provider === 'quark') {
      const fids = targets.map((t) => t.remoteFid).filter((v): v is string => Boolean(v));
      const url = 'https://drive-pc.quark.cn/1/clouddrive/file/delete?pr=ucpro&fr=pc';
      await this.quarkFetchJson(session, stored, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_type: 2, filelist: fids, exclude_fids: [] }),
      });
      return { deletedIds: targets.map((t) => t.id), message: `已从夸克网盘删除 ${fids.length} 张图片` };
    }

    if (stored.account.provider === 'baidu') {
      const paths = targets.map((t) => t.fullPath);
      const url = stored.accessToken
        ? `https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&opera=delete&access_token=${encodeURIComponent(stored.accessToken)}`
        : 'https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1';
      await assertSafeOutboundUrl(url, 'baidu');
      await session.engine.schedule(async () => {
        const body = new URLSearchParams({ async: '2', filelist: JSON.stringify(paths) });
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'pan.baidu.com',
            ...(stored.cookie ? { Cookie: stored.cookie } : {}),
          },
          body: body.toString(),
          signal: AbortSignal.timeout(12000),
        });
        if (!resp.ok) throw new Error(`百度网盘删除失败 (HTTP ${resp.status})`);
      });
      return { deletedIds: targets.map((t) => t.id), message: `已从百度网盘删除 ${paths.length} 张图片` };
    }

    if (stored.account.provider === 'alist' && stored.baseUrl) {
      // Group by parent directory
      const grouped = new Map<string, string[]>();
      for (const t of targets) {
        const parts = t.fullPath.split('/');
        const name = parts.pop()!;
        const dir = parts.join('/') || '/';
        const list = grouped.get(dir) ?? [];
        list.push(name);
        grouped.set(dir, list);
      }
      const url = `${stored.baseUrl}/api/fs/remove`;
      await assertSafeOutboundUrl(url, 'alist', { allowLan: ALLOW_LAN_DRIVES });
      for (const [dir, names] of grouped.entries()) {
        await session.engine.schedule(async () => {
          const resp = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
            },
            body: JSON.stringify({ dir, names }),
            signal: AbortSignal.timeout(12000),
          });
          if (!resp.ok) throw new Error(`AList 删除失败 (HTTP ${resp.status})`);
        });
      }
      return { deletedIds: targets.map((t) => t.id), message: `已通过 AList 删除 ${targets.length} 张图片` };
    }

    if (stored.account.provider === 'webdav' && stored.baseUrl) {
      const authHeader =
        stored.username || stored.password
          ? `Basic ${Buffer.from(`${stored.username ?? ''}:${stored.password ?? ''}`).toString('base64')}`
          : undefined;
      for (const t of targets) {
        const url = buildWebdavTargetUrl(stored.baseUrl, t.fullPath);
        await assertSafeOutboundUrl(url, 'webdav', { allowLan: ALLOW_LAN_DRIVES });
        await session.engine.schedule(async () => {
          const resp = await fetch(url, {
            method: 'DELETE',
            headers: authHeader ? { Authorization: authHeader } : undefined,
            signal: AbortSignal.timeout(10000),
          });
          if (!resp.ok && resp.status !== 204) throw new Error(`WebDAV 删除失败 (HTTP ${resp.status})`);
        });
      }
      return { deletedIds: targets.map((t) => t.id), message: `已从 WebDAV 删除 ${targets.length} 张图片` };
    }

    if (stored.account.provider === 'gdrive' && stored.accessToken) {
      const fids = targets
        .map((t) => t.remoteFid)
        .filter((v): v is string => Boolean(v && /^[a-zA-Z0-9_-]+$/.test(v)));
      for (const fid of fids) {
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?supportsAllDrives=true`;
        await assertSafeOutboundUrl(url, 'gdrive');
        await session.engine.schedule(async () => {
          const resp = await fetch(url, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${stored.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ trashed: true }),
            signal: AbortSignal.timeout(10000),
          });
          if (!resp.ok) {
            throw new Error(`Google Drive 移入回收站失败 (HTTP ${resp.status})`);
          }
        });
      }
      return {
        deletedIds: targets.map((t) => t.id),
        message: `已将 ${fids.length} 张图片移入 Google Drive 回收站`,
      };
    }

    throw new Error('该网盘不支持直接删除操作');
  }

  restoreDemoImages(session: UserSession, driveId: string, ids: string[]): number {
    const stored = session.drives.get(driveId);
    if (!stored || stored.account.provider !== 'demo' || !stored.demoTrash) return 0;
    const idSet = new Set(ids);
    const toRestore = stored.demoTrash.filter((img) => idSet.has(img.id));
    stored.demoTrash = stored.demoTrash.filter((img) => !idSet.has(img.id));

    for (const img of toRestore) {
      const author = stored.demoAuthors?.find((a) => a.id === img.authorId);
      const year = author?.years.find((y) => y.year === img.year);
      if (author && year) {
        year.images = sortMangaImages([...year.images, img], 'date_desc');
        year.imageCount = year.images.length;
        year.latestDate = year.images[0]?.datePrefix ?? null;
        if (year.images[0]) year.coverUrl = year.images[0].imageUrl;
        const all = author.years.flatMap((y) => y.images);
        author.totalImages = all.length;
        const newest = sortMangaImages(all, 'date_desc')[0];
        author.latestDate = newest?.datePrefix ?? null;
        if (newest) author.coverUrl = newest.imageUrl;
      }
    }
    return toRestore.length;
  }

  // -------------------------------------------------------------------------
  // Anti-Risk-Control Image Stream Proxy with RAM LRU Caching
  // -------------------------------------------------------------------------
  async fetchProxiedImage(
    session: UserSession,
    driveId: string,
    params: { path?: string; fid?: string; id?: string; variant?: 'thumb' | 'original' }
  ): Promise<{ buffer: Buffer; contentType: string; fromCache: boolean; channel: 'thumb' | 'original' }> {
    const stored = session.drives.get(driveId);
    if (!stored) throw new Error('网盘会话不存在');

    const requestedVariant = params.variant === 'thumb' ? 'thumb' : 'original';
    const cacheKey = `${requestedVariant}::${driveId}::${params.id ?? ''}::${params.fid ?? ''}::${params.path ?? ''}`;
    const cached = session.engine.getFromCache(cacheKey);
    if (cached) {
      return {
        buffer: cached.buffer,
        contentType: cached.contentType,
        fromCache: true,
        channel: requestedVariant,
      };
    }

    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };

    // Fast-path Channel 1: Lightweight upstream thumbnail (30–80KB) for covers & multi-image management grids
    if (requestedVariant === 'thumb' && params.id) {
      const rawThumb = stored.thumbUrlMap?.get(params.id);
      if (rawThumb) {
        try {
          const upstreamThumb =
            stored.account.provider === 'alist' && stored.baseUrl && rawThumb.startsWith('/')
              ? new URL(rawThumb, stored.baseUrl).toString()
              : rawThumb;
          const isSelfHosted =
            stored.account.provider === 'alist' || stored.account.provider === 'webdav';
          const providerGuard =
            stored.account.provider === 'quark' ||
            stored.account.provider === 'baidu' ||
            stored.account.provider === 'gdrive'
              ? stored.account.provider
              : isSelfHosted
                ? stored.account.provider
                : undefined;
          await assertSafeOutboundUrl(upstreamThumb, providerGuard, {
            allowLan: ALLOW_LAN_DRIVES && isSelfHosted,
          });
          const thumbHeaders: Record<string, string> = { ...headers };
          if (stored.account.provider === 'quark') {
            thumbHeaders.Referer = 'https://pan.quark.cn/';
            if (stored.cookie) thumbHeaders.Cookie = stored.cookie;
          } else if (stored.account.provider === 'baidu') {
            thumbHeaders['User-Agent'] = 'pan.baidu.com';
            if (stored.cookie) thumbHeaders.Cookie = stored.cookie;
          } else if (stored.account.provider === 'gdrive' && stored.accessToken) {
            thumbHeaders.Authorization = `Bearer ${stored.accessToken}`;
          }
          const thumbResp = await session.engine.schedule(() =>
            fetch(upstreamThumb, { headers: thumbHeaders, signal: AbortSignal.timeout(10000) })
          );
          if (thumbResp.ok) {
            const ct = thumbResp.headers.get('content-type') || 'image/jpeg';
            if (ct.startsWith('image/') || ct.includes('octet-stream')) {
              const buf = Buffer.from(await thumbResp.arrayBuffer());
              session.engine.putInCache(cacheKey, buf, ct);
              return { buffer: buf, contentType: ct, fromCache: false, channel: 'thumb' };
            }
          }
        } catch {
          // Gracefully fall back to original image stream if upstream thumbnail URL expired
        }
      }
    }

    // Channel 2: Lossless original image stream (WEBP / GIF / JPG / PNG / AVIF / HEIC / JXL)
    let upstreamUrl = '';

    if (stored.account.provider === 'quark' && params.fid) {
      const dlMeta = await this.quarkFetchJson<{
        data?: Array<{ download_url?: string }>;
      }>(session, stored, 'https://drive-pc.quark.cn/1/clouddrive/file/download?pr=ucpro&fr=pc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fids: [params.fid] }),
      });
      upstreamUrl = dlMeta.data?.[0]?.download_url ?? '';
      if (!upstreamUrl) throw new Error('未能获取夸克图片直链');
      headers.Referer = 'https://pan.quark.cn/';
      headers.Cookie = stored.cookie ?? '';
      await assertSafeOutboundUrl(upstreamUrl, 'quark');
    } else if (stored.account.provider === 'baidu' && params.fid) {
      if (!stored.accessToken) throw new Error('百度图片原图加速需使用 Access Token 或 AList 挂载');
      const metaUrl = `https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=[${encodeURIComponent(params.fid)}]&dlink=1&access_token=${encodeURIComponent(stored.accessToken)}`;
      await assertSafeOutboundUrl(metaUrl, 'baidu');
      const metaResp = await session.engine.schedule(() =>
        fetch(metaUrl, { headers: { 'User-Agent': 'pan.baidu.com' }, signal: AbortSignal.timeout(10000) })
      );
      const metaJson = (await metaResp.json()) as { list?: Array<{ dlink?: string }> };
      const dlink = metaJson.list?.[0]?.dlink;
      if (!dlink) throw new Error('未能获取百度网盘图片流地址');
      upstreamUrl = `${dlink}&access_token=${encodeURIComponent(stored.accessToken)}`;
      headers['User-Agent'] = 'pan.baidu.com';
      await assertSafeOutboundUrl(upstreamUrl, 'baidu');
    } else if (stored.account.provider === 'gdrive' && params.fid) {
      if (!stored.accessToken) throw new Error('缺少 Google Drive Access Token');
      if (!/^[a-zA-Z0-9_-]+$/.test(params.fid)) throw new Error('无效的 Google Drive 文件 ID');
      upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.fid)}?alt=media&supportsAllDrives=true`;
      headers.Authorization = `Bearer ${stored.accessToken}`;
      await assertSafeOutboundUrl(upstreamUrl, 'gdrive');
    } else if (stored.account.provider === 'alist' && stored.baseUrl && params.path) {
      const getUrl = `${stored.baseUrl}/api/fs/get`;
      await assertSafeOutboundUrl(getUrl, 'alist', { allowLan: ALLOW_LAN_DRIVES });
      const meta = await session.engine.schedule(async () => {
        const r = await fetch(getUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
          },
          body: JSON.stringify({ path: params.path }),
          signal: AbortSignal.timeout(10000),
        });
        return (await r.json()) as { data?: { raw_url?: string } };
      });
      const rawUrl = meta.data?.raw_url ?? '';
      if (!rawUrl) throw new Error('未能解析 AList 文件直链');
      upstreamUrl = rawUrl.startsWith('/') ? new URL(rawUrl, stored.baseUrl).toString() : rawUrl;
      await assertSafeOutboundUrl(upstreamUrl, 'alist', { allowLan: ALLOW_LAN_DRIVES });
    } else if (stored.account.provider === 'webdav' && stored.baseUrl && params.path) {
      upstreamUrl = buildWebdavTargetUrl(stored.baseUrl, params.path);
      if (stored.username || stored.password) {
        headers.Authorization = `Basic ${Buffer.from(`${stored.username ?? ''}:${stored.password ?? ''}`).toString('base64')}`;
      }
      await assertSafeOutboundUrl(upstreamUrl, 'webdav', { allowLan: ALLOW_LAN_DRIVES });
    } else {
      throw new Error('不支持的图片代理参数');
    }

    const result = await session.engine.schedule(async () => {
      const resp = await fetch(upstreamUrl, { headers, signal: AbortSignal.timeout(20000) });
      if (resp.status === 429 || resp.status === 403) {
        session.engine.triggerBackoff(8);
        throw new Error('网盘触发频率限制，已自动降速保护');
      }
      if (!resp.ok) throw new Error(`图片读取失败 (HTTP ${resp.status})`);
      const contentType = resp.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
        throw new Error('上游返回非图片内容，可能登录凭证已过期');
      }
      const arr = await resp.arrayBuffer();
      return { buffer: Buffer.from(arr), contentType };
    });

    session.engine.putInCache(cacheKey, result.buffer, result.contentType);
    return { ...result, fromCache: false, channel: 'original' };
  }
}
