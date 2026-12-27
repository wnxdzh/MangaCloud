import { CapacitorHttp } from '@capacitor/core';
import QRCode from 'qrcode';
import type {
  AuthorFolder,
  CloudFolderNode,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  MangaImageItem,
  ProtectionProfile,
  QrInitResponse,
  QrPollResponse,
  YearFolder,
} from '../types';
import { parseDatePrefix, sortMangaImages } from '../utils/dateSort';

const QUARK_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.14.2 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|apng|avif|heic|heif|jxl|bmp|tiff?|svg)$/i;

const GENERATED_ASSETS = {
  tokyoRain: '/src/assets/images/manga_cover_tokyo_rain_1798082539609.jpg',
  rooftopDusk: '/src/assets/images/manga_page_rooftop_dusk_1798082518686.jpg',
  shrineSnow: '/src/assets/images/manga_page_shrine_snow_1798082519232.jpg',
  celestialAtelier: '/src/assets/images/manga_cover_celestial_atelier_1798082519737.jpg',
  trainWindow: '/src/assets/images/manga_page_train_window_1798082521540.jpg',
  kyotoTea: '/src/assets/images/manga_cover_kyoto_tea_1798082520202.jpg',
};

function sanitizeCookie(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/^["']|["']$/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s*;\s*/g, '; ')
    .replace(/;+$/, '')
    .trim();
}

function sanitizeToken(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^bearer\s+/i, '')
    .replace(/^["']|["']$/g, '')
    .replace(/[\r\n\s]+/g, '');
}

function extractGoogleFolderId(raw?: string): string {
  if (!raw) return 'root';
  const cleaned = raw.trim();
  if (!cleaned || cleaned === '0' || cleaned === '/') return 'root';
  const m = cleaned.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return m?.[1] ?? cleaned;
}

function mergeCookiesFromHeaders(existing: string, headers: Record<string, string> | undefined): string {
  if (!headers) return existing;
  const rawSetCookie =
    headers['set-cookie'] || headers['Set-Cookie'] || headers['SET-COOKIE'] || '';
  if (!rawSetCookie) return existing;
  const map = new Map<string, string>();
  for (const part of existing.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) map.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  const chunks = rawSetCookie.split(/,(?=\s*[^;=,\s]+=)/);
  for (const c of chunks) {
    const first = c.split(';')[0] ?? '';
    const i = first.indexOf('=');
    if (i > 0) {
      const k = first.slice(0, i).trim();
      const v = first.slice(i + 1).trim();
      if (k && v) map.set(k, v);
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function buildWebdavUrl(baseUrl: string, relPath: string): string {
  const parsedBase = new URL(baseUrl);
  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  const cleanRel = relPath.startsWith('/') ? relPath : `/${relPath}`;
  const normalizedPath =
    basePath && (cleanRel === basePath || cleanRel.startsWith(`${basePath}/`))
      ? cleanRel
      : `${basePath}${cleanRel === '/' ? '' : cleanRel}`;
  const encoded = normalizedPath
    .split('/')
    .map((seg) => (seg ? encodeURIComponent(seg) : ''))
    .join('/');
  return `${parsedBase.origin}${encoded || '/'}`;
}

function base64ToBlobUrl(b64: string, contentType: string): { url: string; bytes: number } {
  const clean = b64.includes(',') ? b64.split(',').pop() || '' : b64;
  const binStr = atob(clean);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binStr.charCodeAt(i);
  const blob = new Blob([bytes], { type: contentType || 'image/jpeg' });
  return { url: URL.createObjectURL(blob), bytes: len };
}

function makeDemoAuthors(driveId: string): AuthorFolder[] {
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
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.12.30_除夕古道_01.jpg', GENERATED_ASSETS.shrineSnow, 1_945_000],
            ['2025.08.14_夏末电车_01.jpg', GENERATED_ASSETS.trainWindow, 1_490_800],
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
            ['2026.12.19_临海列车_01.jpg', GENERATED_ASSETS.trainWindow, 1_590_200],
          ],
        },
        {
          year: '2025',
          files: [['2025.11.09_初雪鸟居_01.jpg', GENERATED_ASSETS.shrineSnow, 1_880_000]],
        },
      ],
    },
  ];

  return specs.map((spec) => {
    const years: YearFolder[] = spec.years
      .map((y) => {
        const imgs: MangaImageItem[] = sortMangaImages(
          y.files.map(([fileName, url, sizeBytes]) => {
            const parsed = parseDatePrefix(fileName, y.year);
            return {
              id: `demo_${spec.id}_${y.year}_${fileName}`,
              driveId,
              provider: 'demo',
              authorId: spec.id,
              authorName: spec.name,
              year: y.year,
              fileName,
              fullPath: `/漫画书库/${spec.name}/${y.year}/${fileName}`,
              datePrefix: parsed.dateLabel,
              sortTimestamp: parsed.timestamp,
              sizeBytes,
              width: 1200,
              height: 1600,
              imageUrl: url,
              thumbUrl: url,
            };
          }),
          'date_desc'
        );
        return {
          year: y.year,
          path: `/漫画书库/${spec.name}/${y.year}`,
          folderId: `${spec.id}_${y.year}`,
          imageCount: imgs.length,
          latestDate: imgs[0]?.datePrefix ?? null,
          coverUrl: imgs[0]?.imageUrl ?? spec.cover,
          images: imgs,
        };
      })
      .sort((a, b) => Number(b.year) - Number(a.year));
    const all = years.flatMap((y) => y.images);
    const newest = sortMangaImages(all, 'date_desc')[0];
    return {
      id: spec.id,
      driveId,
      provider: 'demo',
      name: spec.name,
      path: `/漫画书库/${spec.name}`,
      coverUrl: newest?.imageUrl ?? spec.cover,
      totalImages: all.length,
      latestDate: newest?.datePrefix ?? null,
      years,
    };
  });
}

interface NativeDriveRecord {
  account: DriveAccount;
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
  thumbUrlMap: Map<string, string>;
  demoAuthors?: AuthorFolder[];
  demoTrash?: MangaImageItem[];
}

interface NativeQrRecord {
  qrId: string;
  provider: DriveProvider;
  expiresAt: number;
  upstreamToken?: string;
  upstreamSign?: string;
  rootPath: string;
}

class NativeThrottleAndCache {
  private blobCache = new Map<string, { url: string; bytes: number }>();
  private inFlight = new Map<string, Promise<string>>();
  private cacheBytes = 0;
  private readonly maxBytes = 42 * 1024 * 1024;
  private readonly maxEntries = 50;

  private active = 0;
  private queue: Array<() => void> = [];
  private lastDispatchAt = 0;
  private backoffUntil: number | null = null;
  private profile: ProtectionProfile = 'balanced';

  setProfile(p: ProtectionProfile) {
    this.profile = p;
  }

  getCached(key: string): string | null {
    const hit = this.blobCache.get(key);
    if (!hit) return null;
    this.blobCache.delete(key);
    this.blobCache.set(key, hit);
    return hit.url;
  }

