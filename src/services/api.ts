import type {
  AuthorFolder,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  ProtectionProfile,
  QrInitResponse,
  QrPollResponse,
} from '../types';

const BACKEND_URL_STORAGE_KEY = 'mangacloud_backend_url_v1';

// Keep ephemeral session token strictly in React/JS runtime memory (never in localStorage)
let sessionToken: string | null = null;
let inFlightSessionInit: Promise<{ drives: DriveAccount[] }> | null = null;

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as Window & {
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  if (win.Capacitor?.isNativePlatform?.()) return true;
  const proto = window.location?.protocol;
  return proto === 'capacitor:' || proto === 'ionic:';
}

export function normalizeBackendUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function getBackendUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeBackendUrl(localStorage.getItem(BACKEND_URL_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function setBackendUrl(raw: string): string {
  const normalized = normalizeBackendUrl(raw);
  sessionToken = null;
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        localStorage.setItem(BACKEND_URL_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota / private mode restriction
    }
  }
  return normalized;
}

export function buildApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getBackendUrl();
  return base ? `${base}${path.startsWith('/') ? path : `/${path}`}` : path;
}

export async function testBackendConnection(
  rawUrl?: string
): Promise<{ ok: boolean; allowLanDrives?: boolean; persistDrives?: boolean; error?: string }> {
  const targetBase = rawUrl !== undefined ? normalizeBackendUrl(rawUrl) : getBackendUrl();
  const healthUrl = targetBase ? `${targetBase}/api/health` : '/api/health';
  try {
    const resp = await fetch(healthUrl, { signal: AbortSignal.timeout(6000) });
    if (!resp.ok) {
      return { ok: false, error: `服务端返回 HTTP ${resp.status}` };
    }
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      service?: string;
      allowLanDrives?: boolean;
      persistDrives?: boolean;
    } | null;
    if (!data?.ok || data.service !== 'mangacloud') {
      return { ok: false, error: '目标地址不是漫境 MangaCloud 服务端' };
    }
    return {
      ok: true,
      allowLanDrives: data.allowLanDrives,
      persistDrives: data.persistDrives,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '无法连接到漫境服务端，请检查 IP 和端口',
    };
  }
}

async function apiFetch<T>(url: string, init?: RequestInit, allowRetry = true): Promise<T> {
  const backendBase = getBackendUrl();
  if (isNativeApp() && !backendBase) {
    throw new Error('移动端需先填写漫境 NAS 服务端地址（如 http://192.168.1.100:5030）');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }

  const resp = await fetch(buildApiUrl(url), { ...init, headers });
  if (resp.status === 401 && allowRetry && url !== '/api/session') {
    await initSession();
    return apiFetch<T>(url, init, false);
  }

  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export function resolveImageUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/proxy/image')) {
    const proxied = buildApiUrl(rawUrl);
    if (!sessionToken) return proxied;
    const sep = proxied.includes('?') ? '&' : '?';
    return `${proxied}${sep}st=${encodeURIComponent(sessionToken)}`;
  }
  return rawUrl;
}

export async function initSession(): Promise<{ drives: DriveAccount[] }> {
  if (inFlightSessionInit) return inFlightSessionInit;
  inFlightSessionInit = (async () => {
    const res = await apiFetch<{ token: string; drives: DriveAccount[] }>(
      '/api/session',
      { method: 'POST' },
      false
    );
    sessionToken = res.token;
    return { drives: res.drives };
  })();
  try {
    return await inFlightSessionInit;
  } finally {
    inFlightSessionInit = null;
  }
}

export async function fetchDrives(): Promise<{ drives: DriveAccount[]; telemetry: EngineTelemetry }> {
  return apiFetch('/api/drives');
}

export async function fetchLibrary(
  driveId: string
): Promise<{ authors: AuthorFolder[]; telemetry: EngineTelemetry }> {
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}`);
}

export async function initQrLogin(provider: DriveProvider, rootPath: string): Promise<QrInitResponse> {
  return apiFetch('/api/drives/qr/init', {
    method: 'POST',
    body: JSON.stringify({ provider, rootPath }),
  });
}

export async function pollQrLogin(qrId: string): Promise<QrPollResponse> {
  return apiFetch(`/api/drives/qr/poll?qrId=${encodeURIComponent(qrId)}`);
}

export async function connectDriveManual(payload: {
  provider: DriveProvider;
  name: string;
  rootPath: string;
  cookie?: string;
  accessToken?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  rootFolderId?: string;
}): Promise<{ drive: DriveAccount }> {
  return apiFetch('/api/drives/connect', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function disconnectDrive(driveId: string): Promise<void> {
  await apiFetch(`/api/drives/${encodeURIComponent(driveId)}`, { method: 'DELETE' });
}

export async function deleteCloudImages(
  driveId: string,
  targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
): Promise<{ deletedIds: string[]; message: string }> {
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/delete`, {
    method: 'POST',
    body: JSON.stringify({ targets }),
  });
}

export async function restoreDemoImages(driveId: string, ids: string[]): Promise<{ restored: number }> {
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

export async function updateEngineProfile(profile: ProtectionProfile): Promise<{ telemetry: EngineTelemetry }> {
  return apiFetch('/api/engine/profile', {
    method: 'POST',
    body: JSON.stringify({ profile }),
  });
}

export async function clearEngineCache(): Promise<{ telemetry: EngineTelemetry }> {
  return apiFetch('/api/engine/cache/clear', { method: 'POST' });
}
