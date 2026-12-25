import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  BookOpen,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Folder,
  HardDrive,
  Heart,
  ImageOff,
  LayoutGrid,
  List,
  Moon,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Trash2,
  Vibrate,
} from 'lucide-react';
import type {
  AuthorFolder,
  DriveAccount,
  EngineTelemetry,
  MangaImageItem,
  ProtectionProfile,
  ReaderSettings,
  ReadingProgressRecord,
  YearFolder,
} from './types';
import { formatFileSize, sortMangaImages } from './utils/dateSort';
import { detectImageFormat, triggerHapticImpact, triggerHapticSelection } from './utils/haptics';
import {
  clearEngineCache,
  deleteCloudImages,
  disconnectDrive,
  fetchDrives,
  fetchLibrary,
  getBackendUrl,
  initSession,
  isNativeApp,
  resolveImageUrl,
  restoreDemoImages,
  setBackendUrl,
  testBackendConnection,
  updateEngineProfile,
} from './services/api';
import { ConnectDriveModal } from './components/ConnectDriveModal';
import { MangaReader } from './components/MangaReader';
import { MobileDeployPanel } from './components/MobileDeployPanel';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';

type AppTab = 'library' | 'drives' | 'settings' | 'mobile';
type LibraryFilter = 'all' | 'favorites' | 'bookmarks';

const SETTINGS_STORAGE_KEY = 'mangacloud_reader_prefs_v2';
const FAVORITES_STORAGE_KEY = 'mangacloud_fav_authors_v1';
const BOOKMARKS_STORAGE_KEY = 'mangacloud_bookmarked_pages_v1';
const HISTORY_STORAGE_KEY = 'mangacloud_reading_history_v1';
const ACTIVE_DRIVE_STORAGE_KEY = 'mangacloud_active_drive_v1';

