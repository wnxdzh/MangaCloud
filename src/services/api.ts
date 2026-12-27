import { Capacitor } from '@capacitor/core';
import type {
  AuthorFolder,
  CloudFolderNode,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  ProtectionProfile,
  QrInitResponse,
  QrPollResponse,
} from '../types';
import { nativeDriveEngine } from './nativeDriveEngine';

// Keep ephemeral session token strictly in React/JS runtime memory (never in localStorage)
let sessionToken: string | null = null;

/** True when packaged inside iOS .ipa / Android .apk via Capacitor (zero NAS needed) */
export function isNativePhoneRuntime(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }
  const resp = await fetch(url, { ...init, headers });
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export function resolveImageUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('native-img://')) {
    return nativeDriveEngine.getCachedImageBlobUrl(rawUrl) ?? '';
  }
  if (rawUrl.startsWith('/api/proxy/image') && sessionToken) {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}st=${encodeURIComponent(sessionToken)}`;
  }
  return rawUrl;
}

export async function resolveImageUrlAsync(rawUrl: string): Promise<string> {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('native-img://')) {
    return nativeDriveEngine.resolveNativeImage(rawUrl);
  }
  return resolveImageUrl(rawUrl);
}

export async function initSession(): Promise<{ drives: DriveAccount[] }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.init();
  }
  const res = await apiFetch<{ token: string; drives: DriveAccount[] }>('/api/session', {
    method: 'POST',
  });
  sessionToken = res.token;
  return { drives: res.drives };
}

export async function fetchDrives(): Promise<{ drives: DriveAccount[]; telemetry: EngineTelemetry }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.getDrives();
  }
  return apiFetch('/api/drives');
}

export async function fetchLibrary(
  driveId: string
): Promise<{ authors: AuthorFolder[]; telemetry: EngineTelemetry }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.fetchLibrary(driveId);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}`);
}

export async function initQrLogin(provider: DriveProvider, rootPath: string): Promise<QrInitResponse> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.initQrLogin(provider, rootPath);
  }
  return apiFetch('/api/drives/qr/init', {
    method: 'POST',
    body: JSON.stringify({ provider, rootPath }),
  });
}

export async function pollQrLogin(qrId: string): Promise<QrPollResponse> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.pollQrLogin(qrId);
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
}): Promise<{
  drive: DriveAccount;
  rootBrowse?: { currentPath: string; currentFolderId: string; folders: CloudFolderNode[] };
}> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.connectManual(payload);
  }
  return apiFetch('/api/drives/connect', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function browseDriveFolders(
  driveId: string,
  target?: { folderId?: string; path?: string }
): Promise<{ currentPath: string; currentFolderId: string; folders: CloudFolderNode[] }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.browseFolders(driveId, target);
  }
  return apiFetch(`/api/drives/${encodeURIComponent(driveId)}/browse`, {
    method: 'POST',
    body: JSON.stringify(target ?? {}),
  });
}

export async function updateDriveRoot(
  driveId: string,
  opts: { rootPath: string; rootFolderId?: string }
): Promise<{ drive: DriveAccount }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.updateRoot(driveId, opts);
  }
  return apiFetch(`/api/drives/${encodeURIComponent(driveId)}/root`, {
    method: 'PATCH',
    body: JSON.stringify(opts),
  });
}

export async function disconnectDrive(driveId: string): Promise<void> {
  if (isNativePhoneRuntime()) {
    nativeDriveEngine.disconnect(driveId);
    return;
  }
  await apiFetch(`/api/drives/${encodeURIComponent(driveId)}`, { method: 'DELETE' });
}

export async function deleteCloudImages(
  driveId: string,
  targets: Array<{ id: string; fullPath: string; remoteFid?: string }>
): Promise<{ deletedIds: string[]; message: string }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.deleteImages(driveId, targets);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/delete`, {
    method: 'POST',
    body: JSON.stringify({ targets }),
  });
}

export async function restoreDemoImages(driveId: string, ids: string[]): Promise<{ restored: number }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.restoreDemo(driveId, ids);
  }
  return apiFetch(`/api/library/${encodeURIComponent(driveId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

export async function updateEngineProfile(profile: ProtectionProfile): Promise<{ telemetry: EngineTelemetry }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.setProfile(profile);
  }
  return apiFetch('/api/engine/profile', {
    method: 'POST',
    body: JSON.stringify({ profile }),
  });
}

export async function clearEngineCache(): Promise<{ telemetry: EngineTelemetry }> {
  if (isNativePhoneRuntime()) {
    return nativeDriveEngine.clearCache();
  }
  return apiFetch('/api/engine/cache/clear', { method: 'POST' });
}