  getInFlight(key: string): Promise<string> | undefined {
    return this.inFlight.get(key);
  }

  setInFlight(key: string, p: Promise<string>) {
    this.inFlight.set(key, p);
    void p.finally(() => this.inFlight.delete(key));
  }

  put(key: string, url: string, bytes: number) {
    const existing = this.blobCache.get(key);
    if (existing) {
      this.cacheBytes -= existing.bytes;
      URL.revokeObjectURL(existing.url);
      this.blobCache.delete(key);
    }
    this.blobCache.set(key, { url, bytes });
    this.cacheBytes += bytes;
    while (this.cacheBytes > this.maxBytes || this.blobCache.size > this.maxEntries) {
      const oldestKey = this.blobCache.keys().next().value;
      if (!oldestKey) break;
      const old = this.blobCache.get(oldestKey);
      if (old) {
        this.cacheBytes -= old.bytes;
        URL.revokeObjectURL(old.url);
      }
      this.blobCache.delete(oldestKey);
    }
  }

  clear() {
    this.blobCache.forEach((v) => URL.revokeObjectURL(v.url));
    this.blobCache.clear();
    this.cacheBytes = 0;
  }

  triggerBackoff(sec = 8) {
    this.backoffUntil = Date.now() + sec * 1000;
  }

