import { Capacitor } from '@capacitor/core';
import type {
  AuthorFolder,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  ProtectionProfile,
  QrInitResponse,
  QrPollResponse,
} from '../types';
import { nativeDriveHub } from './nativeDriveEngine';

// Keep ephemeral web session token strictly in React/JS runtime memory (never in localStorage)
let sessionToken: string | null = null;
let inFlightSessionInit: Promise<{ drives: DriveAccount[] }> | null = null;

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return true;
  const proto = window.location?.protocol;
  return proto === 'capacitor:' || proto === 'ionic:';
}

async function apiFetch<T>(url: string, init?: RequestInit, allowRetry = true): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }

  const resp = await fetch(url, { ...init, headers });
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
  if (rawUrl.startsWith('mcimg://')) {
    return nativeDriveHub.getCachedImageUrl(rawUrl) ?? '';
  }
  if (rawUrl.startsWith('/api/proxy/image') && sessionToken) {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}st=${encodeURIComponent(sessionToken)}`;
  }
  return rawUrl;
}

/**
 * Returns immediately if URL is static, web-proxied, or already cached in native RAM.
 * Returns null if an async native CapacitorHttp download is needed.
 */
export function getSyncImageUrl(rawUrl: string): string | null {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('mcimg://')) {
    return nativeDriveHub.getCachedImageUrl(rawUrl);
  }
  return resolveImageUrl(rawUrl);
}

export async function resolveImageUrlAsync(rawUrl: string): Promise<string> {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('mcimg://')) {
    return nativeDriveHub.resolveImageUrlAsync(rawUrl);
  }
  return resolveImageUrl(rawUrl);
}

export async function initSession(): Promise<{ drives: DriveAccount[] }> {
  if (isNativeApp()) {
    return nativeDriveHub.initSession();
  }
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
  if (isNativeApp()) {
    return nativeDriveHub.fetchDrives();
  }
  return apiFetch('/api/drives');
}

export async function fetchLibrary(
  driveId: string
): Promise<{ authors: AuthorFolder[]; telemetry: EngineTelemetry }> {
  if (isNativeApp()) {
    return nativeDriveHub.fetchLibrary(driveId);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}`);
}

export async function initQrLogin(provider: DriveProvider, rootPath: string): Promise<QrInitResponse> {
  if (isNativeApp()) {
    return nativeDriveHub.initQrLogin(provider, rootPath);
  }
  return apiFetch('/api/drives/qr/init', {
    method: 'POST',
    body: JSON.stringify({ provider, rootPath }),
  });
}

export async function pollQrLogin(qrId: string): Promise<QrPollResponse> {
  if (isNativeApp()) {
    return nativeDriveHub.pollQrLogin(qrId);
  }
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
  if (isNativeApp()) {
    return nativeDriveHub.connectDriveManual(payload);
  }
  return apiFetch('/api/drives/connect', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function disconnectDrive(driveId: string): Promise<void> {
  if (isNativeApp()) {
    nativeDriveHub.disconnectDrive(driveId);
    return;
  }
  await apiFetch(`/api/drives/${encodeURIComponent(driveId)}`, { method: 'DELETE' });
}

export async function deleteCloudImages(
  driveId: string,
  targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
): Promise<{ deletedIds: string[]; message: string }> {
  if (isNativeApp()) {
    return nativeDriveHub.deleteCloudImages(driveId, targets);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/delete`, {
    method: 'POST',
    body: JSON.stringify({ targets }),
  });
}

export async function restoreDemoImages(driveId: string, ids: string[]): Promise<{ restored: number }> {
  if (isNativeApp()) {
    return nativeDriveHub.restoreDemoImages(driveId, ids);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

export async function updateEngineProfile(profile: ProtectionProfile): Promise<{ telemetry: EngineTelemetry }> {
  if (isNativeApp()) {
    return nativeDriveHub.updateEngineProfile(profile);
  }
  return apiFetch('/api/engine/profile', {
    method: 'POST',
    body: JSON.stringify({ profile }),
  });
}

export async function clearEngineCache(): Promise<{ telemetry: EngineTelemetry }> {
  if (isNativeApp()) {
    return nativeDriveHub.clearEngineCache();
  }
  return apiFetch('/api/engine/cache/clear', { method: 'POST' });
}

export function clearAllLocalDriveCredentials(): { drives: DriveAccount[]; telemetry: EngineTelemetry } {
  return nativeDriveHub.clearAllSavedCredentials();
}
