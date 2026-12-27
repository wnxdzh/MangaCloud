export type DriveProvider = 'demo' | 'quark' | 'baidu' | 'gdrive' | 'alist' | 'webdav' | 'aliyun' | 'drive115';

export type SortMode = 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc';

export type ProtectionProfile = 'safe' | 'balanced' | 'fast';

export type ReadingMode = 'vertical' | 'single_rtl' | 'single_ltr' | 'double_spread';

export type ReaderBackdrop = 'oled' | 'slate' | 'paper' | 'white';

export interface DriveAccount {
  id: string;
  provider: DriveProvider;
  name: string;
  accountLabel: string;
  rootPath: string;
  rootFolderId?: string;
  connectedAt: string;
  isDemo?: boolean;
  quotaUsedLabel?: string;
}

export interface CloudFolderNode {
  id: string;
  name: string;
  path: string;
}

export interface MangaImageItem {
  id: string;
  driveId: string;
  provider: DriveProvider;
  authorId: string;
  authorName: string;
  year: string;
  fileName: string;
  /** Uppercase normalized extension, e.g. JPG, WEBP, GIF, AVIF, PNG, HEIC, JXL */
  format?: string;
  isAnimated?: boolean;
  fullPath: string;
  datePrefix: string | null;
  sortTimestamp: number;
  sizeBytes: number;
  width: number;
  height: number;
  imageUrl: string;
  thumbUrl: string;
  remoteFid?: string;
  deleted?: boolean;
}

export interface YearFolder {
  year: string;
  path: string;
  folderId: string;
  imageCount: number;
  latestDate: string | null;
  coverUrl: string;
  images: MangaImageItem[];
}

export interface AuthorFolder {
  id: string;
  driveId: string;
  provider: DriveProvider;
  name: string;
  path: string;
  coverUrl: string;
  totalImages: number;
  latestDate: string | null;
  years: YearFolder[];
}

export interface ReadingProgressRecord {
  key: string;
  driveId: string;
  authorId: string;
  authorName: string;
  year: string | 'ALL';
  pageIndex: number;
  totalPages: number;
  coverUrl: string;
  latestDate: string | null;
  updatedAt: number;
}

export interface ReaderSettings {
  theme: 'system' | 'light' | 'dark';
  protectionProfile: ProtectionProfile;
  preloadAhead: number;
  maxConcurrent: number;
  pageGap: number;
  imageWidthMode: 'full' | 'fit' | 'compact';
  showPageMeta: boolean;
  defaultSort: SortMode;
  hapticFeedback: boolean;
  readingMode: ReadingMode;
  backdrop: ReaderBackdrop;
  brightness: number; // 45 to 100
  warmTint: number; // 0 to 40
  autoScrollSpeed: number; // 0 (off) to 5
  doubleTapZoom: boolean;
}

export interface QrInitResponse {
  qrId: string;
  provider: DriveProvider;
  qrDataUrl: string;
  status: 'pending' | 'fallback_needed';
  expiresInSec: number;
  message: string;
}

export interface QrPollResponse {
  status: 'pending' | 'scanned' | 'confirmed' | 'expired' | 'fallback_needed';
  message: string;
  drive?: DriveAccount;
}

export interface EngineTelemetry {
  cacheEntries: number;
  cacheBytesUsed: number;
  cacheMaxBytes: number;
  activeRequests: number;
  queuedRequests: number;
  backoffUntil: number | null;
  profile: ProtectionProfile;
}