  async schedule<T>(fn: () => Promise<T>): Promise<T> {
    const cfg =
      this.profile === 'safe'
        ? { maxConc: 1, minDelay: 260, jitter: 140 }
        : this.profile === 'fast'
          ? { maxConc: 4, minDelay: 65, jitter: 45 }
          : { maxConc: 2, minDelay: 130, jitter: 80 };
    if (this.active >= cfg.maxConc) {
      await new Promise<void>((r) => this.queue.push(r));
    }
    this.active += 1;
    try {
      const now = Date.now();
      if (this.backoffUntil && now < this.backoffUntil) {
        await new Promise((r) => setTimeout(r, this.backoffUntil! - now));
      }
      const elapsed = Date.now() - this.lastDispatchAt;
      const wait = cfg.minDelay + Math.floor(Math.random() * cfg.jitter);
      if (elapsed < wait) await new Promise((r) => setTimeout(r, wait - elapsed));
      this.lastDispatchAt = Date.now();
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  getTelemetry(): EngineTelemetry {
    return {
      cacheEntries: this.blobCache.size,
      cacheBytesUsed: this.cacheBytes,
      cacheMaxBytes: this.maxBytes,
      activeRequests: this.active,
      queuedRequests: this.queue.length,
      backoffUntil: this.backoffUntil && this.backoffUntil > Date.now() ? this.backoffUntil : null,
      profile: this.profile,
    };
  }
}

/**
 * 100% On-Device Phone-Only Cloud Engine powered by CapacitorHttp (iOS URLSession / Android OkHttp).
 * Requires ZERO NAS, ZERO Node server, and ZERO AList bridge.
 */
class NativePhoneDriveEngine {
  private drives = new Map<string, NativeDriveRecord>();
  private qrSessions = new Map<string, NativeQrRecord>();
  private throttle = new NativeThrottleAndCache();
  private initialized = false;

  init(): { drives: DriveAccount[] } {
    if (!this.initialized) {
      const demoId = 'drive_demo_cloud';
      const demoAccount: DriveAccount = {
        id: demoId,
        provider: 'demo',
        name: '漫境示例云库',
        accountLabel: '手机端独立运行 · 零 NAS 依赖',
        rootPath: '/漫画书库',
        rootFolderId: '0',
        connectedAt: new Date().toISOString(),
        isDemo: true,
        quotaUsedLabel: '零手机占用 · 即刻体验',
      };
      this.drives.set(demoId, {
        account: demoAccount,
        thumbUrlMap: new Map(),
        demoAuthors: makeDemoAuthors(demoId),
        demoTrash: [],
      });
      this.initialized = true;
    }
    return { drives: Array.from(this.drives.values()).map((d) => d.account) };
  }

  getDrives(): { drives: DriveAccount[]; telemetry: EngineTelemetry } {
    this.init();
    return {
      drives: Array.from(this.drives.values()).map((d) => d.account),
      telemetry: this.throttle.getTelemetry(),
    };
  }

  setProfile(profile: ProtectionProfile) {
    this.throttle.setProfile(profile);
    return { telemetry: this.throttle.getTelemetry() };
  }

  clearCache() {
    this.throttle.clear();
    return { telemetry: this.throttle.getTelemetry() };
  }

  private async quarkJson<T>(
    stored: NativeDriveRecord,
    url: string,
    method: 'GET' | 'POST' = 'GET',
    body?: unknown
  ): Promise<T> {
    if (!stored.cookie) throw new Error('未检测到夸克 Cookie，请重新登录');
    if (!/__puus=/i.test(stored.cookie)) {
      throw new Error(
        '夸克 Cookie 缺少核心字段 __puus（该字段为 HttpOnly，不能用 document.cookie，请在浏览器 F12 → Network 点击 sort 请求复制完整 Cookie）'
      );
    }
    return this.throttle.schedule(async () => {
      const resp = await CapacitorHttp.request({
        url,
        method,
        headers: {
          'User-Agent': QUARK_PC_UA,
          Referer: 'https://pan.quark.cn/',
          Origin: 'https://pan.quark.cn',
          Accept: 'application/json, text/plain, */*',
          Cookie: stored.cookie ?? '',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        data: body,
        connectTimeout: 12000,
        readTimeout: 15000,
      });
      stored.cookie = mergeCookiesFromHeaders(stored.cookie ?? '', resp.headers);
      if (resp.status === 401) {
        throw new Error('夸克鉴权失败 (HTTP 401)：Cookie 中的 __puus 已过期或缺失，请重新扫码或从 Network 复制完整 Cookie');
      }
      if (resp.status === 429 || resp.status === 403) {
        this.throttle.triggerBackoff(10);
        throw new Error(`夸克网盘触发限流 (HTTP ${resp.status})，已自动冷却退避`);
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`夸克网盘请求失败 (HTTP ${resp.status})`);
      }
      return (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as T;
    });
  }

  private async listQuarkDir(stored: NativeDriveRecord, pdirFid: string) {
    const url = `https://drive-pc.quark.cn/1/clouddrive/file/sort?pr=ucpro&fr=pc&uc_param_str=&pdir_fid=${encodeURIComponent(pdirFid)}&_page=1&_size=200&_fetch_total=1&_fetch_sub_dirs=0&_sort=file_type:asc,updated_at:desc`;
    const data = await this.quarkJson<{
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
    }>(stored, url);
    if (data.code && data.code !== 0) {
      throw new Error(data.message || `夸克返回错误码 ${data.code}`);
    }
    return data.data?.list ?? [];
  }

  private async listBaiduDir(stored: NativeDriveRecord, dirPath: string) {
    const cleanDir = dirPath.trim() || '/';
    const encoded = encodeURIComponent(cleanDir);
    const useToken = Boolean(stored.accessToken);
    const url = useToken
      ? `https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=${encoded}&order=name&limit=500&web=1&access_token=${encodeURIComponent(stored.accessToken!)}`
      : `https://pan.baidu.com/api/list?dir=${encoded}&order=name&num=500&web=1&clienttype=0`;

    return this.throttle.schedule(async () => {
      const resp = await CapacitorHttp.request({
        url,
        method: 'GET',
        headers: useToken
          ? { 'User-Agent': 'pan.baidu.com' }
          : {
              'User-Agent': BROWSER_UA,
              Referer: 'https://pan.baidu.com/disk/main',
              Origin: 'https://pan.baidu.com',
              ...(stored.cookie ? { Cookie: stored.cookie } : {}),
            },
        connectTimeout: 12000,
        readTimeout: 15000,
      });
      if (resp.status === 401) throw new Error('百度网盘凭证已过期 (HTTP 401)');
      if (resp.status === 429 || resp.status === 403) {
        this.throttle.triggerBackoff(12);
        throw new Error('百度网盘触发频率限制，已自动冷却');
      }
      const data = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as {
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
      if (data.errno === -6) throw new Error('百度网盘鉴权失效 (errno -6)，请检查 Cookie 或 Token');
      if (data.errno === -9) throw new Error(`百度网盘中不存在路径「${cleanDir}」`);
      if (data.errno && data.errno !== 0) throw new Error(`百度网盘返回错误码 ${data.errno}`);
      return data.list ?? [];
    });
  }

  private async listGoogleDriveDir(stored: NativeDriveRecord, folderId: string) {
    if (!stored.accessToken) throw new Error('缺少 Google Drive Access Token');
    const cleanId = extractGoogleFolderId(folderId);
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) throw new Error('无效的 Google Drive 文件夹 ID');
    const params = new URLSearchParams({
      q: `'${cleanId}' in parents and trashed = false`,
      pageSize: '500',
      orderBy: 'folder,name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: 'files(id,name,mimeType,size,thumbnailLink,imageMediaMetadata(width,height))',
    });
    const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
    return this.throttle.schedule(async () => {
      const resp = await CapacitorHttp.request({
        url,
        method: 'GET',
        headers: { Authorization: `Bearer ${stored.accessToken}` },
        connectTimeout: 12000,
        readTimeout: 15000,
      });
      if (resp.status === 401) throw new Error('Google Drive Token 已过期或无效');
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`Google Drive 请求失败 (HTTP ${resp.status})`);
      }
      const json = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as {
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

  private async listAlistDir(stored: NativeDriveRecord, path: string) {
    if (!stored.baseUrl) throw new Error('缺少 AList 服务器地址');
    return this.throttle.schedule(async () => {
      const resp = await CapacitorHttp.request({
        url: `${stored.baseUrl}/api/fs/list`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
        },
        data: { path, password: '', page: 1, per_page: 500, refresh: false },
      });
      const json = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as {
        code: number;
        message: string;
        data?: { content?: Array<{ name: string; size: number; is_dir: boolean; thumb?: string }> };
      };
      if (json.code !== 200) throw new Error(json.message || 'AList 列表读取失败');
      return json.data?.content ?? [];
    });
  }

  private async webdavPropfind(stored: NativeDriveRecord, relPath: string) {
    if (!stored.baseUrl) throw new Error('缺少 WebDAV 服务器地址');
    const url = buildWebdavUrl(stored.baseUrl, relPath);
    const authHeader =
      stored.username || stored.password
        ? `Basic ${btoa(`${stored.username ?? ''}:${stored.password ?? ''}`)}`
        : undefined;
    return this.throttle.schedule(async () => {
      const resp = await CapacitorHttp.request({
        url,
        method: 'PROPFIND',
        headers: {
          Depth: '1',
          ...(authHeader ? { Authorization: authHeader } : {}),
        },
      });
      if (resp.status < 200 || (resp.status >= 300 && resp.status !== 207)) {
        throw new Error(`WebDAV 请求失败 (HTTP ${resp.status})`);
      }
      const xml = typeof resp.data === 'string' ? resp.data : String(resp.data ?? '');
      const entries: Array<{ name: string; href: string; isDir: boolean; size: number }> = [];
      const blocks = xml.match(/<(?:\w+:)?response\b[\s\S]*?<\/(?:\w+:)?response>/gi) ?? [];
      const baseClean = decodeURIComponent(new URL(url).pathname).replace(/\/+$/, '');
      for (const block of blocks) {
        const hrefMatch = block.match(/<(?:\w+:)?href>([\s\S]*?)<\/(?:\w+:)?href>/i);
        if (!hrefMatch) continue;
        const rawHref = hrefMatch[1].trim();
        const isDir = /<(?:\w+:)?collection\b/i.test(block) || rawHref.endsWith('/');
        const sizeMatch = block.match(/<(?:\w+:)?getcontentlength>(\d+)<\/(?:\w+:)?getcontentlength>/i);
        const decodedPath = decodeURIComponent(rawHref.replace(/^https?:\/\/[^/]+/, '')).replace(/\/+$/, '');
        if (decodedPath === baseClean) continue;
        const name = decodedPath.split('/').filter(Boolean).pop() ?? '';
        if (!name) continue;
        entries.push({ name, href: decodedPath, isDir, size: sizeMatch ? Number(sizeMatch[1]) : 0 });
      }
      return entries;
    });
  }

  async initQrLogin(provider: DriveProvider, rootPath: string): Promise<QrInitResponse> {
    const qrId = `qr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const expiresInSec = 180;

    if (provider === 'quark') {
      try {
        const resp = await CapacitorHttp.request({
          url: `https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=${Date.now()}`,
          method: 'GET',
          headers: { 'User-Agent': QUARK_PC_UA, Referer: 'https://pan.quark.cn/', Origin: 'https://pan.quark.cn' },
        });
        const json = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as {
          data?: { members?: { token?: string } };
        };
        const token = json?.data?.members?.token;
        if (token) {
          const scanUrl = `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(token)}&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`;
          const qrDataUrl = await QRCode.toDataURL(scanUrl, { width: 280, margin: 2 });
          this.qrSessions.set(qrId, {
            qrId,
            provider,
            expiresAt: Date.now() + expiresInSec * 1000,
            upstreamToken: token,
            rootPath: rootPath || '/',
          });
          return {
            qrId,
            provider,
            qrDataUrl,
            status: 'pending',
            expiresInSec,
            message: '请使用手机「夸克 App」扫码确认（支持相册截图识别）',
          };
        }
      } catch {
        // fallback below
      }
    }

    if (provider === 'baidu') {
      try {
        const resp = await CapacitorHttp.request({
          url: `https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=${Date.now()}&apiver=v3&tt=${Date.now()}`,
          method: 'GET',
          headers: { 'User-Agent': BROWSER_UA, Referer: 'https://pan.baidu.com/' },
        });
        const json = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as { sign?: string };
        if (json?.sign) {
          const scanUrl = `https://passport.baidu.com/v3/login/api/auth/?tpl=netdisk&sign=${encodeURIComponent(json.sign)}`;
          const qrDataUrl = await QRCode.toDataURL(scanUrl, { width: 280, margin: 2 });
          this.qrSessions.set(qrId, {
            qrId,
            provider,
            expiresAt: Date.now() + expiresInSec * 1000,
            upstreamSign: json.sign,
            rootPath: rootPath || '/',
          });
          return {
            qrId,
            provider,
            qrDataUrl,
            status: 'pending',
            expiresInSec,
            message: '请使用手机「百度网盘 App」扫码确认登录',
          };
        }
      } catch {
        // fallback below
      }
    }

    const fallbackUrl = provider === 'quark' ? 'https://pan.quark.cn/' : 'https://pan.baidu.com/';
    const qrDataUrl = await QRCode.toDataURL(fallbackUrl, { width: 260, margin: 2 });
    return {
      qrId,
      provider,
      qrDataUrl,
      status: 'fallback_needed',
      expiresInSec,
      message: '扫码通道暂不可用，请切换到「Cookie / Token 直连」完成登录。',
    };
  }