const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'dark',
  protectionProfile: 'balanced',
  preloadAhead: 3,
  maxConcurrent: 2,
  pageGap: 6,
  imageWidthMode: 'full',
  showPageMeta: false,
  defaultSort: 'date_desc',
  hapticFeedback: true,
  readingMode: 'vertical',
  backdrop: 'oled',
  brightness: 100,
  warmTint: 0,
  autoScrollSpeed: 2,
  doubleTapZoom: true,
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const PROVIDER_LABELS: Record<string, string> = {
  demo: '示例云库',
  quark: '夸克网盘',
  baidu: '百度网盘',
  gdrive: 'Google Drive 谷歌网盘',
  alist: 'AList / OpenList',
  webdav: 'WebDAV',
  aliyun: '阿里云盘',
  drive115: '115 网盘',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('library');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');
  const [settings, setSettings] = useState<ReaderSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...loadJson<Partial<ReaderSettings>>(SETTINGS_STORAGE_KEY, {}),
  }));

  const [favoriteAuthors, setFavoriteAuthors] = useState<Set<string>>(
    () => new Set(loadJson<string[]>(FAVORITES_STORAGE_KEY, []))
  );
  const [bookmarkedPages, setBookmarkedPages] = useState<Set<string>>(
    () => new Set(loadJson<string[]>(BOOKMARKS_STORAGE_KEY, []))
  );
  const [historyMap, setHistoryMap] = useState<Record<string, ReadingProgressRecord>>(() =>
    loadJson<Record<string, ReadingProgressRecord>>(HISTORY_STORAGE_KEY, {})
  );

  const [sessionReady, setSessionReady] = useState(false);
  const [backendInput, setBackendInput] = useState(() => getBackendUrl());
  const [backendConnecting, setBackendConnecting] = useState(false);
  const [backendStatusMsg, setBackendStatusMsg] = useState<string | null>(null);
  const [drives, setDrives] = useState<DriveAccount[]>([]);
  const [activeDriveId, setActiveDriveId] = useState<string>('');
  const [authors, setAuthors] = useState<AuthorFolder[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<EngineTelemetry | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAuthorId, setSelectedAuthorId] = useState<string | null>(null);
  const [volumeLayout, setVolumeLayout] = useState<'grid' | 'list'>('grid');
  const [volumeSortDesc, setVolumeSortDesc] = useState(true);
  const [connectModalOpen, setConnectModalOpen] = useState(false);

  // Active full-screen reader state (opens ONLY when tapping into a specific Volume)
  const [readerState, setReaderState] = useState<{
    title: string;
    subtitle: string;
    initialIndex: number;
    authorId: string;
    year: string;
  } | null>(null);

  const [toast, setToast] = useState<{
    message: string;
    undoDriveId?: string;
    undoIds?: string[];
  } | null>(null);

  // Sync Tailwind v4 dark class cleanly
  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldBeDark = settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
      root.classList.toggle('dark', shouldBeDark);
    };
    applyTheme();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota error
      }
      return next;
    });
  }, []);

  const showToast = useCallback(
    (message: string, undo?: { driveId: string; ids: string[] }) => {
      setToast({ message, undoDriveId: undo?.driveId, undoIds: undo?.ids });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.undoIds ? 6500 : 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const toggleFavoriteAuthor = useCallback(
    (authorId: string) => {
      void triggerHapticSelection(settings.hapticFeedback);
      setFavoriteAuthors((prev) => {
        const next = new Set(prev);
        if (next.has(authorId)) next.delete(authorId);
        else next.add(authorId);
        try {
          localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(next)));
        } catch {
          // Ignore
        }
        return next;
      });
    },
    [settings.hapticFeedback]
  );

  const togglePageBookmarks = useCallback((ids: string[]) => {
    setBookmarkedPages((prev) => {
      const next = new Set(prev);
      const allStarred = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allStarred) next.delete(id);
        else next.add(id);
      }
      try {
        localStorage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  const pickPreferredDriveId = useCallback((list: DriveAccount[]): string => {
    if (list.length === 0) return '';
    try {
      const savedId = localStorage.getItem(ACTIVE_DRIVE_STORAGE_KEY);
      if (savedId && list.some((d) => d.id === savedId)) {
        return savedId;
      }
    } catch {
      // Ignore
    }
    const firstReal = list.find((d) => !d.isDemo);
    return (firstReal ?? list[0]).id;
  }, []);

  useEffect(() => {
    if (!activeDriveId) return;
    try {
      localStorage.setItem(ACTIVE_DRIVE_STORAGE_KEY, activeDriveId);
    } catch {
      // Ignore
    }
  }, [activeDriveId]);

  const connectToSession = useCallback(async () => {
    setSessionReady(false);
    setLibraryError(null);
    const { drives: initialDrives } = await initSession();
    setDrives(initialDrives);
    setActiveDriveId(pickPreferredDriveId(initialDrives));
    setSessionReady(true);
  }, [pickPreferredDriveId]);

  // Boot ephemeral session
  useEffect(() => {
    let mounted = true;
    initSession()
      .then(({ drives: initialDrives }) => {
        if (!mounted) return;
        setDrives(initialDrives);
        setActiveDriveId(pickPreferredDriveId(initialDrives));
        setSessionReady(true);
      })
      .catch((err) => {
        if (!mounted) return;
        setLibraryError(err instanceof Error ? err.message : '服务初始化失败');
      });
    return () => {
      mounted = false;
    };
  }, [pickPreferredDriveId]);

  const handleSaveBackendUrl = useCallback(
    async (e?: React.FormEvent, overrideRaw?: string) => {
      e?.preventDefault();
      const targetRaw = overrideRaw !== undefined ? overrideRaw : backendInput;
      setBackendConnecting(true);
      setBackendStatusMsg(null);
      try {
        const check = await testBackendConnection(targetRaw);
        if (!check.ok) {
          setBackendStatusMsg(check.error || '服务端连接失败');
          return;
        }
        const saved = setBackendUrl(targetRaw);
        setBackendInput(saved);
        await connectToSession();
        const modeText = check.allowLanDrives ? '已启用局域网 AList/WebDAV 挂载' : '标准云盘模式';
        setBackendStatusMsg(`连接成功 · ${modeText}`);
        showToast('已连接漫境 NAS 服务端');
      } catch (err) {
        setBackendStatusMsg(err instanceof Error ? err.message : '服务端连接失败');
      } finally {
        setBackendConnecting(false);
      }
    },
    [backendInput, connectToSession, showToast]
  );

  const renderBackendServerCard = () => (
    <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-5 border border-black/6 dark:border-white/8 space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Server className="w-4 h-4 text-[#007AFF] shrink-0" />
          <div>
            <h2 className="text-base font-semibold">漫境 NAS 服务端地址</h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              {isNativeApp()
                ? 'iOS IPA / Android APK 需填写 NAS Docker 后端地址；同域网页访问可留空。'
                : '自建 Docker 部署时，手机端 App 可填写此服务端地址，网页端留空即可。'}
            </p>
          </div>
        </div>
        {sessionReady && (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#34C759]/12 text-[#34C759] shrink-0">
            已连接
          </span>
        )}
      </div>

      <form onSubmit={(e) => void handleSaveBackendUrl(e)} className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          value={backendInput}
          onChange={(e) => setBackendInput(e.target.value)}
          placeholder="http://192.168.1.100:5030"
          className="flex-1 min-h-[42px] px-3.5 rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono border border-black/8 dark:border-white/10 focus:border-[#007AFF] focus:outline-none"
        />
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="submit"
            disabled={backendConnecting}
            className="flex-1 sm:flex-none min-h-[42px] px-4 rounded-2xl bg-[#007AFF] text-white text-xs sm:text-sm font-medium hover:bg-[#0066D6] disabled:opacity-60 whitespace-nowrap"
          >
            {backendConnecting ? '连接中…' : '测试并连接'}
          </button>
          {backendInput && !isNativeApp() && (
            <button
              type="button"
              disabled={backendConnecting}
              onClick={() => void handleSaveBackendUrl(undefined, '')}
              className="min-h-[42px] px-3.5 rounded-2xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-xs font-medium text-[#6E6E73] dark:text-[#AEAEB2] whitespace-nowrap"
            >
              用当前域名
            </button>
          )}
        </div>
      </form>

      {backendStatusMsg && (
        <p className="text-xs text-[#6E6E73] dark:text-[#AEAEB2] leading-relaxed">{backendStatusMsg}</p>
      )}
    </section>
  );

  const refreshLibrary = useCallback(async (driveId: string) => {
    if (!driveId) return;
    setLoadingLibrary(true);
    setLibraryError(null);
    try {
      const res = await fetchLibrary(driveId);
      setAuthors(res.authors);
      setTelemetry(res.telemetry);
    } catch (err) {
      setAuthors([]);
      setLibraryError(err instanceof Error ? err.message : '书库加载失败');
    } finally {
      setLoadingLibrary(false);
    }
  }, []);

  useEffect(() => {
    if (!sessionReady || !activeDriveId) return;
    setSelectedAuthorId(null);
    void refreshLibrary(activeDriveId);
  }, [sessionReady, activeDriveId, refreshLibrary]);

  const handleProfileChange = async (profile: ProtectionProfile) => {
    const presetMap: Record<ProtectionProfile, { maxConcurrent: number; preloadAhead: number }> = {
      safe: { maxConcurrent: 1, preloadAhead: 2 },
      balanced: { maxConcurrent: 2, preloadAhead: 3 },
      fast: { maxConcurrent: 4, preloadAhead: 5 },
    };
    updateSettings({ protectionProfile: profile, ...presetMap[profile] });
    try {
      const res = await updateEngineProfile(profile);
      setTelemetry(res.telemetry);
      showToast(
        profile === 'safe'
          ? '已切换至「极稳防风控」模式（1 并发）'
          : profile === 'balanced'
            ? '已切换至「均衡推荐」模式（2 并发）'
            : '已切换至「极速预载」模式（4 并发）'
      );
    } catch {
      // Ignore
    }
  };

  const activeDrive = useMemo(
    () => drives.find((d) => d.id === activeDriveId) ?? null,
    [drives, activeDriveId]
  );

  const selectedAuthor = useMemo(
    () => authors.find((a) => a.id === selectedAuthorId) ?? null,
    [authors, selectedAuthorId]
  );

  const sortedAuthorVolumes: YearFolder[] = useMemo(() => {
    if (!selectedAuthor) return [];
    const copy = [...selectedAuthor.years];
    copy.sort((a, b) =>
      volumeSortDesc
        ? b.year.localeCompare(a.year, 'zh-CN', { numeric: true })
        : a.year.localeCompare(b.year, 'zh-CN', { numeric: true })
    );
    return copy;
  }, [selectedAuthor, volumeSortDesc]);

  const allDriveImages = useMemo(
    () => authors.flatMap((a) => a.years.flatMap((y) => y.images)),
    [authors]
  );

  // Latest reading progress record for current drive
  const resumeRecord = useMemo(() => {
    const validAuthorIds = new Set(authors.map((a) => a.id));
    const records = Object.values(historyMap)
      .filter((r) => r.driveId === activeDriveId && validAuthorIds.has(r.authorId) && r.year !== 'ALL')
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return records[0] ?? null;
  }, [historyMap, activeDriveId, authors]);

  const spotlightAuthor = useMemo(() => {
    if (authors.length === 0) return null;
    return [...authors].sort((a, b) => (b.latestDate ?? '').localeCompare(a.latestDate ?? ''))[0];
  }, [authors]);

  const filteredAuthors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = authors.filter((a) => {
      if (libraryFilter === 'favorites' && !favoriteAuthors.has(a.id)) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.years.some((y) => y.year.toLowerCase().includes(q))
      );
    });
    return [...list].sort((a, b) => (b.latestDate ?? '').localeCompare(a.latestDate ?? ''));
  }, [authors, searchQuery, libraryFilter, favoriteAuthors]);

  const starredImageItems = useMemo(
    () => sortMangaImages(allDriveImages.filter((i) => bookmarkedPages.has(i.id)), 'date_desc'),
    [allDriveImages, bookmarkedPages]
  );

  // Resolve live images for the open Volume in MangaReader
  const readerImages = useMemo(() => {
    if (!readerState) return [];
    const author = authors.find((a) => a.id === readerState.authorId);
    if (!author) return [];
    const volume = author.years.find((yr) => yr.year === readerState.year);
    return volume ? sortMangaImages(volume.images, settings.defaultSort) : [];
  }, [readerState, authors, settings.defaultSort]);

  // Resolve adjacent Prev / Next volumes for seamless volume-to-volume reading
  const activeReaderNeighbors = useMemo(() => {
    if (!readerState) {
      return {
        author: null as AuthorFolder | null,
        prevVolume: null as YearFolder | null,
        nextVolume: null as YearFolder | null,
      };
    }
    const author = authors.find((a) => a.id === readerState.authorId) ?? null;
    if (!author) {
      return { author: null, prevVolume: null, nextVolume: null };
    }
    const ordered = [...author.years].sort((a, b) =>
      volumeSortDesc
        ? b.year.localeCompare(a.year, 'zh-CN', { numeric: true })
        : a.year.localeCompare(b.year, 'zh-CN', { numeric: true })
    );
    const idx = ordered.findIndex((y) => y.year === readerState.year);
    return {
      author,
      prevVolume: idx > 0 ? ordered[idx - 1] : null,
      nextVolume: idx >= 0 && idx < ordered.length - 1 ? ordered[idx + 1] : null,
    };
  }, [readerState, authors, volumeSortDesc]);

  const openVolumeReader = useCallback(
    (author: AuthorFolder, volume: YearFolder, startIndex?: number) => {
      const progressKey = `${activeDriveId}::${author.id}::${volume.year}`;
      const saved = historyMap[progressKey];
      const idx =
        typeof startIndex === 'number'
          ? startIndex
          : saved && saved.pageIndex < volume.imageCount
            ? saved.pageIndex
            : 0;
      setReaderState({
        title: author.name,
        subtitle: `${volume.year} 卷`,
        initialIndex: idx,
        authorId: author.id,
        year: volume.year,
      });
    },
    [activeDriveId, historyMap]
  );

  const handleReaderProgress = useCallback(
    (pageIndex: number, totalPages: number) => {
      if (!readerState || !activeDriveId) return;
      const author = authors.find((a) => a.id === readerState.authorId);
      const volume = author?.years.find((y) => y.year === readerState.year);
      if (!author || !volume) return;
      const key = `${activeDriveId}::${author.id}::${volume.year}`;
      const record: ReadingProgressRecord = {
        key,
        driveId: activeDriveId,
        authorId: author.id,
        authorName: author.name,
        year: volume.year,
        pageIndex,
        totalPages,
        coverUrl: volume.coverUrl || author.coverUrl,
        latestDate: volume.latestDate,
        updatedAt: Date.now(),
      };
      setHistoryMap((prev) => {
        const next = { ...prev, [key]: record };
        try {
          localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });
    },
    [readerState, activeDriveId, authors]
  );

  const handleBatchDelete = useCallback(
    async (items: MangaImageItem[]) => {
      if (!activeDriveId || items.length === 0) return;
      const targets = items.map((i) => ({
        id: i.id,
        fullPath: i.fullPath,
        remoteFid: i.remoteFid,
      }));
      const res = await deleteCloudImages(activeDriveId, targets);
      await refreshLibrary(activeDriveId);
      const isDemo = activeDrive?.isDemo;
      showToast(
        res.message,
        isDemo ? { driveId: activeDriveId, ids: res.deletedIds } : undefined
      );
    },
    [activeDriveId, activeDrive, refreshLibrary, showToast]
  );

  const handleUndoDelete = async () => {
    if (!toast?.undoDriveId || !toast.undoIds) return;
    const { undoDriveId, undoIds } = toast;
    setToast(null);
    await restoreDemoImages(undoDriveId, undoIds);
    await refreshLibrary(undoDriveId);
    showToast(`已恢复 ${undoIds.length} 张漫画图片`);
  };

  const handleDriveConnected = async (drive: DriveAccount) => {
    const updated = await fetchDrives();
    setDrives(updated.drives);
    setTelemetry(updated.telemetry);
    setActiveDriveId(drive.id);
    setActiveTab('library');
    showToast(`已连接「${drive.name}」`);
  };

  const handleDisconnectDrive = async (driveId: string) => {
    await disconnectDrive(driveId);
    const updated = await fetchDrives();
    setDrives(updated.drives);
    if (activeDriveId === driveId && updated.drives[0]) {
      setActiveDriveId(updated.drives[0].id);
    }
    showToast('已断开该网盘连接');
  };

  const navItems: Array<{ id: AppTab; label: string; icon: React.ReactNode }> = [
    { id: 'library', label: '书库', icon: <BookOpen className="w-[21px] h-[21px]" /> },
    { id: 'drives', label: '云盘', icon: <Cloud className="w-[21px] h-[21px]" /> },
    { id: 'settings', label: '设置', icon: <Settings className="w-[21px] h-[21px]" /> },
    { id: 'mobile', label: '打包安装', icon: <Smartphone className="w-[21px] h-[21px]" /> },
  ];

  // Helper: latest read volume for the currently viewed author
  const authorLatestReadVolume = useMemo(() => {
    if (!selectedAuthor) return null;
    const records = Object.values(historyMap)
      .filter((r) => r.driveId === activeDriveId && r.authorId === selectedAuthor.id)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const latest = records[0];
    if (!latest) return null;
    const vol = selectedAuthor.years.find((y) => y.year === latest.year);
    return vol ? { volume: vol, record: latest } : null;
  }, [selectedAuthor, historyMap, activeDriveId]);

  return (
    <div className="min-h-dvh flex flex-col bg-[#F5F5F7] dark:bg-black text-[#1D1D1F] dark:text-[#F5F5F7] transition-colors">
      <OfflineIndicator />

      {/* Strict 3-Zone Apple Top Bar */}
      <header className="sticky top-0 z-30 pt-safe bg-[#F5F5F7]/85 dark:bg-black/82 backdrop-blur-xl border-b border-black/6 dark:border-white/8">
        <div className="max-w-7xl mx-auto h-[52px] sm:h-15 px-4 sm:px-6 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => {
              setActiveTab('library');
              setSelectedAuthorId(null);
            }}
            className="text-lg font-bold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7] whitespace-nowrap shrink-0 min-h-[44px] flex items-center"
          >
            漫境
          </button>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`min-h-[44px] px-1 relative transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-[#1D1D1F] dark:text-white font-semibold'
                      : 'text-[#6E6E73] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-white'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute bottom-2 left-0 right-0 h-0.5 rounded-full bg-[#007AFF]" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setConnectModalOpen(true)}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-[#007AFF] text-white text-xs sm:text-sm font-medium hover:bg-[#0066D6] transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>添加网盘</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 pt-5 pb-24 md:pb-12">
        {/* ================= TAB 1: APPLE BOOKS STYLE LIBRARY ================= */}
        {activeTab === 'library' && (
          <div className="space-y-7">
            {!selectedAuthor ? (
              <>
                {/* Editorial Spotlight Hero: Resume Volume OR Latest New Volume */}
                {!loadingLibrary && (resumeRecord || spotlightAuthor) && !searchQuery.trim() && (
                  <section className="relative overflow-hidden rounded-[28px] bg-[#1C1C1E] text-white border border-black/8 dark:border-white/10">
                    <img
                      src={resolveImageUrl(
                        resumeRecord ? resumeRecord.coverUrl : spotlightAuthor!.coverUrl
                      )}
                      alt=""
                      aria-hidden="true"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-45"
                    />
                    <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/65 to-black/35" />

                    <div className="relative p-5 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
                      <div className="flex items-center gap-4 sm:gap-6 min-w-0">
                        <div className="w-24 sm:w-32 aspect-[3/4] rounded-2xl overflow-hidden shadow-2xl ring-1 ring-white/15 shrink-0 bg-[#2C2C2E]">
                          <img
                            src={resolveImageUrl(
                              resumeRecord ? resumeRecord.coverUrl : spotlightAuthor!.coverUrl
                            )}
                            alt={resumeRecord ? resumeRecord.authorName : spotlightAuthor!.name}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </div>

                        <div className="min-w-0 space-y-2">
                          <div className="flex items-center gap-2 text-xs text-white/75 font-medium">
                            {resumeRecord ? (
                              <>
                                <Clock className="w-3.5 h-3.5 text-[#0A84FF]" />
                                <span>继续上次阅读</span>
                              </>
                            ) : (
                              <span>最新收录卷 · 最新日期优先</span>
                            )}
                          </div>

                          <h1 className="text-xl sm:text-3xl font-bold tracking-tight text-balance truncate">
                            {resumeRecord ? resumeRecord.authorName : spotlightAuthor!.name}
                          </h1>

                          <div className="text-xs sm:text-sm text-white/80 font-mono tabular-nums">
                            {resumeRecord ? (
                              <>
                                {resumeRecord.year} 卷 · 第 {resumeRecord.pageIndex + 1} /{' '}
                                {resumeRecord.totalPages} 页
                              </>
                            ) : (
                              <>
                                {spotlightAuthor!.years[0]?.year ?? ''} 卷 · 最新{' '}
                                {spotlightAuthor!.latestDate ?? '—'} · 共 {spotlightAuthor!.years.length} 卷
                              </>
                            )}
                          </div>

                          {resumeRecord && (
                            <div className="w-48 sm:w-64 h-1.5 rounded-full bg-white/20 overflow-hidden">
                              <div
                                className="h-full bg-[#0A84FF] rounded-full"
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.round(
                                      ((resumeRecord.pageIndex + 1) / Math.max(1, resumeRecord.totalPages)) *
                                        100
                                    )
                                  )}%`,
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 w-full sm:w-auto shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (resumeRecord) {
                              const targetAuthor = authors.find((a) => a.id === resumeRecord.authorId);
                              const targetVol = targetAuthor?.years.find((y) => y.year === resumeRecord.year);
                              if (targetAuthor && targetVol) {
                                openVolumeReader(targetAuthor, targetVol, resumeRecord.pageIndex);
                              }
                            } else if (spotlightAuthor && spotlightAuthor.years[0]) {
                              openVolumeReader(spotlightAuthor, spotlightAuthor.years[0], 0);
                            }
                          }}
                          className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 min-h-[46px] px-6 rounded-2xl bg-white text-[#1D1D1F] text-sm font-semibold hover:opacity-92 transition-all active:scale-[0.98] whitespace-nowrap"
                        >
                          <Play className="w-4 h-4 fill-current" />
                          <span>{resumeRecord ? '继续阅读' : '阅读最新卷'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const id = resumeRecord ? resumeRecord.authorId : spotlightAuthor!.id;
                            setSelectedAuthorId(id);
                          }}
                          className="min-h-[46px] px-4 rounded-2xl bg-white/14 hover:bg-white/22 backdrop-blur-md text-white text-sm font-medium transition-colors whitespace-nowrap"
                        >
                          查看全部卷
                        </button>
                      </div>
                    </div>
                  </section>
                )}

                {/* Toolbar: Filter Tabs + Search + Refresh */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5">
                  <div className="flex items-center gap-1 p-1 rounded-2xl bg-[#E8E8ED] dark:bg-[#1C1C1E] w-full md:w-auto">
                    {(
                      [
                        { id: 'all', label: `全部作者 (${authors.length})` },
                        { id: 'favorites', label: `收藏作者 (${favoriteAuthors.size})` },
                        { id: 'bookmarks', label: `收藏单页 (${starredImageItems.length})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setLibraryFilter(tab.id)}
                        className={`flex-1 md:flex-none min-h-[38px] px-3.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap ${
                          libraryFilter === tab.id
                            ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                            : 'text-[#6E6E73] dark:text-[#98989D]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 w-full md:w-auto">
                    <div className="relative flex-1 md:w-64">
                      <Search className="w-4 h-4 text-[#8E8E93] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="搜索作者或年份卷…"
                        className="w-full min-h-[42px] pl-10 pr-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] text-sm placeholder:text-[#8E8E93] border border-black/6 dark:border-white/8 focus:border-[#007AFF] focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => activeDriveId && void refreshLibrary(activeDriveId)}
                      disabled={loadingLibrary}
                      aria-label="刷新云端目录"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0"
                    >
                      <RefreshCw className={`w-4 h-4 ${loadingLibrary ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* Multi-Drive Selector */}
                {drives.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {drives.map((drive) => {
                      const active = drive.id === activeDriveId;
                      return (
                        <button
                          key={drive.id}
                          type="button"
                          onClick={() => setActiveDriveId(drive.id)}
                          className={`min-h-[38px] px-4 rounded-xl text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[#1D1D1F] dark:bg-[#F5F5F7] text-white dark:text-[#1D1D1F]'
                              : 'bg-white dark:bg-[#1C1C1E] text-[#6E6E73] dark:text-[#AEAEB2] border border-black/6 dark:border-white/8'
                          }`}
                        >
                          {drive.name}
                        </button>
                      );
                    })}
                  </div>
                )}

                {libraryError && (
                  <div className="space-y-3">
                    <div className="rounded-2xl bg-[#FF3B30]/10 p-4 text-sm text-[#FF3B30] flex items-center justify-between gap-3">
                      <span>{libraryError}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!sessionReady) {
                            void connectToSession().catch((err) =>
                              setLibraryError(err instanceof Error ? err.message : '服务初始化失败')
                            );
                          } else if (activeDriveId) {
                            void refreshLibrary(activeDriveId);
                          }
                        }}
                        className="px-3 min-h-[36px] rounded-lg bg-[#FF3B30] text-white text-xs font-medium shrink-0"
                      >
                        重试
                      </button>
                    </div>
                    {(!sessionReady || isNativeApp()) && renderBackendServerCard()}
                  </div>
                )}

                {/* Starred Single Pages Gallery */}
                {libraryFilter === 'bookmarks' ? (
                  starredImageItems.length === 0 ? (
                    <div className="rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 p-12 text-center">
                      <Bookmark className="w-8 h-8 mx-auto text-[#8E8E93] mb-3 opacity-60" />
                      <p className="text-base font-semibold">暂无收藏单页</p>
                      <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-1.5">
                        进入卷内阅读时点击书签，或长按画面中间震动进入多图管理模式批量收藏。
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 sm:gap-4">
                      {starredImageItems.map((img) => {
                        const author = authors.find((a) => a.id === img.authorId);
                        const vol = author?.years.find((y) => y.year === img.year);
                        const fmt = detectImageFormat(img.fileName);
                        return (
                          <button
                            key={img.id}
                            type="button"
                            onClick={() => {
                              if (!author || !vol) return;
                              const sorted = sortMangaImages(vol.images, settings.defaultSort);
                              const idx = Math.max(0, sorted.findIndex((x) => x.id === img.id));
                              openVolumeReader(author, vol, idx);
                            }}
                            className="group text-left rounded-2xl overflow-hidden bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8"
                          >
                            <div className="relative aspect-[3/4] bg-[#E5E5EA] dark:bg-[#2C2C2E] overflow-hidden">
                              <img
                                src={resolveImageUrl(img.thumbUrl)}
                                alt={img.fileName}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                              />
                              <div className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/55 backdrop-blur-sm flex items-center justify-center text-[#FF9F0A]">
                                <Bookmark className="w-3.5 h-3.5 fill-current" />
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-xs font-semibold truncate">{img.authorName}</div>
                              <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] truncate">
                                {img.year} 卷 · {img.datePrefix ?? '—'} · {fmt.format}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )
                ) : loadingLibrary ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-5">
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-3 border border-black/5 dark:border-white/8 animate-pulse"
                      >
                        <div className="aspect-[3/4] rounded-2xl bg-[#E5E5EA] dark:bg-[#2C2C2E]" />
                        <div className="h-4 w-2/3 mt-3 rounded bg-[#E5E5EA] dark:bg-[#2C2C2E]" />
                        <div className="h-3 w-1/2 mt-2 rounded bg-[#E5E5EA] dark:bg-[#2C2C2E]" />
                      </div>
                    ))}
                  </div>
                ) : filteredAuthors.length === 0 ? (
                  <div className="rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 p-12 text-center">
                    <p className="text-base font-semibold">
                      {libraryFilter === 'favorites' ? '还没有收藏任何作者' : '未找到匹配的作者目录'}
                    </p>
                    <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-1.5">
                      {libraryFilter === 'favorites'
                        ? '点击作者卡片右上角心形图标即可加入收藏书架。'
                        : '请确认网盘结构为「根目录 / 作者名 / 年份文件夹 / 图片」，或清空搜索词。'}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-5">
                    {filteredAuthors.map((author) => {
                      const isFav = favoriteAuthors.has(author.id);
                      return (
                        <div
                          key={author.id}
                          className="group relative rounded-3xl bg-white dark:bg-[#1C1C1E] p-3 border border-black/6 dark:border-white/8 hover:border-black/15 dark:hover:border-white/18 transition-all"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedAuthorId(author.id)}
                            className="w-full text-left"
                          >
                            <div className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-[#E5E5EA] dark:bg-[#2C2C2E]">
                              {author.coverUrl ? (
                                <img
                                  src={resolveImageUrl(author.coverUrl)}
                                  alt={author.name}
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-[#8E8E93]">
                                  <ImageOff className="w-7 h-7" />
                                </div>
                              )}
                              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-3 py-2.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-white/95">
                                <span>{author.latestDate ?? '最新'}</span>
                                <span>{author.years.length} 卷</span>
                              </div>
                            </div>

                            <div className="pt-3 px-1">
                              <h3 className="text-sm sm:text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                {author.name}
                              </h3>
                              <div className="mt-1 text-xs text-[#6E6E73] dark:text-[#98989D] font-mono tabular-nums truncate">
                                共 {author.years.length} 卷 · {author.totalImages} 页
                              </div>
                            </div>
                          </button>

                          <button
                            type="button"
                            aria-label={isFav ? '取消收藏作者' : '收藏作者'}
                            onClick={() => toggleFavoriteAuthor(author.id)}
                            className="absolute top-5 right-5 min-h-[38px] min-w-[38px] rounded-full bg-black/45 backdrop-blur-md flex items-center justify-center text-white hover:bg-black/65 transition-colors"
                          >
                            <Heart
                              className={`w-4 h-4 ${isFav ? 'fill-[#FF375F] text-[#FF375F]' : ''}`}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              /* ================= LEVEL 2: AUTHOR -> CLEAN VOLUME SHELF (1 FOLDER = 1 VOLUME) ================= */
              <div className="space-y-6">
                {/* Back & Favorite */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedAuthorId(null)}
                    className="inline-flex items-center gap-1 min-h-[44px] text-sm font-medium text-[#007AFF] hover:opacity-80 whitespace-nowrap"
                  >
                    <ChevronLeft className="w-5 h-5" />
                    <span>全部作者</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleFavoriteAuthor(selectedAuthor.id)}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 text-xs font-medium"
                  >
                    <Heart
                      className={`w-4 h-4 ${
                        favoriteAuthors.has(selectedAuthor.id)
                          ? 'fill-[#FF375F] text-[#FF375F]'
                          : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                      }`}
                    />
                    <span>{favoriteAuthors.has(selectedAuthor.id) ? '已收藏' : '收藏作者'}</span>
                  </button>
                </div>

                {/* Apple Books-Style Blurred Author Header */}
                <section className="relative overflow-hidden rounded-[28px] bg-[#1C1C1E] text-white border border-black/8 dark:border-white/10">
                  <img
                    src={resolveImageUrl(selectedAuthor.coverUrl)}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-45"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/60 to-black/35" />

                  <div className="relative p-5 sm:p-7 flex flex-col sm:flex-row items-start sm:items-end justify-between gap-5">
                    <div className="flex items-center gap-4 sm:gap-5 min-w-0">
                      <div className="w-22 sm:w-28 aspect-[3/4] rounded-2xl overflow-hidden shadow-2xl ring-1 ring-white/15 shrink-0 bg-[#2C2C2E]">
                        <img
                          src={resolveImageUrl(selectedAuthor.coverUrl)}
                          alt={selectedAuthor.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 space-y-1.5">
                        <h1 className="text-xl sm:text-2xl font-bold tracking-tight truncate">
                          {selectedAuthor.name}
                        </h1>
                        <div className="text-xs sm:text-sm text-white/80 font-mono tabular-nums">
                          共 {selectedAuthor.years.length} 卷 · {selectedAuthor.totalImages} 页 · 最新{' '}
                          {selectedAuthor.latestDate ?? '—'}
                        </div>
                        <p className="text-[11px] text-white/60 font-mono truncate">
                          {selectedAuthor.path}
                        </p>
                      </div>
                    </div>

                    {sortedAuthorVolumes[0] && (
                      <button
                        type="button"
                        onClick={() => {
                          if (authorLatestReadVolume) {
                            openVolumeReader(
                              selectedAuthor,
                              authorLatestReadVolume.volume,
                              authorLatestReadVolume.record.pageIndex
                            );
                          } else {
                            openVolumeReader(selectedAuthor, sortedAuthorVolumes[0], 0);
                          }
                        }}
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[46px] px-6 rounded-2xl bg-white text-[#1D1D1F] text-sm font-semibold hover:opacity-92 transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        <span>
                          {authorLatestReadVolume
                            ? `继续 ${authorLatestReadVolume.volume.year} 卷`
                            : `开始阅读 ${sortedAuthorVolumes[0].year} 卷`}
                        </span>
                      </button>
                    )}
                  </div>
                </section>

                {/* Volume Shelf Toolbar */}
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold tracking-tight">
                      分卷目录（{sortedAuthorVolumes.length} 卷）
                    </h2>
                    <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                      每个年份文件夹独立成卷，点击对应分卷即可进入阅读；阅读时长按画面中间可缩小多图管理
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setVolumeSortDesc((v) => !v)}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 text-xs font-medium whitespace-nowrap"
                    >
                      {volumeSortDesc ? (
                        <ArrowDownWideNarrow className="w-3.5 h-3.5 text-[#007AFF]" />
                      ) : (
                        <ArrowUpNarrowWide className="w-3.5 h-3.5 text-[#007AFF]" />
                      )}
                      <span>{volumeSortDesc ? '新卷在前' : '旧卷在前'}</span>
                    </button>

                    <div className="flex items-center p-0.5 rounded-xl bg-[#E8E8ED] dark:bg-[#1C1C1E]">
                      <button
                        type="button"
                        onClick={() => setVolumeLayout('grid')}
                        aria-label="封面卷架视图"
                        className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg transition-colors ${
                          volumeLayout === 'grid'
                            ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                            : 'text-[#6E6E73] dark:text-[#98989D]'
                        }`}
                      >
                        <LayoutGrid className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setVolumeLayout('list')}
                        aria-label="紧凑列表视图"
                        className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg transition-colors ${
                          volumeLayout === 'list'
                            ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                            : 'text-[#6E6E73] dark:text-[#98989D]'
                        }`}
                      >
                        <List className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Clean Volume Shelf: Grid OR Compact List (Zero Flattened Images!) */}
                {volumeLayout === 'grid' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 sm:gap-5">
                    {sortedAuthorVolumes.map((vol) => {
                      const progress = historyMap[`${activeDriveId}::${selectedAuthor.id}::${vol.year}`];
                      const pct =
                        progress && vol.imageCount > 0
                          ? Math.min(100, Math.round(((progress.pageIndex + 1) / vol.imageCount) * 100))
                          : 0;

                      return (
                        <button
                          key={vol.folderId}
                          type="button"
                          onClick={() => openVolumeReader(selectedAuthor, vol)}
                          className="group text-left rounded-3xl bg-white dark:bg-[#1C1C1E] p-2.5 border border-black/6 dark:border-white/8 hover:border-black/18 dark:hover:border-white/20 transition-all active:scale-[0.98]"
                        >
                          <div className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-[#E5E5EA] dark:bg-[#2C2C2E] shadow-sm">
                            {vol.coverUrl ? (
                              <img
                                src={resolveImageUrl(vol.coverUrl)}
                                alt={`${vol.year} 卷封面`}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-[#8E8E93]">
                                <Folder className="w-8 h-8" />
                              </div>
                            )}

                            {/* Reading progress thin bar on cover bottom */}
                            {pct > 0 && (
                              <div className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                                <div
                                  className="h-full bg-[#0A84FF]"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                          </div>

                          <div className="pt-3 px-1 pb-0.5">
                            <div className="flex items-baseline justify-between gap-2">
                              <h3 className="text-base font-bold font-mono tabular-nums truncate">
                                {vol.year} 卷
                              </h3>
                              <span className="text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] shrink-0">
                                {vol.imageCount} 页
                              </span>
                            </div>
                            <div className="mt-1 text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] truncate">
                              {progress
                                ? `已读 ${progress.pageIndex + 1}/${vol.imageCount} 页`
                                : `最新 ${vol.latestDate ?? '—'}`}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/6 dark:border-white/8 divide-y divide-black/6 dark:divide-white/8 overflow-hidden">
                    {sortedAuthorVolumes.map((vol) => {
                      const progress = historyMap[`${activeDriveId}::${selectedAuthor.id}::${vol.year}`];
                      return (
                        <button
                          key={vol.folderId}
                          type="button"
                          onClick={() => openVolumeReader(selectedAuthor, vol)}
                          className="w-full px-4 py-3.5 flex items-center gap-4 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.03] transition-colors"
                        >
                          <div className="w-12 aspect-[3/4] rounded-xl overflow-hidden bg-[#E5E5EA] dark:bg-[#2C2C2E] shrink-0">
                            {vol.coverUrl ? (
                              <img
                                src={resolveImageUrl(vol.coverUrl)}
                                alt={`${vol.year} 卷`}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-[#8E8E93]">
                                <Folder className="w-5 h-5" />
                              </div>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="text-base font-semibold font-mono tabular-nums">
                              {vol.year} 卷
                            </div>
                            <div className="mt-0.5 text-xs font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] truncate">
                              最新 {vol.latestDate ?? '—'} · 共 {vol.imageCount} 页
                              {progress ? ` · 已读至第 ${progress.pageIndex + 1} 页` : ''}
                            </div>
                          </div>

                          <ChevronRight className="w-4 h-4 text-[#8E8E93] shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 2: CLOUD DRIVES ================= */}
        {activeTab === 'drives' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">云端网盘管理</h1>
                <p className="mt-1 text-sm text-[#6E6E73] dark:text-[#98989D]">
                  漫画全部保存在云端，零手机存储占用。支持夸克、百度、Google Drive 及 AList / WebDAV。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-2xl bg-[#007AFF] text-white text-sm font-medium hover:bg-[#0066D6] whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>连接新网盘</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {drives.map((drive) => {
                const isActive = drive.id === activeDriveId;
                return (
                  <div
                    key={drive.id}
                    className={`rounded-3xl bg-white dark:bg-[#1C1C1E] p-5 border transition-colors ${
                      isActive ? 'border-[#007AFF]' : 'border-black/6 dark:border-white/8'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-[#007AFF]/12 text-[#007AFF] flex items-center justify-center shrink-0">
                          <HardDrive className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-base font-semibold truncate">{drive.name}</h2>
                          <div className="text-xs text-[#6E6E73] dark:text-[#98989D] truncate mt-0.5">
                            {PROVIDER_LABELS[drive.provider] ?? drive.provider} · {drive.accountLabel}
                          </div>
                        </div>
                      </div>
                      {!drive.isDemo && (
                        <button
                          type="button"
                          onClick={() => void handleDisconnectDrive(drive.id)}
                          aria-label="断开连接"
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#FF3B30] hover:bg-[#FF3B30]/10"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="mt-4 pt-3.5 border-t border-black/6 dark:border-white/8 flex items-center justify-between gap-3">
                      <span className="text-xs font-mono text-[#8E8E93] truncate">
                        根目录：{drive.rootPath}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveDriveId(drive.id);
                          setActiveTab('library');
                        }}
                        className="inline-flex items-center gap-1 min-h-[38px] px-3.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-xs font-medium whitespace-nowrap shrink-0"
                      >
                        <span>{isActive ? '进入书库' : '切换至此网盘'}</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-6 border border-black/6 dark:border-white/8 space-y-3">
              <h2 className="text-base font-semibold">目录结构与分卷规则说明</h2>
              <p className="text-sm text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                自动将「作者」下的每个年份文件夹识别为独立的一「卷」，支持{' '}
                <code className="font-mono text-xs text-[#1D1D1F] dark:text-white">
                  WEBP / GIF / JPG / PNG / AVIF / HEIC / JXL
                </code>{' '}
                原图直出；点击分卷后才加载图片，并按文件名日期前缀（如{' '}
                <code className="font-mono text-xs">2026.12.24</code>）最新优先排列：
              </p>
              <pre className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E] p-4 text-xs font-mono text-[#1D1D1F] dark:text-[#E5E5EA] overflow-x-auto leading-relaxed">
{`/漫画根目录
├── 作者名 A
│   ├── 2026  ← 显示为「2026 卷」
│   │   ├── 2026.12.24_新作_01.webp  ← 点进卷后排在最前
│   │   ├── 2026.12.24_新作_02.gif   ← 原帧动图直出
│   │   └── 2026.11.18_旧作_01.jpg
│   └── 2025  ← 显示为「2025 卷」
│       └── 2025.12.30_完结篇_01.avif`}
              </pre>
            </section>
          </div>
        )}

        {/* ================= TAB 3: SETTINGS & ANTI-RISK-CONTROL ================= */}
        {activeTab === 'settings' && (
          <div className="space-y-6 max-w-3xl">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                阅读体验与防风控引擎
              </h1>
              <p className="mt-1 text-sm text-[#6E6E73] dark:text-[#98989D]">
                自由配置 NAS 服务端连接、长按震动、翻页模式、防风控并发限速与服务端内存缓存。
              </p>
            </div>

            {renderBackendServerCard()}

            <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-5 border border-black/6 dark:border-white/8 space-y-4">
              <div className="flex items-center gap-2.5">
                <Sun className="w-4 h-4 text-[#007AFF]" />
                <h2 className="text-base font-semibold">界面主题</h2>
              </div>
              <div className="grid grid-cols-3 gap-2 p-1 rounded-2xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                {(
                  [
                    { id: 'light', label: '浅色纯净', icon: <Sun className="w-3.5 h-3.5" /> },
                    { id: 'dark', label: 'OLED 纯黑', icon: <Moon className="w-3.5 h-3.5" /> },
                    { id: 'system', label: '跟随系统', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateSettings({ theme: opt.id })}
                    className={`flex items-center justify-center gap-1.5 min-h-[42px] rounded-xl text-xs font-medium transition-all whitespace-nowrap ${
                      settings.theme === opt.id
                        ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                        : 'text-[#6E6E73] dark:text-[#98989D]'
                    }`}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-5 border border-black/6 dark:border-white/8 space-y-5">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#34C759]" />
                <h2 className="text-base font-semibold">网盘防风控加载策略</h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'safe',
                      title: '极稳防风控',
                      desc: '1 并发 · 260ms 抖动 · 适合夸克/百度长时间连看',
                    },
                    {
                      id: 'balanced',
                      title: '均衡推荐',
                      desc: '2 并发 · 130ms 抖动 · 丝滑与安全兼顾',
                    },
                    {
                      id: 'fast',
                      title: '极速预载',
                      desc: '4 并发 · 65ms 抖动 · 适合 AList / 私有 NAS',
                    },
                  ] as const
                ).map((p) => {
                  const active = settings.protectionProfile === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void handleProfileChange(p.id)}
                      className={`text-left p-3.5 rounded-2xl border transition-all ${
                        active
                          ? 'border-[#007AFF] bg-[#007AFF]/8 dark:bg-[#0A84FF]/14'
                          : 'border-black/8 dark:border-white/10'
                      }`}
                    >
                      <div className="text-sm font-semibold">{p.title}</div>
                      <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] mt-1 leading-snug">
                        {p.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-4 pt-2 border-t border-black/6 dark:border-white/8">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium">向前滑动预加载页数</div>
                    <div className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                      后台提前解码后续图片，上下滑动丝滑零卡顿
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="range"
                      min={1}
                      max={6}
                      value={settings.preloadAhead}
                      onChange={(e) => updateSettings({ preloadAhead: Number(e.target.value) })}
                      className="w-24 accent-[#007AFF]"
                    />
                    <span className="text-xs font-mono tabular-nums w-8 text-right">
                      {settings.preloadAhead} 页
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium flex items-center gap-1.5">
                      <Vibrate className="w-3.5 h-3.5 text-[#007AFF]" />
                      <span>阅读时长按中间震动 → 缩小多图管理</span>
                    </div>
                    <div className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                      震动后自动缩小并展示多图网格，多选删除更直观
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.hapticFeedback}
                    onClick={() => {
                      const next = !settings.hapticFeedback;
                      updateSettings({ hapticFeedback: next });
                      if (next) void triggerHapticImpact('MEDIUM', true);
                    }}
                    className={`w-12 h-7 rounded-full p-0.5 transition-colors shrink-0 ${
                      settings.hapticFeedback ? 'bg-[#34C759]' : 'bg-[#D1D1D6] dark:bg-[#3A3A3C]'
                    }`}
                  >
                    <span
                      className={`block w-6 h-6 rounded-full bg-white shadow transition-transform ${
                        settings.hapticFeedback ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 pt-3 border-t border-black/6 dark:border-white/8">
                  <div>
                    <div className="text-sm font-medium">
                      双通道缩略图代理 + 11 页 iOS 虚拟内存窗口
                    </div>
                    <div className="text-xs font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                      服务端缓存 {telemetry?.cacheEntries ?? 0} 张 ·{' '}
                      {formatFileSize(telemetry?.cacheBytesUsed ?? 0)} / 64 MB · 零手机存储
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await clearEngineCache();
                      setTelemetry(res.telemetry);
                      showToast('已释放服务端内存图片缓存');
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-xs font-medium hover:opacity-90 whitespace-nowrap"
                  >
                    清空缓存
                  </button>
                </div>
              </div>
            </section>

            <div className="sm:max-w-xs">
              <PWAInstallButton />
            </div>
          </div>
        )}

        {/* ================= TAB 4: iOS IPA / Android APK / FORMATS ================= */}
        {activeTab === 'mobile' && <MobileDeployPanel />}
      </main>

      {/* Mobile Ergonomic Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 pb-safe bg-white/90 dark:bg-[#111113]/90 backdrop-blur-xl border-t border-black/8 dark:border-white/10">
        <div className="grid grid-cols-4 h-14 items-center">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-[#007AFF]' : 'text-[#8E8E93]'
                }`}
              >
                {item.icon}
                <span className="text-[10px] font-medium tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <ConnectDriveModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        onConnected={(drive) => void handleDriveConnected(drive)}
      />

      {readerState && (
        <MangaReader
          key={`${readerState.authorId}::${readerState.year}`}
          title={readerState.title}
          subtitle={readerState.subtitle}
          images={readerImages}
          initialIndex={readerState.initialIndex}
          settings={settings}
          bookmarkedIds={bookmarkedPages}
          prevVolume={activeReaderNeighbors.prevVolume}
          nextVolume={activeReaderNeighbors.nextVolume}
          onSwitchVolume={(vol) => {
            if (!activeReaderNeighbors.author) return;
            openVolumeReader(activeReaderNeighbors.author, vol, 0);
          }}
          onToggleBookmarks={togglePageBookmarks}
          onUpdateSettings={updateSettings}
          onProgressChange={handleReaderProgress}
          onClose={() => setReaderState(null)}
          onDeleteImages={handleBatchDelete}
        />
      )}

      {/* Floating Apple-Style Toast with Optional Undo */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] flex items-center gap-3 rounded-2xl bg-[#1D1D1F]/95 dark:bg-[#2C2C2E]/95 backdrop-blur-xl text-white px-4 py-3 shadow-2xl border border-white/10 text-xs sm:text-sm">
          <span className="truncate">{toast.message}</span>
          {toast.undoIds && toast.undoIds.length > 0 && (
            <button
              type="button"
              onClick={() => void handleUndoDelete()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0A84FF] text-white text-xs font-semibold shrink-0 hover:bg-[#007AFF]"
            >
              <RotateCcw className="w-3 h-3" />
              <span>撤销</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
