import type {
  AuthorFolder,
  DriveAccount,
  DriveProvider,
  EngineTelemetry,
  ProtectionProfile,
  QrInitResponse,
  QrPollResponse,
} from '../types';

// Keep ephemeral session token strictly in React/JS runtime memory (never in localStorage)
let sessionToken: string | null = null;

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
  if (rawUrl.startsWith('/api/proxy/image') && sessionToken) {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}st=${encodeURIComponent(sessionToken)}`;
  }
  return rawUrl;
}

export async function initSession(): Promise<{ drives: DriveAccount[] }> {
  const res = await apiFetch<{ token: string; drives: DriveAccount[] }>('/api/session', {
    method: 'POST',
  });
  sessionToken = res.token;
  return { drives: res.drives };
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
