import { CapacitorCookies, CapacitorHttp, type HttpResponse } from '@capacitor/core';
import QRCode from 'qrcode';
import type {
  AuthorFolder,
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
import { createInitialDemoAuthors } from '../utils/demoLibrary';
import {
  AntiRiskControlQueue,
  IMAGE_EXT_REGEX,
  buildWebdavTargetUrl,
  encodeBasicAuthHeader,
  encodeUtf8Base64Url,
  parseWebdavXmlEntries,
} from '../utils/driveCore';

const NATIVE_DRIVES_STORAGE_KEY = 'mangacloud_phone_drives_v1';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface StoredNativeDrive {
  account: DriveAccount;
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
  thumbUrlMap?: Map<string, string>;
  demoAuthors?: AuthorFolder[];
  demoTrash?: MangaImageItem[];
}

interface PersistedNativeDrive {
  account: DriveAccount;
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
}

interface NativeQrSession {
  qrId: string;
  provider: DriveProvider;
  createdAt: number;
  expiresAt: number;
  upstreamToken?: string;
  upstreamSign?: string;
  rootPath: string;
  status: 'pending' | 'fallback_needed';
}

interface CachedBlobEntry {
  blobUrl: string;
  sizeBytes: number;
  lastUsed: number;
}

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getHeaderCaseInsensitive(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return '';
}

function parseJsonSafe<T>(data: unknown): T {
  if (typeof data === 'string') {
    return JSON.parse(data) as T;
  }
  return data as T;
}

function base64ToUint8Array(raw: string): Uint8Array<ArrayBuffer> {
  const cleaned = raw.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const bin = atob(cleaned);
  const buffer = new ArrayBuffer(bin.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function inferMimeFromUrl(rawUrl: string, fallback = 'image/jpeg'): string {
  const clean = rawUrl.split('?')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  if (clean.endsWith('.avif')) return 'image/avif';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  if (clean.endsWith('.bmp')) return 'image/bmp';
  return fallback;
}

class NativeMobileEngine extends AntiRiskControlQueue {
  private blobCache = new Map<string, CachedBlobEntry>();
  private cacheBytes = 0;
  private readonly maxCacheBytes = 72 * 1024 * 1024;
  private readonly maxEntries = 90;

  getBlobFromCache(key: string): string | null {
    const hit = this.blobCache.get(key);
    if (!hit) return null;
    hit.lastUsed = Date.now();
    this.blobCache.delete(key);
    this.blobCache.set(key, hit);
    return hit.blobUrl;
  }

  putBlobInCache(key: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): string {
    const blob = new Blob([bytes], { type: contentType });
    const blobUrl = URL.createObjectURL(blob);

    if (bytes.byteLength > 14 * 1024 * 1024) {
      return blobUrl;
    }

    const existing = this.blobCache.get(key);
    if (existing) {
      this.cacheBytes -= existing.sizeBytes;
      URL.revokeObjectURL(existing.blobUrl);
      this.blobCache.delete(key);
    }

    this.blobCache.set(key, {
      blobUrl,
      sizeBytes: bytes.byteLength,
      lastUsed: Date.now(),
    });
    this.cacheBytes += bytes.byteLength;

    while (this.cacheBytes > this.maxCacheBytes || this.blobCache.size > this.maxEntries) {
      const oldestKey = this.blobCache.keys().next().value;
      if (!oldestKey) break;
      const old = this.blobCache.get(oldestKey);
      if (old) {
        this.cacheBytes -= old.sizeBytes;
        URL.revokeObjectURL(old.blobUrl);
      }
      this.blobCache.delete(oldestKey);
    }

    return blobUrl;
  }

  clearCache() {
    for (const entry of this.blobCache.values()) {
      URL.revokeObjectURL(entry.blobUrl);
    }
    this.blobCache.clear();
    this.cacheBytes = 0;
  }

  getTelemetry(): EngineTelemetry {
    return this.buildTelemetry(this.cacheBytes, this.blobCache.size, this.maxCacheBytes);
  }
}

export class NativePhoneDriveHub {
  private drives = new Map<string, StoredNativeDrive>();
  private qrSessions = new Map<string, NativeQrSession>();
  private engine = new NativeMobileEngine();
  private inFlightImages = new Map<string, Promise<string>>();
  private initialized = false;

  private ensureInit() {
    if (this.initialized) return;
    this.initialized = true;

    try {
      const raw = localStorage.getItem(NATIVE_DRIVES_STORAGE_KEY);
      if (raw) {
        const list = JSON.parse(raw) as PersistedNativeDrive[];
        if (Array.isArray(list)) {
          for (const rec of list) {
            if (rec?.account?.id) {
              this.drives.set(rec.account.id, {
                ...rec,
                thumbUrlMap: new Map(),
              });
            }
          }
        }
      }
    } catch {
      // Ignore corrupt localStorage entries
    }

    const demoId = 'drive_demo_cloud';
    if (!this.drives.has(demoId)) {
      this.drives.set(demoId, {
        account: {
          id: demoId,
          provider: 'demo',
          name: '漫境示例云库',
          accountLabel: '内置演示 · 零服务器纯手机体验',
          rootPath: '/漫画书库',
          connectedAt: new Date().toISOString(),
          isDemo: true,
          quotaUsedLabel: '零手机存储占用 · 即刻体验',
        },
        demoAuthors: createInitialDemoAuthors(demoId),
        demoTrash: [],
      });
    }
  }

  private persistSavedDrives() {
    const records: PersistedNativeDrive[] = [];
    for (const entry of this.drives.values()) {
      if (entry.account.isDemo) continue;
      records.push({
        account: entry.account,
        cookie: entry.cookie,
        accessToken: entry.accessToken,
        baseUrl: entry.baseUrl,
        username: entry.username,
        password: entry.password,
        rootFolderId: entry.rootFolderId,
      });
    }
    try {
      localStorage.setItem(NATIVE_DRIVES_STORAGE_KEY, JSON.stringify(records));
    } catch {
      // Ignore storage quota errors
    }
  }

  private listDriveAccounts(): DriveAccount[] {
    this.ensureInit();
    const accounts = Array.from(this.drives.values()).map((d) => d.account);
    // Show user-connected real drives before built-in demo
    return accounts.sort((a, b) => Number(Boolean(a.isDemo)) - Number(Boolean(b.isDemo)));
  }

  initSession(): { drives: DriveAccount[] } {
    return { drives: this.listDriveAccounts() };
  }

  fetchDrives(): { drives: DriveAccount[]; telemetry: EngineTelemetry } {
    return { drives: this.listDriveAccounts(), telemetry: this.engine.getTelemetry() };
  }

  updateEngineProfile(profile: ProtectionProfile): { telemetry: EngineTelemetry } {
    this.engine.setProfile(profile);
    return { telemetry: this.engine.getTelemetry() };
  }

  clearEngineCache(): { telemetry: EngineTelemetry } {
    this.engine.clearCache();
    return { telemetry: this.engine.getTelemetry() };
  }

  clearAllSavedCredentials(): { drives: DriveAccount[]; telemetry: EngineTelemetry } {
    this.ensureInit();
    for (const [id, entry] of Array.from(this.drives.entries())) {
      if (!entry.account.isDemo) {
        this.drives.delete(id);
      }
    }
    try {
      localStorage.removeItem(NATIVE_DRIVES_STORAGE_KEY);
    } catch {
      // Ignore
    }
    this.engine.clearCache();
    return this.fetchDrives();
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

  private makeImageUri(
    driveId: string,
    opts: { fid?: string; path?: string; id?: string; variant: 'thumb' | 'original' }
  ): string {
    const q = new URLSearchParams({ driveId, variant: opts.variant });
    if (opts.fid) q.set('fid', opts.fid);
    if (opts.path) q.set('path', opts.path);
    if (opts.id) q.set('id', opts.id);
    return `mcimg://proxy?${q.toString()}`;
  }

  private async nativeReq(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    data?: unknown;
    responseType?: 'json' | 'text' | 'arraybuffer';
  }): Promise<HttpResponse> {
    return CapacitorHttp.request({
      url: options.url,
      method: options.method || 'GET',
      headers: options.headers,
      data: options.data,
      responseType: options.responseType ?? 'text',
      connectTimeout: 10000,
      readTimeout: 20000,
    });
  }

  // -------------------------------------------------------------------------
  // QR Login directly from Phone (Quark / Baidu)
  // -------------------------------------------------------------------------
  async initQrLogin(provider: DriveProvider, rootPath: string): Promise<QrInitResponse> {
    this.ensureInit();
    const qrId = randomUuid().replace(/-/g, '').slice(0, 24);
    const expiresInSec = 180;

    if (provider === 'quark') {
      try {
        const initUrl = `https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=${randomUuid()}`;
        const resp = await this.nativeReq({
          url: initUrl,
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.quark.cn/' },
          responseType: 'json',
        });
        if (resp.status >= 200 && resp.status < 300) {
          const json = parseJsonSafe<{ data?: { members?: { token?: string } } }>(resp.data);
          const qToken = json?.data?.members?.token;
          if (qToken) {
            const scanUrl = `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(qToken)}&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`;
            const qrDataUrl = await QRCode.toDataURL(scanUrl, {
              width: 280,
              margin: 2,
              color: { dark: '#111111', light: '#FFFFFF' },
            });
            this.qrSessions.set(qrId, {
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
              status: 'pending',
              expiresInSec,
              message: '请使用「夸克 App」扫一扫此二维码登录（凭证仅存于本机）',
            };
          }
        }
      } catch {
        // Fall through
      }
    }

    if (provider === 'baidu') {
      try {
        const initUrl = `https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=${randomUuid()}&apiver=v3&tt=${Date.now()}`;
        const resp = await this.nativeReq({
          url: initUrl,
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.baidu.com/' },
          responseType: 'json',
        });
        if (resp.status >= 200 && resp.status < 300) {
          const json = parseJsonSafe<{ sign?: string }>(resp.data);
          if (json?.sign) {
            const scanUrl = `https://passport.baidu.com/v3/login/api/auth/?tpl=netdisk&sign=${encodeURIComponent(json.sign)}`;
            const qrDataUrl = await QRCode.toDataURL(scanUrl, {
              width: 280,
              margin: 2,
              color: { dark: '#111111', light: '#FFFFFF' },
            });
            this.qrSessions.set(qrId, {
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
              status: 'pending',
              expiresInSec,
              message: '请使用「百度网盘 App」扫描二维码确认登录（凭证仅存于本机）',
            };
          }
        }
      } catch {
        // Fall through
      }
    }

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
    this.qrSessions.set(qrId, {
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
      status: 'fallback_needed',
      expiresInSec,
      message: '扫码接口受限，推荐切换到「Cookie / Token 直连」或通过「AList / WebDAV」挂载。',
    };
  }

  async pollQrLogin(qrId: string): Promise<QrPollResponse> {
    this.ensureInit();
    const qr = this.qrSessions.get(qrId);
    if (!qr) return { status: 'expired', message: '二维码会话不存在，请刷新重试' };
    if (Date.now() > qr.expiresAt) {
      this.qrSessions.delete(qrId);
      return { status: 'expired', message: '二维码已过期，请点击刷新' };
    }
    if (qr.status === 'fallback_needed') {
      return { status: 'fallback_needed', message: '请使用 Cookie / Token 或 AList / WebDAV 连接' };
    }

    if (qr.provider === 'quark' && qr.upstreamToken) {
      try {
        const pollUrl = `https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=532&v=1.2&token=${encodeURIComponent(qr.upstreamToken)}&request_id=${randomUuid()}`;
        const resp = await this.nativeReq({
          url: pollUrl,
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.quark.cn/' },
          responseType: 'json',
        });
        if (resp.status >= 200 && resp.status < 300) {
          const json = parseJsonSafe<{ status?: number; data?: { members?: { service_ticket?: string } } }>(
            resp.data
          );
          const ticket = json?.data?.members?.service_ticket;
          if (json?.status === 2000000 && ticket) {
            const exchangeUrl = `https://pan.quark.cn/account/info?st=${encodeURIComponent(ticket)}&lw=scan`;
            const exResp = await this.nativeReq({
              url: exchangeUrl,
              headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.quark.cn/' },
              responseType: 'json',
            });

            const cookieMap = new Map<string, string>();
            const rawSetCookie = getHeaderCaseInsensitive(exResp.headers, 'set-cookie');
            if (rawSetCookie) {
              for (const part of rawSetCookie.split(/,(?=[^ ;]+=)/)) {
                const kv = part.split(';')[0].trim();
                const eqIdx = kv.indexOf('=');
                if (eqIdx > 0) cookieMap.set(kv.slice(0, eqIdx), kv.slice(eqIdx + 1));
              }
            }
            try {
              const jar = await CapacitorCookies.getCookies({ url: 'https://pan.quark.cn' });
              for (const [k, v] of Object.entries(jar || {})) {
                if (k && v) cookieMap.set(k, v);
              }
            } catch {
              // Ignore
            }

            const cookieHeader = Array.from(cookieMap.entries())
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
            if (cookieHeader) {
              const { drive } = this.connectDriveManual({
                provider: 'quark',
                name: '夸克网盘（本机扫码）',
                rootPath: qr.rootPath,
                cookie: cookieHeader,
              });
              this.qrSessions.delete(qrId);
              return { status: 'confirmed', message: '夸克网盘登录成功（手机直连）', drive };
            }
          }
          if (json?.status === 50004002) {
            return { status: 'expired', message: '二维码已过期，请刷新' };
          }
          return { status: 'pending', message: '等待手机夸克 App 扫描确认…' };
        }
      } catch {
        return { status: 'fallback_needed', message: '扫码状态轮询受限，建议改用 Cookie 直连' };
      }
    }

    if (qr.provider === 'baidu' && qr.upstreamSign) {
      try {
        const pollUrl = `https://passport.baidu.com/channel/unicast?channel_id=${encodeURIComponent(qr.upstreamSign)}&tpl=netdisk&apiver=v3&tt=${Date.now()}`;
        const resp = await this.nativeReq({
          url: pollUrl,
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.baidu.com/' },
          responseType: 'text',
        });
        if (resp.status >= 200 && resp.status < 300) {
          const text = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
          const cleanJson = text.replace(/^[^(]*\(/, '').replace(/\);?\s*$/, '');
          const outer = parseJsonSafe<{ errno?: number; channel_v?: string }>(cleanJson);
          if (outer.channel_v) {
            const inner = parseJsonSafe<{ status?: number; v?: string }>(outer.channel_v);
            if (inner.status === 0 && inner.v) {
              const authUrl = `https://passport.baidu.com/v3/login/api/auth/?return_type=3&tpl=netdisk&u=${encodeURIComponent('https://pan.baidu.com/disk/main')}&bdusstoken=${encodeURIComponent(inner.v)}`;
              await this.nativeReq({
                url: authUrl,
                headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://pan.baidu.com/' },
              });
              const jar = await CapacitorCookies.getCookies({ url: 'https://pan.baidu.com' }).catch(() => ({}));
              const cookieHeader = Object.entries(jar || {})
                .map(([k, v]) => `${k}=${v}`)
                .join('; ');
              const { drive } = this.connectDriveManual({
                provider: 'baidu',
                name: '百度网盘（本机扫码）',
                rootPath: qr.rootPath,
                cookie: cookieHeader || `BDUSS=${inner.v}`,
              });
              this.qrSessions.delete(qrId);
              return { status: 'confirmed', message: '百度网盘登录成功（手机直连）', drive };
            }
          }
          return { status: 'pending', message: '等待百度网盘 App 扫描确认…' };
        }
      } catch {
        return { status: 'fallback_needed', message: '扫码状态轮询受限，建议改用 Cookie 或 Token 直连' };
      }
    }

    return { status: 'pending', message: '等待手机扫描确认…' };
  }

  // -------------------------------------------------------------------------
  // Connect / Disconnect Cloud Drive Locally on Phone
  // -------------------------------------------------------------------------
  connectDriveManual(payload: {
    provider: DriveProvider;
    name: string;
    rootPath: string;
    cookie?: string;
    accessToken?: string;
    baseUrl?: string;
    username?: string;
    password?: string;
    rootFolderId?: string;
  }): { drive: DriveAccount } {
    this.ensureInit();
    const provider = payload.provider;
    const baseUrl = payload.baseUrl?.trim().replace(/\/+$/, '');

    if ((provider === 'alist' || provider === 'webdav') && !baseUrl) {
      throw new Error('请填写服务器地址（例如 https://your-alist.example.com）');
    }
    if (baseUrl) {
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        throw new Error('无效的服务器地址格式');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 HTTP 或 HTTPS 地址');
      }
    }
    if (provider === 'quark' && !payload.cookie?.trim()) {
      throw new Error('请填写夸克网盘 Cookie 或使用扫码登录');
    }
    if (provider === 'baidu' && !payload.cookie?.trim() && !payload.accessToken?.trim()) {
      throw new Error('请填写百度网盘 Access Token 或 Cookie');
    }
    if (provider === 'gdrive' && !payload.accessToken?.trim()) {
      throw new Error('请填写 Google Drive Access Token，或填写 AList 地址桥接挂载');
    }

    const id = `drive_${provider}_${randomUuid().slice(0, 10)}`;
    const accountLabel =
      provider === 'alist' || provider === 'webdav'
        ? `${new URL(baseUrl!).hostname} · 手机直连`
        : provider === 'quark'
          ? '本机直连 · 夸克 Cookie'
          : provider === 'baidu'
            ? payload.accessToken
              ? '本机直连 · OpenAPI Token'
              : '本机直连 · 百度 Cookie'
            : provider === 'gdrive'
              ? '本机直连 · Drive v3'
              : '本机直连挂载';

    const account: DriveAccount = {
      id,
      provider,
      name: payload.name.trim() || this.defaultProviderTitle(provider),
      accountLabel,
      rootPath: payload.rootPath.trim() || '/',
      connectedAt: new Date().toISOString(),
    };

    this.drives.set(id, {
      account,
      cookie: payload.cookie?.trim(),
      accessToken: payload.accessToken?.trim(),
      baseUrl,
      username: payload.username?.trim(),
      password: payload.password,
      rootFolderId: payload.rootFolderId?.trim() || '0',
      thumbUrlMap: new Map(),
    });
    this.persistSavedDrives();

    return { drive: account };
  }

  disconnectDrive(driveId: string) {
    this.ensureInit();
    const entry = this.drives.get(driveId);
    if (!entry || entry.account.isDemo) {
      throw new Error('无法移除内置示例书库或网盘不存在');
    }
    this.drives.delete(driveId);
    this.persistSavedDrives();
  }

  // -------------------------------------------------------------------------
  // Library Listing directly via CapacitorHttp
  // -------------------------------------------------------------------------
  async fetchLibrary(driveId: string): Promise<{ authors: AuthorFolder[]; telemetry: EngineTelemetry }> {
    this.ensureInit();
    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('未找到对应的网盘连接');

    let authors: AuthorFolder[];
    switch (stored.account.provider) {
      case 'demo':
        authors = stored.demoAuthors ?? [];
        break;
      case 'quark':
        authors = await this.listQuarkLibrary(stored);
        break;
      case 'baidu':
        authors = await this.listBaiduLibrary(stored);
        break;
      case 'gdrive':
        authors = await this.listGoogleDriveLibrary(stored);
        break;
      case 'alist':
        authors = await this.listAlistLibrary(stored);
        break;
      case 'webdav':
        authors = await this.listWebdavLibrary(stored);
        break;
      default:
        throw new Error('该网盘请优先通过 AList / WebDAV 协议填写挂载地址');
    }

    return { authors, telemetry: this.engine.getTelemetry() };
  }

  // --- Quark ---
  private async quarkRequest<T>(
    stored: StoredNativeDrive,
    url: string,
    opts?: { method?: string; headers?: Record<string, string>; data?: unknown }
  ): Promise<T> {
    return this.engine.schedule(async () => {
      const resp = await this.nativeReq({
        url,
        method: opts?.method || 'GET',
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://pan.quark.cn/',
          Cookie: stored.cookie ?? '',
          ...(opts?.headers ?? {}),
        },
        data: opts?.data,
        responseType: 'json',
      });
      if (resp.status === 429 || resp.status === 403) {
        this.engine.triggerBackoff(10);
        throw new Error('夸克网盘触发限流保护，已自动进入冷却退避');
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`夸克网盘请求失败 (HTTP ${resp.status})`);
      }
      return parseJsonSafe<T>(resp.data);
    });
  }

  private async listQuarkDir(stored: StoredNativeDrive, pdirFid: string) {
    const url = `https://drive-pc.quark.cn/1/clouddrive/file/sort?pr=ucpro&fr=pc&pdir_fid=${encodeURIComponent(pdirFid)}&_page=1&_size=200&_fetch_total=1&_sort=file_type:asc,updated_at:desc`;
    const data = await this.quarkRequest<{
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
      throw new Error(data.message || '夸克 Cookie 可能已失效，请重新登录');
    }
    return data.data?.list ?? [];
  }

  private async listQuarkLibrary(stored: StoredNativeDrive): Promise<AuthorFolder[]> {
    const rootFid = stored.rootFolderId || '0';
    const rootItems = await this.listQuarkDir(stored, rootFid);
    const authorDirs = rootItems.filter((item) => item.dir);
    const authors: AuthorFolder[] = [];

    const mapQuarkItems = (
      files: Awaited<ReturnType<typeof this.listQuarkDir>>,
      authorId: string,
      authorName: string,
      yearLabel: string,
      basePath: string
    ) =>
      sortMangaImages(
        files
          .filter((f) => !f.dir && IMAGE_EXT_REGEX.test(f.file_name))
          .map((f) => {
            const parsed = parseDatePrefix(f.file_name, yearLabel === '精选合集' ? undefined : yearLabel);
            const itemId = `${stored.account.id}_${f.fid}`;
            const upstreamThumb = f.big_thumbnail || f.preview_url;
            if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, upstreamThumb);
            }
            const origUrl = this.makeImageUri(stored.account.id, { fid: f.fid, variant: 'original' });
            const thumbUrl = upstreamThumb
              ? this.makeImageUri(stored.account.id, { fid: f.fid, id: itemId, variant: 'thumb' })
              : origUrl;
            return {
              id: itemId,
              driveId: stored.account.id,
              provider: 'quark' as const,
              authorId,
              authorName,
              year: yearLabel,
              fileName: f.file_name,
              fullPath: `${basePath}/${f.file_name}`,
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

    for (const authorDir of authorDirs.slice(0, 30)) {
      const subItems = await this.listQuarkDir(stored, authorDir.fid);
      const yearDirs = subItems.filter((i) => i.dir);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.listQuarkDir(stored, yDir.fid);
        const images = mapQuarkItems(
          files,
          authorDir.fid,
          authorDir.file_name,
          yDir.file_name,
          `${stored.account.rootPath}/${authorDir.file_name}/${yDir.file_name}`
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

      const loose = mapQuarkItems(
        subItems,
        authorDir.fid,
        authorDir.file_name,
        '精选合集',
        `${stored.account.rootPath}/${authorDir.file_name}`
      );
      if (loose.length > 0) {
        years.push({
          year: '精选合集',
          path: `${stored.account.rootPath}/${authorDir.file_name}`,
          folderId: `${authorDir.fid}::__loose__`,
          imageCount: loose.length,
          latestDate: loose[0]?.datePrefix ?? null,
          coverUrl: loose[0]?.thumbUrl ?? '',
          images: loose,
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

  // --- Baidu ---
  private async listBaiduDir(stored: StoredNativeDrive, dirPath: string) {
    const encodedDir = encodeURIComponent(dirPath);
    const url = stored.accessToken
      ? `https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=${encodedDir}&order=name&limit=500&access_token=${encodeURIComponent(stored.accessToken)}`
      : `https://pan.baidu.com/api/list?dir=${encodedDir}&order=name&num=500&web=1`;

    return this.engine.schedule(async () => {
      const resp = await this.nativeReq({
        url,
        headers: {
          'User-Agent': 'pan.baidu.com',
          Referer: 'https://pan.baidu.com/disk/main',
          ...(stored.cookie ? { Cookie: stored.cookie } : {}),
        },
        responseType: 'json',
      });
      if (resp.status === 429 || resp.status === 403) {
        this.engine.triggerBackoff(12);
        throw new Error('百度网盘触发频率限制，已自动启用退避冷却');
      }
      const data = parseJsonSafe<{
        errno?: number;
        list?: Array<{
          fs_id: number;
          path: string;
          server_filename: string;
          isdir: number;
          size?: number;
          thumbs?: { url3?: string; url2?: string };
        }>;
      }>(resp.data);
      if (data.errno && data.errno !== 0) {
        throw new Error(`百度网盘返回错误码 ${data.errno}，请检查 Token/Cookie 或根目录路径`);
      }
      return data.list ?? [];
    });
  }

  private async listBaiduLibrary(stored: StoredNativeDrive): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/漫画';
    const rootItems = await this.listBaiduDir(stored, rootPath);
    const authorDirs = rootItems.filter((i) => i.isdir === 1);
    const authors: AuthorFolder[] = [];

    const mapBaiduFiles = (
      files: Awaited<ReturnType<typeof this.listBaiduDir>>,
      authorId: string,
      authorName: string,
      yearLabel: string
    ) =>
      sortMangaImages(
        files
          .filter((f) => f.isdir === 0 && IMAGE_EXT_REGEX.test(f.server_filename))
          .map((f) => {
            const parsed = parseDatePrefix(f.server_filename, yearLabel === '精选合集' ? undefined : yearLabel);
            const itemId = `${stored.account.id}_${f.fs_id}`;
            const upstreamThumb = f.thumbs?.url3 || f.thumbs?.url2;
            if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, upstreamThumb);
            }
            const origUrl = this.makeImageUri(stored.account.id, {
              path: f.path,
              fid: String(f.fs_id),
              variant: 'original',
            });
            const thumbUrl = upstreamThumb
              ? this.makeImageUri(stored.account.id, {
                  path: f.path,
                  fid: String(f.fs_id),
                  id: itemId,
                  variant: 'thumb',
                })
              : origUrl;
            return {
              id: itemId,
              driveId: stored.account.id,
              provider: 'baidu' as const,
              authorId,
              authorName,
              year: yearLabel,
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

    for (const authorDir of authorDirs.slice(0, 30)) {
      const subItems = await this.listBaiduDir(stored, authorDir.path);
      const yearDirs = subItems.filter((i) => i.isdir === 1);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.listBaiduDir(stored, yDir.path);
        const images = mapBaiduFiles(
          files,
          String(authorDir.fs_id),
          authorDir.server_filename,
          yDir.server_filename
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

      const loose = mapBaiduFiles(subItems, String(authorDir.fs_id), authorDir.server_filename, '精选合集');
      if (loose.length > 0) {
        years.push({
          year: '精选合集',
          path: authorDir.path,
          folderId: `${authorDir.fs_id}::__loose__`,
          imageCount: loose.length,
          latestDate: loose[0]?.datePrefix ?? null,
          coverUrl: loose[0]?.thumbUrl ?? '',
          images: loose,
        });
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

  // --- Google Drive ---
  private async listGoogleDriveDir(stored: StoredNativeDrive, folderId: string) {
    if (!stored.accessToken) throw new Error('缺少 Google Drive Access Token');
    const cleanId = folderId.trim() || 'root';
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) throw new Error('无效的 Google Drive 文件夹 ID 格式');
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
    return this.engine.schedule(async () => {
      const resp = await this.nativeReq({
        url,
        headers: { Authorization: `Bearer ${stored.accessToken}` },
        responseType: 'json',
      });
      if (resp.status === 401) throw new Error('Google Drive Access Token 已过期或无效');
      if (resp.status === 429 || resp.status === 403) {
        this.engine.triggerBackoff(8);
        throw new Error('Google Drive 触发频率限制，已自动进入冷却退避');
      }
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`Google Drive 目录读取失败 (HTTP ${resp.status})`);
      }
      const json = parseJsonSafe<{
        files?: Array<{
          id: string;
          name: string;
          mimeType: string;
          size?: string;
          thumbnailLink?: string;
          imageMediaMetadata?: { width?: number; height?: number };
        }>;
      }>(resp.data);
      return json.files ?? [];
    });
  }

  private async listGoogleDriveLibrary(stored: StoredNativeDrive): Promise<AuthorFolder[]> {
    const FOLDER_MIME = 'application/vnd.google-apps.folder';
    const rootId = stored.rootFolderId && stored.rootFolderId !== '0' ? stored.rootFolderId : 'root';
    const rootItems = await this.listGoogleDriveDir(stored, rootId);
    const authorDirs = rootItems.filter((i) => i.mimeType === FOLDER_MIME);
    const authors: AuthorFolder[] = [];

    const mapGDriveFiles = (
      files: Awaited<ReturnType<typeof this.listGoogleDriveDir>>,
      authorId: string,
      authorName: string,
      yearLabel: string,
      basePath: string
    ) =>
      sortMangaImages(
        files
          .filter((f) => f.mimeType !== FOLDER_MIME && IMAGE_EXT_REGEX.test(f.name))
          .map((f) => {
            const parsed = parseDatePrefix(f.name, yearLabel === '精选合集' ? undefined : yearLabel);
            const itemId = `${stored.account.id}_${f.id}`;
            const upstreamThumb = f.thumbnailLink ? f.thumbnailLink.replace(/=s\d+$/, '=s480') : undefined;
            if (upstreamThumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, upstreamThumb);
            }
            const origUrl = this.makeImageUri(stored.account.id, { fid: f.id, variant: 'original' });
            const thumbUrl = upstreamThumb
              ? this.makeImageUri(stored.account.id, { fid: f.id, id: itemId, variant: 'thumb' })
              : origUrl;
            return {
              id: itemId,
              driveId: stored.account.id,
              provider: 'gdrive' as const,
              authorId,
              authorName,
              year: yearLabel,
              fileName: f.name,
              fullPath: `${basePath}/${f.name}`,
              datePrefix: parsed.dateLabel,
              sortTimestamp: parsed.timestamp,
              sizeBytes: Number(f.size ?? 0),
              width: f.imageMediaMetadata?.width ?? 1200,
              height: f.imageMediaMetadata?.height ?? 1600,
              imageUrl: origUrl,
              thumbUrl,
              remoteFid: f.id,
            };
          }),
        'date_desc'
      );

    for (const authorDir of authorDirs.slice(0, 35)) {
      const subItems = await this.listGoogleDriveDir(stored, authorDir.id);
      const yearDirs = subItems.filter((i) => i.mimeType === FOLDER_MIME);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.listGoogleDriveDir(stored, yDir.id);
        const images = mapGDriveFiles(
          files,
          authorDir.id,
          authorDir.name,
          yDir.name,
          `${stored.account.rootPath}/${authorDir.name}/${yDir.name}`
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

      const loose = mapGDriveFiles(
        subItems,
        authorDir.id,
        authorDir.name,
        '精选合集',
        `${stored.account.rootPath}/${authorDir.name}`
      );
      if (loose.length > 0) {
        years.push({
          year: '精选合集',
          path: `${stored.account.rootPath}/${authorDir.name}`,
          folderId: `${authorDir.id}::__loose__`,
          imageCount: loose.length,
          latestDate: loose[0]?.datePrefix ?? null,
          coverUrl: loose[0]?.thumbUrl ?? '',
          images: loose,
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

  // --- AList / OpenList ---
  private async alistListDir(stored: StoredNativeDrive, targetPath: string) {
    if (!stored.baseUrl) throw new Error('缺少 AList 服务器地址');
    const url = `${stored.baseUrl}/api/fs/list`;
    return this.engine.schedule(async () => {
      const resp = await this.nativeReq({
        url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
        },
        data: { path: targetPath, page: 1, per_page: 500, refresh: false },
        responseType: 'json',
      });
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`AList 接口返回 HTTP ${resp.status}`);
      }
      const json = parseJsonSafe<{
        code: number;
        message: string;
        data?: { content?: Array<{ name: string; size: number; is_dir: boolean; thumb?: string }> };
      }>(resp.data);
      if (json.code !== 200) throw new Error(json.message || 'AList 列表读取失败');
      return json.data?.content ?? [];
    });
  }

  private async listAlistLibrary(stored: StoredNativeDrive): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/';
    const rootItems = await this.alistListDir(stored, rootPath);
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
            const parsed = parseDatePrefix(f.name, yearLabel === '精选合集' ? undefined : yearLabel);
            const itemId = `${stored.account.id}_${encodeUtf8Base64Url(fullPath)}`;
            if (f.thumb && stored.thumbUrlMap && stored.thumbUrlMap.size < 5000) {
              stored.thumbUrlMap.set(itemId, f.thumb);
            }
            const origUrl = this.makeImageUri(stored.account.id, { path: fullPath, variant: 'original' });
            const thumbUrl = f.thumb
              ? this.makeImageUri(stored.account.id, { path: fullPath, id: itemId, variant: 'thumb' })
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
      const subItems = await this.alistListDir(stored, authorPath);
      const yearDirs = subItems.filter((i) => i.is_dir);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const yearPath = `${authorPath}/${yDir.name}`;
        const files = await this.alistListDir(stored, yearPath);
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

      const loose = mapAlistImages(authorPath, authorPath, authorDir.name, '精选合集', subItems);
      if (loose.length > 0) {
        years.push({
          year: '精选合集',
          path: authorPath,
          folderId: `${authorPath}::__loose__`,
          imageCount: loose.length,
          latestDate: loose[0]?.datePrefix ?? null,
          coverUrl: loose[0]?.thumbUrl ?? '',
          images: loose,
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

  // --- WebDAV ---
  private async webdavPropfind(stored: StoredNativeDrive, relPath: string) {
    if (!stored.baseUrl) throw new Error('缺少 WebDAV 服务器地址');
    const targetUrl = buildWebdavTargetUrl(stored.baseUrl, relPath);
    const propfindUrl = targetUrl.endsWith('/') ? targetUrl : `${targetUrl}/`;
    const authHeader = encodeBasicAuthHeader(stored.username, stored.password);

    return this.engine.schedule(async () => {
      const resp = await this.nativeReq({
        url: propfindUrl,
        method: 'PROPFIND',
        headers: {
          Depth: '1',
          ...(authHeader ? { Authorization: authHeader } : {}),
        },
        responseType: 'text',
      });
      if (resp.status !== 207 && (resp.status < 200 || resp.status >= 300)) {
        throw new Error(`WebDAV 请求失败 (HTTP ${resp.status})`);
      }
      const xml = typeof resp.data === 'string' ? resp.data : String(resp.data ?? '');
      return parseWebdavXmlEntries(xml, propfindUrl);
    });
  }

  private async listWebdavLibrary(stored: StoredNativeDrive): Promise<AuthorFolder[]> {
    const rootPath = stored.account.rootPath || '/';
    const rootItems = await this.webdavPropfind(stored, rootPath);
    const authorDirs = rootItems.filter((i) => i.isDir);
    const authors: AuthorFolder[] = [];

    const mapWebdavImages = (
      authorId: string,
      authorName: string,
      yearLabel: string,
      entries: Awaited<ReturnType<typeof this.webdavPropfind>>
    ) =>
      sortMangaImages(
        entries
          .filter((f) => !f.isDir && IMAGE_EXT_REGEX.test(f.name))
          .map((f) => {
            const parsed = parseDatePrefix(f.name, yearLabel === '精选合集' ? undefined : yearLabel);
            const url = this.makeImageUri(stored.account.id, { path: f.href, variant: 'original' });
            return {
              id: `${stored.account.id}_${encodeUtf8Base64Url(f.href)}`,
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
              imageUrl: url,
              thumbUrl: url,
            };
          }),
        'date_desc'
      );

    for (const authorDir of authorDirs.slice(0, 40)) {
      const subItems = await this.webdavPropfind(stored, authorDir.href);
      const yearDirs = subItems.filter((i) => i.isDir);
      const years: YearFolder[] = [];

      for (const yDir of yearDirs) {
        const files = await this.webdavPropfind(stored, yDir.href);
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

      const loose = mapWebdavImages(authorDir.href, authorDir.name, '精选合集', subItems);
      if (loose.length > 0) {
        years.push({
          year: '精选合集',
          path: authorDir.href,
          folderId: `${authorDir.href}::__loose__`,
          imageCount: loose.length,
          latestDate: loose[0]?.datePrefix ?? null,
          coverUrl: loose[0]?.thumbUrl ?? '',
          images: loose,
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
  // Cloud Delete & Demo Restore
  // -------------------------------------------------------------------------
  async deleteCloudImages(
    driveId: string,
    targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
  ): Promise<{ deletedIds: string[]; message: string }> {
    this.ensureInit();
    const stored = this.drives.get(driveId);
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
      await this.quarkRequest(stored, 'https://drive-pc.quark.cn/1/clouddrive/file/delete?pr=ucpro&fr=pc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { action_type: 2, filelist: fids, exclude_fids: [] },
      });
      return { deletedIds: targets.map((t) => t.id), message: `已从夸克网盘删除 ${fids.length} 张图片` };
    }

    if (stored.account.provider === 'baidu') {
      const paths = targets.map((t) => t.fullPath);
      const url = stored.accessToken
        ? `https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&opera=delete&access_token=${encodeURIComponent(stored.accessToken)}`
        : 'https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1';
      await this.engine.schedule(async () => {
        const body = new URLSearchParams({ async: '2', filelist: JSON.stringify(paths) });
        const resp = await this.nativeReq({
          url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'pan.baidu.com',
            ...(stored.cookie ? { Cookie: stored.cookie } : {}),
          },
          data: body.toString(),
          responseType: 'json',
        });
        if (resp.status < 200 || resp.status >= 300) {
          throw new Error(`百度网盘删除失败 (HTTP ${resp.status})`);
        }
      });
      return { deletedIds: targets.map((t) => t.id), message: `已从百度网盘删除 ${paths.length} 张图片` };
    }

    if (stored.account.provider === 'alist' && stored.baseUrl) {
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
      for (const [dir, names] of grouped.entries()) {
        await this.engine.schedule(async () => {
          const resp = await this.nativeReq({
            url,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
            },
            data: { dir, names },
            responseType: 'json',
          });
          if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`AList 删除失败 (HTTP ${resp.status})`);
          }
        });
      }
      return { deletedIds: targets.map((t) => t.id), message: `已通过 AList 删除 ${targets.length} 张图片` };
    }

    if (stored.account.provider === 'webdav' && stored.baseUrl) {
      const authHeader = encodeBasicAuthHeader(stored.username, stored.password);
      for (const t of targets) {
        const url = buildWebdavTargetUrl(stored.baseUrl, t.fullPath);
        await this.engine.schedule(async () => {
          const resp = await this.nativeReq({
            url,
            method: 'DELETE',
            headers: authHeader ? { Authorization: authHeader } : undefined,
          });
          if ((resp.status < 200 || resp.status >= 300) && resp.status !== 204) {
            throw new Error(`WebDAV 删除失败 (HTTP ${resp.status})`);
          }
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
        await this.engine.schedule(async () => {
          const resp = await this.nativeReq({
            url,
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${stored.accessToken}`,
              'Content-Type': 'application/json',
            },
            data: { trashed: true },
            responseType: 'json',
          });
          if (resp.status < 200 || resp.status >= 300) {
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

  restoreDemoImages(driveId: string, ids: string[]): { restored: number } {
    this.ensureInit();
    const stored = this.drives.get(driveId);
    if (!stored || stored.account.provider !== 'demo' || !stored.demoTrash) return { restored: 0 };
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
    return { restored: toRestore.length };
  }

  // -------------------------------------------------------------------------
  // On-Device RAM-Cached Image Fetcher (Zero Disk Footprint!)
  // -------------------------------------------------------------------------
  getCachedImageUrl(rawUrl: string): string | null {
    if (!rawUrl || !rawUrl.startsWith('mcimg://')) return rawUrl || null;
    return this.engine.getBlobFromCache(rawUrl);
  }

  async resolveImageUrlAsync(rawUrl: string): Promise<string> {
    if (!rawUrl) return '';
    if (!rawUrl.startsWith('mcimg://')) return rawUrl;

    const hit = this.engine.getBlobFromCache(rawUrl);
    if (hit) return hit;

    const pending = this.inFlightImages.get(rawUrl);
    if (pending) return pending;

    const task = this.fetchMcImgToBlobUrl(rawUrl).finally(() => {
      this.inFlightImages.delete(rawUrl);
    });
    this.inFlightImages.set(rawUrl, task);
    return task;
  }

  private async downloadBinaryAsBlobUrl(
    cacheKey: string,
    url: string,
    headers: Record<string, string>
  ): Promise<string> {
    const resp = await this.engine.schedule(() =>
      this.nativeReq({
        url,
        method: 'GET',
        headers,
        responseType: 'arraybuffer',
      })
    );
    if (resp.status === 429 || resp.status === 403) {
      this.engine.triggerBackoff(8);
      throw new Error('网盘触发频率限制，已自动降速保护');
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`图片读取失败 (HTTP ${resp.status})`);
    }
    const headerCt = getHeaderCaseInsensitive(resp.headers, 'content-type').toLowerCase();
    if (headerCt.includes('text/html') || headerCt.includes('application/json')) {
      throw new Error('上游返回非图片内容，可能登录凭证已过期');
    }
    const ct =
      headerCt && headerCt.startsWith('image/')
        ? headerCt.split(';')[0].trim()
        : inferMimeFromUrl(url);

    let bytes: Uint8Array<ArrayBuffer>;
    if (typeof resp.data === 'string') {
      bytes = base64ToUint8Array(resp.data);
    } else if (resp.data instanceof ArrayBuffer) {
      const copy = new Uint8Array(new ArrayBuffer(resp.data.byteLength));
      copy.set(new Uint8Array(resp.data));
      bytes = copy;
    } else if (ArrayBuffer.isView(resp.data)) {
      const view = new Uint8Array(resp.data.buffer, resp.data.byteOffset, resp.data.byteLength);
      const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
      copy.set(view);
      bytes = copy;
    } else {
      throw new Error('图片二进制解析失败');
    }

    return this.engine.putBlobInCache(cacheKey, bytes, ct);
  }

  private async fetchMcImgToBlobUrl(rawUrl: string): Promise<string> {
    this.ensureInit();
    const parsed = new URL(rawUrl);
    const driveId = parsed.searchParams.get('driveId') || '';
    const fid = parsed.searchParams.get('fid') || undefined;
    const filePath = parsed.searchParams.get('path') || undefined;
    const id = parsed.searchParams.get('id') || undefined;
    const variant = parsed.searchParams.get('variant') === 'thumb' ? 'thumb' : 'original';

    const stored = this.drives.get(driveId);
    if (!stored) throw new Error('网盘会话不存在');

    const headers: Record<string, string> = { 'User-Agent': DESKTOP_UA };

    if (variant === 'thumb' && id) {
      const rawThumb = stored.thumbUrlMap?.get(id);
      if (rawThumb) {
        try {
          const thumbUrl =
            stored.account.provider === 'alist' && stored.baseUrl && rawThumb.startsWith('/')
              ? new URL(rawThumb, stored.baseUrl).toString()
              : rawThumb;
          const tHeaders: Record<string, string> = { ...headers };
          if (stored.account.provider === 'quark') {
            tHeaders.Referer = 'https://pan.quark.cn/';
            if (stored.cookie) tHeaders.Cookie = stored.cookie;
          } else if (stored.account.provider === 'baidu') {
            tHeaders['User-Agent'] = 'pan.baidu.com';
            if (stored.cookie) tHeaders.Cookie = stored.cookie;
          } else if (stored.account.provider === 'gdrive' && stored.accessToken) {
            tHeaders.Authorization = `Bearer ${stored.accessToken}`;
          }
          return await this.downloadBinaryAsBlobUrl(rawUrl, thumbUrl, tHeaders);
        } catch {
          // Fall back to original image stream
        }
      }
    }

    let upstreamUrl = '';
    if (stored.account.provider === 'quark' && fid) {
      const dlMeta = await this.quarkRequest<{ data?: Array<{ download_url?: string }> }>(
        stored,
        'https://drive-pc.quark.cn/1/clouddrive/file/download?pr=ucpro&fr=pc',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { fids: [fid] },
        }
      );
      upstreamUrl = dlMeta.data?.[0]?.download_url ?? '';
      if (!upstreamUrl) throw new Error('未能获取夸克图片直链');
      headers.Referer = 'https://pan.quark.cn/';
      headers.Cookie = stored.cookie ?? '';
    } else if (stored.account.provider === 'baidu' && fid) {
      if (!stored.accessToken) {
        throw new Error('百度图片原图加速需使用 Access Token 或 AList 挂载');
      }
      const metaUrl = `https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=[${encodeURIComponent(fid)}]&dlink=1&access_token=${encodeURIComponent(stored.accessToken)}`;
      const metaJson = await this.engine.schedule(async () => {
        const r = await this.nativeReq({
          url: metaUrl,
          headers: { 'User-Agent': 'pan.baidu.com' },
          responseType: 'json',
        });
        return parseJsonSafe<{ list?: Array<{ dlink?: string }> }>(r.data);
      });
      const dlink = metaJson.list?.[0]?.dlink;
      if (!dlink) throw new Error('未能获取百度网盘图片流地址');
      upstreamUrl = `${dlink}&access_token=${encodeURIComponent(stored.accessToken)}`;
      headers['User-Agent'] = 'pan.baidu.com';
    } else if (stored.account.provider === 'gdrive' && fid) {
      if (!stored.accessToken) throw new Error('缺少 Google Drive Access Token');
      upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?alt=media&supportsAllDrives=true`;
      headers.Authorization = `Bearer ${stored.accessToken}`;
    } else if (stored.account.provider === 'alist' && stored.baseUrl && filePath) {
      const getUrl = `${stored.baseUrl}/api/fs/get`;
      const meta = await this.engine.schedule(async () => {
        const r = await this.nativeReq({
          url: getUrl,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(stored.accessToken ? { Authorization: stored.accessToken } : {}),
          },
          data: { path: filePath },
          responseType: 'json',
        });
        return parseJsonSafe<{ data?: { raw_url?: string } }>(r.data);
      });
      const rawDirect = meta.data?.raw_url ?? '';
      if (!rawDirect) throw new Error('未能解析 AList 文件直链');
      upstreamUrl = rawDirect.startsWith('/') ? new URL(rawDirect, stored.baseUrl).toString() : rawDirect;
    } else if (stored.account.provider === 'webdav' && stored.baseUrl && filePath) {
      upstreamUrl = buildWebdavTargetUrl(stored.baseUrl, filePath);
      const authHeader = encodeBasicAuthHeader(stored.username, stored.password);
      if (authHeader) headers.Authorization = authHeader;
    } else {
      throw new Error('不支持的图片读取参数');
    }

    return this.downloadBinaryAsBlobUrl(rawUrl, upstreamUrl, headers);
  }
}

export const nativeDriveHub = new NativePhoneDriveHub();