  async pollQrLogin(qrId: string): Promise<QrPollResponse> {
    const qr = this.qrSessions.get(qrId);
    if (!qr || Date.now() > qr.expiresAt) {
      this.qrSessions.delete(qrId);
      return { status: 'expired', message: '二维码已过期，请点击刷新' };
    }

    if (qr.provider === 'quark' && qr.upstreamToken) {
      const resp = await CapacitorHttp.request({
        url: `https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=532&v=1.2&token=${encodeURIComponent(qr.upstreamToken)}&request_id=${Date.now()}`,
        method: 'GET',
        headers: { 'User-Agent': QUARK_PC_UA, Referer: 'https://pan.quark.cn/', Origin: 'https://pan.quark.cn' },
      });
      const json = (typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data) as {
        status?: number;
        data?: { members?: { service_ticket?: string } };
      };
      const ticket = json?.data?.members?.service_ticket;
      if (json?.status === 2000000 && ticket) {
        const ex = await CapacitorHttp.request({
          url: `https://pan.quark.cn/account/info?st=${encodeURIComponent(ticket)}&lw=scan`,
          method: 'GET',
          headers: { 'User-Agent': QUARK_PC_UA, Referer: 'https://pan.quark.cn/', Origin: 'https://pan.quark.cn' },
        });
        let cookie = mergeCookiesFromHeaders('', ex.headers);
        try {
          const cfg = await CapacitorHttp.request({
            url: 'https://drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc&uc_param_str=',
            method: 'GET',
            headers: {
              'User-Agent': QUARK_PC_UA,
              Referer: 'https://pan.quark.cn/',
              Origin: 'https://pan.quark.cn',
              Cookie: cookie,
            },
          });
          cookie = mergeCookiesFromHeaders(cookie, cfg.headers);
        } catch {
          // ignore
        }
        if (cookie) {
          this.qrSessions.delete(qrId);
          const { drive } = await this.connectManual({
            provider: 'quark',
            name: '夸克网盘（扫码）',
            rootPath: '/',
            rootFolderId: '0',
            cookie,
          });
          return { status: 'confirmed', message: '夸克网盘扫码登录成功', drive };
        }
      }
      return { status: 'pending', message: '等待手机夸克 App 扫描确认…' };
    }

    if (qr.provider === 'baidu' && qr.upstreamSign) {
      const resp = await CapacitorHttp.request({
        url: `https://passport.baidu.com/channel/unicast?channel_id=${encodeURIComponent(qr.upstreamSign)}&tpl=netdisk&apiver=v3&tt=${Date.now()}`,
        method: 'GET',
        headers: { 'User-Agent': BROWSER_UA, Referer: 'https://pan.baidu.com/' },
      });
      const txt = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data ?? '');
      const m = txt.match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]) as { errno?: number; channel_v?: string };
        if (parsed.errno === 0 && parsed.channel_v) {
          const inner = JSON.parse(parsed.channel_v) as { status?: number; v?: string };
          if (inner.status === 1) return { status: 'scanned', message: '已扫码，请在百度网盘 App 点击确认' };
          if (inner.status === 0 && inner.v) {
            const loginResp = await CapacitorHttp.request({
              url: `https://passport.baidu.com/v3/login/main/qrbdusslogin?v=${Date.now()}&bduss=${encodeURIComponent(inner.v)}&u=https%3A%2F%2Fpan.baidu.com%2Fdisk%2Fmain&tpl=netdisk&apiver=v3`,
              method: 'GET',
              headers: { Referer: 'https://pan.baidu.com/' },
            });
            const cookie = mergeCookiesFromHeaders(`BDUSS=${inner.v}`, loginResp.headers);
            this.qrSessions.delete(qrId);
            const { drive } = await this.connectManual({
              provider: 'baidu',
              name: '百度网盘（扫码）',
              rootPath: '/',
              cookie,
            });
            return { status: 'confirmed', message: '百度网盘扫码登录成功', drive };
          }
        }
      }
      return { status: 'pending', message: '等待手机百度网盘 App 扫描确认…' };
    }

    return { status: 'pending', message: '等待扫码确认…' };
  }

  async connectManual(payload: {
    provider: DriveProvider;
    name: string;
    rootPath: string;
    cookie?: string;
    accessToken?: string;
    baseUrl?: string;
    username?: string;
    password?: string;
    rootFolderId?: string;
  }): Promise<{
    drive: DriveAccount;
    rootBrowse: { currentPath: string; currentFolderId: string; folders: CloudFolderNode[] };
  }> {
    this.init();
    const id = `drive_${payload.provider}_${Date.now().toString(36)}`;
    const defaultFolderId =
      payload.provider === 'gdrive'
        ? extractGoogleFolderId(payload.rootFolderId)
        : payload.rootFolderId?.trim() || '0';
    const rootPath = payload.rootPath.trim() || '/';
    const account: DriveAccount = {
      id,
      provider: payload.provider,
      name: payload.name.trim() || payload.provider,
      accountLabel: '手机直连 · 零 NAS 依赖',
      rootPath,
      rootFolderId: defaultFolderId,
      connectedAt: new Date().toISOString(),
    };

    const record: NativeDriveRecord = {
      account,
      cookie: sanitizeCookie(payload.cookie) || undefined,
      accessToken: sanitizeToken(payload.accessToken) || undefined,
      baseUrl: payload.baseUrl?.trim().replace(/\/+$/, ''),
      username: payload.username?.trim(),
      password: payload.password,
      rootFolderId: defaultFolderId,
      thumbUrlMap: new Map(),
    };
    this.drives.set(id, record);

    try {
      const rootBrowse = await this.browseFolders(id, {
        folderId: defaultFolderId,
        path: rootPath,
      });
      return { drive: account, rootBrowse };
    } catch (err) {
      this.drives.delete(id);
      throw err;
    }
  }

  disconnect(driveId: string) {
    const entry = this.drives.get(driveId);
    if (entry && !entry.account.isDemo) {
      this.drives.delete(driveId);
    }
  }

  updateRoot(driveId: string, opts: { rootPath: string; rootFolderId?: string }): { drive: DriveAccount } {
    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');
    stored.account.rootPath = opts.rootPath.trim() || '/';
    if (opts.rootFolderId !== undefined) {
      const nextId =
        stored.account.provider === 'gdrive'
          ? extractGoogleFolderId(opts.rootFolderId)
          : opts.rootFolderId.trim() || '0';
      stored.rootFolderId = nextId;
      stored.account.rootFolderId = nextId;
    }
    return { drive: stored.account };
  }

  async browseFolders(
    driveId: string,
    target?: { folderId?: string; path?: string }
  ): Promise<{ currentPath: string; currentFolderId: string; folders: CloudFolderNode[] }> {
    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');

    if (stored.account.provider === 'demo') {
      return {
        currentPath: '/漫画书库',
        currentFolderId: '0',
        folders: (stored.demoAuthors ?? []).map((a) => ({ id: a.id, name: a.name, path: a.path })),
      };
    }
    if (stored.account.provider === 'quark') {
      const fid = target?.folderId?.trim() || '0';
      const curPath = target?.path?.trim() || '/';
      const items = await this.listQuarkDir(stored, fid);
      return {
        currentPath: curPath,
        currentFolderId: fid,
        folders: items
          .filter((i) => i.dir)
          .map((i) => ({
            id: i.fid,
            name: i.file_name,
            path: curPath === '/' ? `/${i.file_name}` : `${curPath.replace(/\/$/, '')}/${i.file_name}`,
          })),
      };
    }
    if (stored.account.provider === 'baidu') {
      const curPath = target?.path?.trim() || '/';
      const items = await this.listBaiduDir(stored, curPath);
      return {
        currentPath: curPath,
        currentFolderId: curPath,
        folders: items
          .filter((i) => i.isdir === 1)
          .map((i) => ({ id: String(i.fs_id), name: i.server_filename, path: i.path })),
      };
    }
    if (stored.account.provider === 'gdrive') {
      const fid = extractGoogleFolderId(target?.folderId);
      const curPath = target?.path?.trim() || '/';
      const items = await this.listGoogleDriveDir(stored, fid);
      return {
        currentPath: curPath,
        currentFolderId: fid,
        folders: items
          .filter((i) => i.mimeType === 'application/vnd.google-apps.folder')
          .map((i) => ({
            id: i.id,
            name: i.name,
            path: curPath === '/' ? `/${i.name}` : `${curPath.replace(/\/$/, '')}/${i.name}`,
          })),
      };
    }
    if (stored.account.provider === 'alist') {
      const curPath = target?.path?.trim() || '/';
      const items = await this.listAlistDir(stored, curPath);
      return {
        currentPath: curPath,
        currentFolderId: curPath,
        folders: items
          .filter((i) => i.is_dir)
          .map((i) => {
            const p = curPath === '/' ? `/${i.name}` : `${curPath.replace(/\/$/, '')}/${i.name}`;
            return { id: p, name: i.name, path: p };
          }),
      };
    }
    if (stored.account.provider === 'webdav') {
      const curPath = target?.path?.trim() || '/';
      const items = await this.webdavPropfind(stored, curPath);
      return {
        currentPath: curPath,
        currentFolderId: curPath,
        folders: items.filter((i) => i.isDir).map((i) => ({ id: i.href, name: i.name, path: i.href })),
      };
    }
    throw new Error('暂不支持浏览此网盘目录');
  }

  private makeNativeImgUri(
    driveId: string,
    params: { fid?: string; path?: string; id?: string; variant: 'thumb' | 'original' }
  ): string {
    const q = new URLSearchParams({ driveId, variant: params.variant });
    if (params.fid) q.set('fid', params.fid);
    if (params.path) q.set('path', params.path);
    if (params.id) q.set('id', params.id);
    return `native-img://proxy?${q.toString()}`;
  }

  async fetchLibrary(driveId: string): Promise<{ authors: AuthorFolder[]; telemetry: EngineTelemetry }> {
    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');

    if (stored.account.provider === 'demo') {
      return { authors: stored.demoAuthors ?? [], telemetry: this.throttle.getTelemetry() };
    }

    const authors: AuthorFolder[] = [];

    if (stored.account.provider === 'quark') {
      const rootFid = stored.rootFolderId || '0';
      const rootItems = await this.listQuarkDir(stored, rootFid);
      for (const authorDir of rootItems.filter((i) => i.dir).slice(0, 30)) {
        const subItems = await this.listQuarkDir(stored, authorDir.fid);
        const yearDirs = subItems.filter((i) => i.dir);
        const directImgs = subItems.filter((i) => !i.dir && IMAGE_EXT_REGEX.test(i.file_name));
        const years: YearFolder[] = [];
        const mapFile = (f: (typeof subItems)[number], yearLabel: string): MangaImageItem => {
          const parsed = parseDatePrefix(f.file_name, yearLabel === '未分类年份' ? undefined : yearLabel);
          const itemId = `${driveId}_${f.fid}`;
          const upThumb = f.big_thumbnail || f.preview_url;
          if (upThumb && stored.thumbUrlMap.size < 5000) stored.thumbUrlMap.set(itemId, upThumb);
          const orig = this.makeNativeImgUri(driveId, { fid: f.fid, variant: 'original' });
          const thumb = upThumb
            ? this.makeNativeImgUri(driveId, { fid: f.fid, id: itemId, variant: 'thumb' })
            : orig;
          return {
            id: itemId,
            driveId,
            provider: 'quark',
            authorId: authorDir.fid,
            authorName: authorDir.file_name,
            year: yearLabel,
            fileName: f.file_name,
            fullPath: `${stored.account.rootPath}/${authorDir.file_name}/${yearLabel}/${f.file_name}`,
            datePrefix: parsed.dateLabel,
            sortTimestamp: parsed.timestamp,
            sizeBytes: f.size ?? 0,
            width: 1200,
            height: 1600,
            imageUrl: orig,
            thumbUrl: thumb,
            remoteFid: f.fid,
          };
        };
        for (const yDir of yearDirs) {
          const files = await this.listQuarkDir(stored, yDir.fid);
          const imgs = sortMangaImages(
            files.filter((f) => !f.dir && IMAGE_EXT_REGEX.test(f.file_name)).map((f) => mapFile(f, yDir.file_name)),
            'date_desc'
          );
          if (imgs.length > 0) {
            years.push({
              year: yDir.file_name,
              path: `${stored.account.rootPath}/${authorDir.file_name}/${yDir.file_name}`,
              folderId: yDir.fid,
              imageCount: imgs.length,
              latestDate: imgs[0]?.datePrefix ?? null,
              coverUrl: imgs[0]?.thumbUrl ?? '',
              images: imgs,
            });
          }
        }
        if (directImgs.length > 0) {
          const imgs = sortMangaImages(directImgs.map((f) => mapFile(f, '未分类年份')), 'date_desc');
          years.push({
            year: '未分类年份',
            path: `${stored.account.rootPath}/${authorDir.file_name}`,
            folderId: authorDir.fid,
            imageCount: imgs.length,
            latestDate: imgs[0]?.datePrefix ?? null,
            coverUrl: imgs[0]?.thumbUrl ?? '',
            images: imgs,
          });
        }
        years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
        const all = years.flatMap((y) => y.images);
        const newest = sortMangaImages(all, 'date_desc')[0];
        if (all.length > 0) {
          authors.push({
            id: authorDir.fid,
            driveId,
            provider: 'quark',
            name: authorDir.file_name,
            path: `${stored.account.rootPath}/${authorDir.file_name}`,
            coverUrl: newest?.thumbUrl ?? '',
            totalImages: all.length,
            latestDate: newest?.datePrefix ?? null,
            years,
          });
        }
      }
      return { authors, telemetry: this.throttle.getTelemetry() };
    }

    if (stored.account.provider === 'baidu') {
      const rootPath = stored.account.rootPath || '/';
      const rootItems = await this.listBaiduDir(stored, rootPath);
      for (const authorDir of rootItems.filter((i) => i.isdir === 1).slice(0, 30)) {
        const subItems = await this.listBaiduDir(stored, authorDir.path);
        const yearDirs = subItems.filter((i) => i.isdir === 1);
        const years: YearFolder[] = [];
        for (const yDir of yearDirs) {
          const files = await this.listBaiduDir(stored, yDir.path);
          const imgs = sortMangaImages(
            files
              .filter((f) => f.isdir === 0 && IMAGE_EXT_REGEX.test(f.server_filename))
              .map((f) => {
                const parsed = parseDatePrefix(f.server_filename, yDir.server_filename);
                const itemId = `${driveId}_${f.fs_id}`;
                const upThumb = f.thumbs?.url3 || f.thumbs?.url2;
                if (upThumb && stored.thumbUrlMap.size < 5000) stored.thumbUrlMap.set(itemId, upThumb);
                const orig = this.makeNativeImgUri(driveId, {
                  fid: String(f.fs_id),
                  path: f.path,
                  variant: 'original',
                });
                const thumb = upThumb
                  ? this.makeNativeImgUri(driveId, {
                      fid: String(f.fs_id),
                      path: f.path,
                      id: itemId,
                      variant: 'thumb',
                    })
                  : orig;
                return {
                  id: itemId,
                  driveId,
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
                  imageUrl: orig,
                  thumbUrl: thumb,
                  remoteFid: String(f.fs_id),
                };
              }),
            'date_desc'
          );
          if (imgs.length > 0) {
            years.push({
              year: yDir.server_filename,
              path: yDir.path,
              folderId: String(yDir.fs_id),
              imageCount: imgs.length,
              latestDate: imgs[0]?.datePrefix ?? null,
              coverUrl: imgs[0]?.thumbUrl ?? '',
              images: imgs,
            });
          }
        }
        years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
        const all = years.flatMap((y) => y.images);
        const newest = sortMangaImages(all, 'date_desc')[0];
        if (all.length > 0) {
          authors.push({
            id: String(authorDir.fs_id),
            driveId,
            provider: 'baidu',
            name: authorDir.server_filename,
            path: authorDir.path,
            coverUrl: newest?.thumbUrl ?? '',
            totalImages: all.length,
            latestDate: newest?.datePrefix ?? null,
            years,
          });
        }
      }
      return { authors, telemetry: this.throttle.getTelemetry() };
    }

    if (stored.account.provider === 'gdrive') {
      const FOLDER_MIME = 'application/vnd.google-apps.folder';
      const rootId = extractGoogleFolderId(stored.rootFolderId);
      const rootItems = await this.listGoogleDriveDir(stored, rootId);
      for (const authorDir of rootItems.filter((i) => i.mimeType === FOLDER_MIME).slice(0, 35)) {
        const subItems = await this.listGoogleDriveDir(stored, authorDir.id);
        const yearDirs = subItems.filter((i) => i.mimeType === FOLDER_MIME);
        const years: YearFolder[] = [];
        for (const yDir of yearDirs) {
          const files = await this.listGoogleDriveDir(stored, yDir.id);
          const imgs = sortMangaImages(
            files
              .filter((f) => f.mimeType !== FOLDER_MIME && IMAGE_EXT_REGEX.test(f.name))
              .map((f) => {
                const parsed = parseDatePrefix(f.name, yDir.name);
                const itemId = `${driveId}_${f.id}`;
                const upThumb = f.thumbnailLink ? f.thumbnailLink.replace(/=s\d+$/, '=s480') : undefined;
                if (upThumb && stored.thumbUrlMap.size < 5000) stored.thumbUrlMap.set(itemId, upThumb);
                const orig = this.makeNativeImgUri(driveId, { fid: f.id, variant: 'original' });
                const thumb = upThumb
                  ? this.makeNativeImgUri(driveId, { fid: f.id, id: itemId, variant: 'thumb' })
                  : orig;
                return {
                  id: itemId,
                  driveId,
                  provider: 'gdrive' as const,
                  authorId: authorDir.id,
                  authorName: authorDir.name,
                  year: yDir.name,
                  fileName: f.name,
                  fullPath: `${stored.account.rootPath}/${authorDir.name}/${yDir.name}/${f.name}`,
                  datePrefix: parsed.dateLabel,
                  sortTimestamp: parsed.timestamp,
                  sizeBytes: Number(f.size ?? 0),
                  width: f.imageMediaMetadata?.width ?? 1200,
                  height: f.imageMediaMetadata?.height ?? 1600,
                  imageUrl: orig,
                  thumbUrl: thumb,
                  remoteFid: f.id,
                };
              }),
            'date_desc'
          );
          if (imgs.length > 0) {
            years.push({
              year: yDir.name,
              path: `${stored.account.rootPath}/${authorDir.name}/${yDir.name}`,
              folderId: yDir.id,
              imageCount: imgs.length,
              latestDate: imgs[0]?.datePrefix ?? null,
              coverUrl: imgs[0]?.thumbUrl ?? '',
              images: imgs,
            });
          }
        }
        years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
        const all = years.flatMap((y) => y.images);
        const newest = sortMangaImages(all, 'date_desc')[0];
        if (all.length > 0) {
          authors.push({
            id: authorDir.id,
            driveId,
            provider: 'gdrive',
            name: authorDir.name,
            path: `${stored.account.rootPath}/${authorDir.name}`,
            coverUrl: newest?.thumbUrl ?? '',
            totalImages: all.length,
            latestDate: newest?.datePrefix ?? null,
            years,
          });
        }
      }
      return { authors, telemetry: this.throttle.getTelemetry() };
    }

    if (stored.account.provider === 'alist' || stored.account.provider === 'webdav') {
      const isAlist = stored.account.provider === 'alist';
      const rootPath = stored.account.rootPath || '/';
      const rootItems = isAlist
        ? (await this.listAlistDir(stored, rootPath)).map((i) => ({
            name: i.name,
            path: rootPath === '/' ? `/${i.name}` : `${rootPath.replace(/\/$/, '')}/${i.name}`,
            isDir: i.is_dir,
            size: i.size,
            thumb: i.thumb,
          }))
        : (await this.webdavPropfind(stored, rootPath)).map((i) => ({
            name: i.name,
            path: i.href,
            isDir: i.isDir,
            size: i.size,
            thumb: undefined as string | undefined,
          }));
      for (const authorDir of rootItems.filter((i) => i.isDir).slice(0, 35)) {
        const subItems = isAlist
          ? (await this.listAlistDir(stored, authorDir.path)).map((i) => ({
              name: i.name,
              path: `${authorDir.path}/${i.name}`,
              isDir: i.is_dir,
              size: i.size,
              thumb: i.thumb,
            }))
          : (await this.webdavPropfind(stored, authorDir.path)).map((i) => ({
              name: i.name,
              path: i.href,
              isDir: i.isDir,
              size: i.size,
              thumb: undefined as string | undefined,
            }));
        const years: YearFolder[] = [];
        for (const yDir of subItems.filter((i) => i.isDir)) {
          const files = isAlist
            ? (await this.listAlistDir(stored, yDir.path)).map((i) => ({
                name: i.name,
                path: `${yDir.path}/${i.name}`,
                isDir: i.is_dir,
                size: i.size,
                thumb: i.thumb,
              }))
            : (await this.webdavPropfind(stored, yDir.path)).map((i) => ({
                name: i.name,
                path: i.href,
                isDir: i.isDir,
                size: i.size,
                thumb: undefined as string | undefined,
              }));
          const imgs = sortMangaImages(
            files
              .filter((f) => !f.isDir && IMAGE_EXT_REGEX.test(f.name))
              .map((f) => {
                const parsed = parseDatePrefix(f.name, yDir.name);
                const itemId = `${driveId}_${btoa(unescape(encodeURIComponent(f.path))).slice(0, 24)}`;
                if (f.thumb && stored.thumbUrlMap.size < 5000) stored.thumbUrlMap.set(itemId, f.thumb);
                const orig = this.makeNativeImgUri(driveId, { path: f.path, variant: 'original' });
                const thumb = f.thumb
                  ? this.makeNativeImgUri(driveId, { path: f.path, id: itemId, variant: 'thumb' })
                  : orig;
                return {
                  id: itemId,
                  driveId,
                  provider: stored.account.provider,
                  authorId: authorDir.path,
                  authorName: authorDir.name,
                  year: yDir.name,
                  fileName: f.name,
                  fullPath: f.path,
                  datePrefix: parsed.dateLabel,
                  sortTimestamp: parsed.timestamp,
                  sizeBytes: f.size ?? 0,
                  width: 1200,
                  height: 1600,
                  imageUrl: orig,
                  thumbUrl: thumb,
                };
              }),
            'date_desc'
          );
          if (imgs.length > 0) {
            years.push({
              year: yDir.name,
              path: yDir.path,
              folderId: yDir.path,
              imageCount: imgs.length,
              latestDate: imgs[0]?.datePrefix ?? null,
              coverUrl: imgs[0]?.thumbUrl ?? '',
              images: imgs,
            });
          }
        }
        years.sort((a, b) => b.year.localeCompare(a.year, 'zh-CN', { numeric: true }));
        const all = years.flatMap((y) => y.images);
        const newest = sortMangaImages(all, 'date_desc')[0];
        if (all.length > 0) {
          authors.push({
            id: authorDir.path,
            driveId,
            provider: stored.account.provider,
            name: authorDir.name,
            path: authorDir.path,
            coverUrl: newest?.thumbUrl ?? '',
            totalImages: all.length,
            latestDate: newest?.datePrefix ?? null,
            years,
          });
        }
      }
      return { authors, telemetry: this.throttle.getTelemetry() };
    }

    return { authors, telemetry: this.throttle.getTelemetry() };
  }

  async deleteImages(
    driveId: string,
    targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
  ): Promise<{ deletedIds: string[]; message: string }> {
    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');

    if (stored.account.provider === 'demo') {
      const targetSet = new Set(targets.map((t) => t.id));
      const deletedIds: string[] = [];
      for (const author of stored.demoAuthors ?? []) {
        for (const y of author.years) {
          const kept: MangaImageItem[] = [];
          for (const img of y.images) {
            if (targetSet.has(img.id)) {
              stored.demoTrash?.push(img);
              deletedIds.push(img.id);
            } else {
              kept.push(img);
            }
          }
          y.images = kept;
          y.imageCount = kept.length;
        }
        author.totalImages = author.years.reduce((s, y) => s + y.imageCount, 0);
      }
      return { deletedIds, message: `已从示例云库移除 ${deletedIds.length} 张图片` };
    }

    if (stored.account.provider === 'quark') {
      const fids = targets.map((t) => t.remoteFid).filter((v): v is string => Boolean(v));
      await this.quarkJson(
        stored,
        'https://drive-pc.quark.cn/1/clouddrive/file/delete?pr=ucpro&fr=pc&uc_param_str=',
        'POST',
        { action_type: 2, filelist: fids, exclude_fids: [] }
      );
      return { deletedIds: targets.map((t) => t.id), message: `已从夸克网盘删除 ${fids.length} 张图片` };
    }

    if (stored.account.provider === 'baidu') {
      const paths = targets.map((t) => t.fullPath);
      const useToken = Boolean(stored.accessToken);
      const url = useToken
        ? `https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&opera=delete&access_token=${encodeURIComponent(stored.accessToken!)}`
        : 'https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1';
      await this.throttle.schedule(() =>
        CapacitorHttp.request({
          url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': useToken ? 'pan.baidu.com' : BROWSER_UA,
            Referer: 'https://pan.baidu.com/disk/main',
            ...(stored.cookie ? { Cookie: stored.cookie } : {}),
          },
          data: new URLSearchParams({ async: '2', filelist: JSON.stringify(paths) }).toString(),
        })
      );
      return { deletedIds: targets.map((t) => t.id), message: `已从百度网盘删除 ${paths.length} 张图片` };
    }

    if (stored.account.provider === 'gdrive' && stored.accessToken) {
      const fids = targets.map((t) => t.remoteFid).filter((v): v is string => Boolean(v));
      for (const fid of fids) {
        await this.throttle.schedule(() =>
          CapacitorHttp.request({
            url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?supportsAllDrives=true`,
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${stored.accessToken}`,
              'Content-Type': 'application/json',
            },
            data: { trashed: true },
          })
        );
      }
      return { deletedIds: targets.map((t) => t.id), message: `已将 ${fids.length} 张图片移入 Google Drive 回收站` };
    }

    throw new Error('该网盘暂不支持手机端直接删除');
  }

  restoreDemo(driveId: string, ids: string[]): { restored: number } {
    const stored = this.drives.get(driveId);
    if (!stored?.demoTrash) return { restored: 0 };
    const idSet = new Set(ids);
    const toRestore = stored.demoTrash.filter((i) => idSet.has(i.id));
    stored.demoTrash = stored.demoTrash.filter((i) => !idSet.has(i.id));
    for (const img of toRestore) {
      const author = stored.demoAuthors?.find((a) => a.id === img.authorId);
      const y = author?.years.find((yr) => yr.year === img.year);
      if (author && y) {
        y.images = sortMangaImages([...y.images, img], 'date_desc');
        y.imageCount = y.images.length;
        author.totalImages = author.years.reduce((s, yr) => s + yr.imageCount, 0);
      }
    }
    return { restored: toRestore.length };
  }

  getCachedImageBlobUrl(uri: string): string | null {
    return this.throttle.getCached(uri);
  }

  async resolveNativeImage(uri: string): Promise<string> {
    if (!uri.startsWith('native-img://')) return uri;
    const cached = this.throttle.getCached(uri);
    if (cached) return cached;
    const pending = this.throttle.getInFlight(uri);
    if (pending) return pending;

    const task = (async () => {
      const parsed = new URL(uri.replace('native-img://', 'https://native.local/'));
      const driveId = parsed.searchParams.get('driveId') || '';
      const fid = parsed.searchParams.get('fid') || undefined;
      const filePath = parsed.searchParams.get('path') || undefined;
      const itemId = parsed.searchParams.get('id') || undefined;
      const variant = parsed.searchParams.get('variant') === 'thumb' ? 'thumb' : 'original';

      const stored = this.drives.get(driveId);
      if (!stored) throw new Error('网盘会话不存在');

      // Fast-path Channel 1: upstream thumbnail
      if (variant === 'thumb' && itemId) {
        const upThumb = stored.thumbUrlMap.get(itemId);
        if (upThumb) {
          try {
            const thumbHeaders: Record<string, string> = {};
            if (stored.account.provider === 'quark') {
              thumbHeaders['User-Agent'] = QUARK_PC_UA;
              thumbHeaders.Referer = 'https://pan.quark.cn/';
              thumbHeaders.Origin = 'https://pan.quark.cn';
              if (stored.cookie) thumbHeaders.Cookie = stored.cookie;
            } else if (stored.account.provider === 'baidu') {
              thumbHeaders['User-Agent'] = 'pan.baidu.com';
              if (stored.cookie) thumbHeaders.Cookie = stored.cookie;
            }
            const r = await this.throttle.schedule(() =>
              CapacitorHttp.request({ url: upThumb, method: 'GET', headers: thumbHeaders, responseType: 'blob' })
            );
            if (r.status >= 200 && r.status < 300 && typeof r.data === 'string' && r.data.length > 0) {
              const ct = r.headers?.['content-type'] || r.headers?.['Content-Type'] || 'image/jpeg';
              const { url, bytes } = base64ToBlobUrl(r.data, ct);
              this.throttle.put(uri, url, bytes);
              return url;
            }
          } catch {
            // Fall through to lossless original
          }
        }
      }

      // Channel 2: Lossless original image via native URLSession/OkHttp
      let targetUrl = '';
      const headers: Record<string, string> = {};

      if (stored.account.provider === 'quark' && fid) {
        const dlMeta = await this.quarkJson<{ data?: Array<{ download_url?: string }> }>(
          stored,
          'https://drive-pc.quark.cn/1/clouddrive/file/download?pr=ucpro&fr=pc&uc_param_str=',
          'POST',
          { fids: [fid] }
        );
        targetUrl = dlMeta.data?.[0]?.download_url ?? '';
        headers['User-Agent'] = QUARK_PC_UA;
        headers.Referer = 'https://pan.quark.cn/';
        headers.Origin = 'https://pan.quark.cn';
        headers.Cookie = stored.cookie ?? '';
      } else if (stored.account.provider === 'baidu' && fid) {
        if (stored.accessToken) {
          const metaResp = await this.throttle.schedule(() =>
            CapacitorHttp.request({
              url: `https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=[${encodeURIComponent(fid)}]&dlink=1&access_token=${encodeURIComponent(stored.accessToken!)}`,
              method: 'GET',
              headers: { 'User-Agent': 'pan.baidu.com' },
            })
          );
          const metaJson = (typeof metaResp.data === 'string' ? JSON.parse(metaResp.data) : metaResp.data) as {
            list?: Array<{ dlink?: string }>;
          };
          const dlink = metaJson.list?.[0]?.dlink;
          if (dlink) {
            targetUrl = `${dlink}&access_token=${encodeURIComponent(stored.accessToken)}`;
            headers['User-Agent'] = 'pan.baidu.com';
          }
        } else if (stored.cookie && filePath) {
          targetUrl = `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&app_id=250528&path=${encodeURIComponent(filePath)}`;
          headers['User-Agent'] = 'netdisk;P2SP;3.0.0.8';
          headers.Referer = 'https://pan.baidu.com/disk/main';
          headers.Cookie = stored.cookie;
        }
      } else if (stored.account.provider === 'gdrive' && fid && stored.accessToken) {
        targetUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?alt=media&supportsAllDrives=true`;
        headers.Authorization = `Bearer ${stored.accessToken}`;
      } else if (stored.account.provider === 'alist' && stored.baseUrl && filePath) {
        const metaResp = await this.throttle.schedule(() =>
          CapacitorHttp.request({
            url: `${stored.baseUrl}/api/fs/get`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
            },
            data: { path: filePath, password: '' },
          })
        );
        const meta = (typeof metaResp.data === 'string' ? JSON.parse(metaResp.data) : metaResp.data) as {
          data?: { raw_url?: string };
        };
        const raw = meta.data?.raw_url ?? '';
        targetUrl = raw.startsWith('http') ? raw : new URL(raw, stored.baseUrl).toString();
      } else if (stored.account.provider === 'webdav' && stored.baseUrl && filePath) {
        targetUrl = buildWebdavUrl(stored.baseUrl, filePath);
        if (stored.username || stored.password) {
          headers.Authorization = `Basic ${btoa(`${stored.username ?? ''}:${stored.password ?? ''}`)}`;
        }
      }

      if (!targetUrl) throw new Error('未能解析图片下载地址');

      const imgResp = await this.throttle.schedule(() =>
        CapacitorHttp.request({
          url: targetUrl,
          method: 'GET',
          headers,
          responseType: 'blob',
          connectTimeout: 15000,
          readTimeout: 25000,
        })
      );
      if (imgResp.status < 200 || imgResp.status >= 300 || typeof imgResp.data !== 'string') {
        throw new Error(`图片拉取失败 (HTTP ${imgResp.status})`);
      }
      const ct = imgResp.headers?.['content-type'] || imgResp.headers?.['Content-Type'] || 'image/jpeg';
      const { url, bytes } = base64ToBlobUrl(imgResp.data, ct);
      this.throttle.put(uri, url, bytes);
      return url;
    })();

    this.throttle.setInFlight(uri, task);
    return task;
  }
}

export const nativeDriveEngine = new NativePhoneDriveEngine();
