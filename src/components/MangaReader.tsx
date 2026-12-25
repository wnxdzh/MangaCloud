import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowRight,
  ArrowUpNarrowWide,
  BookOpen,
  Bookmark,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Grid,
  ImageOff,
  Info,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  Rows3,
  SlidersHorizontal,
  Trash2,
  Vibrate,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  MangaImageItem,
  ReaderBackdrop,
  ReaderSettings,
  ReadingMode,
  SortMode,
  YearFolder,
} from '../types';
import { formatFileSize, sortMangaImages } from '../utils/dateSort';
import {
  detectImageFormat,
  triggerHapticImpact,
  triggerHapticSelection,
} from '../utils/haptics';
import { resolveImageUrlAsync } from '../services/api';
import { CloudImage } from './CloudImage';

interface MangaReaderProps {
  title: string;
  subtitle: string;
  images: MangaImageItem[];
  initialIndex?: number;
  settings: ReaderSettings;
  bookmarkedIds: Set<string>;
  prevVolume?: YearFolder | null;
  nextVolume?: YearFolder | null;
  onSwitchVolume?: (volume: YearFolder) => void;
  onToggleBookmarks: (ids: string[]) => void;
  onUpdateSettings: (patch: Partial<ReaderSettings>) => void;
  onProgressChange: (pageIndex: number, totalPages: number) => void;
  onClose: () => void;
  onDeleteImages: (items: MangaImageItem[]) => Promise<void>;
}

// Keep at most 11 decoded <img> textures mounted in iOS WebKit GPU memory at once
const VIRTUAL_WINDOW_BEHIND = 4;
const VIRTUAL_WINDOW_AHEAD = 6;

const WIDTH_CLASS_MAP: Record<ReaderSettings['imageWidthMode'], string> = {
  full: 'max-w-full sm:max-w-3xl',
  fit: 'max-w-2xl',
  compact: 'max-w-xl',
};

const BACKDROP_CLASS_MAP: Record<ReaderBackdrop, string> = {
  oled: 'bg-black text-[#F5F5F7]',
  slate: 'bg-[#161618] text-[#F5F5F7]',
  paper: 'bg-[#F4EFE6] text-[#2C241B]',
  white: 'bg-[#F5F5F7] text-[#1D1D1F]',
};

const READING_MODE_LABELS: Record<ReadingMode, string> = {
  vertical: '竖屏条漫',
  single_rtl: '日漫单页',
  single_ltr: '国漫单页',
  double_spread: '双页跨页',
};

export const MangaReader: React.FC<MangaReaderProps> = ({
  title,
  subtitle,
  images,
  initialIndex = 0,
  settings,
  bookmarkedIds,
  prevVolume = null,
  nextVolume = null,
  onSwitchVolume,
  onToggleBookmarks,
  onUpdateSettings,
  onProgressChange,
  onClose,
  onDeleteImages,
}) => {
  const [sortMode, setSortMode] = useState<SortMode>(settings.defaultSort);
  const [viewMode, setViewMode] = useState<'reader' | 'grid'>('reader');
  const [gridDense, setGridDense] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const [dateDrawerOpen, setDateDrawerOpen] = useState(false);
  const [inspectorItem, setInspectorItem] = useState<MangaImageItem | null>(null);

  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [manageMode, setManageMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [brokenIds, setBrokenIds] = useState<Set<string>>(new Set());
  const [loadedIds, setLoadedIds] = useState<Set<string>>(new Set());
  const [aspectMap, setAspectMap] = useState<Record<string, number>>({});

  // Double-tap zoom state
  const [zoomedId, setZoomedId] = useState<string | null>(null);
  const [zoomOrigin, setZoomOrigin] = useState<{ x: number; y: number }>({ x: 50, y: 50 });

  // Long-press haptic visual cue
  const [pressRing, setPressRing] = useState<{ x: number; y: number } | null>(null);
  const [hapticNotice, setHapticNotice] = useState<string | null>(null);

  // Auto-scroll active state
  const [autoScrolling, setAutoScrolling] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const gridItemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const viewBeforeManageRef = useRef<'reader' | 'grid'>('reader');
  const preloadedSet = useRef<Set<string>>(new Set());
  const longPressTimer = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<{ time: number; id: string }>({ time: 0, id: '' });
  const touchSwipeStart = useRef<{ x: number; y: number } | null>(null);

  const sortedImages = useMemo(() => sortMangaImages(images, sortMode), [images, sortMode]);
  const currentItem = sortedImages[currentIndex] ?? null;
  const currentFmt = currentItem ? detectImageFormat(currentItem.fileName) : null;

  // Date-grouped sections for the zoomed-out multi-image grid
  const dateGroupedGrid = useMemo(() => {
    const groups: Array<{
      dateKey: string;
      items: Array<{ img: MangaImageItem; index: number }>;
    }> = [];
    const map = new Map<
      string,
      { dateKey: string; items: Array<{ img: MangaImageItem; index: number }> }
    >();
    sortedImages.forEach((img, index) => {
      const key = img.datePrefix ?? `${img.year} · 未标注日期`;
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { dateKey: key, items: [] };
        map.set(key, bucket);
        groups.push(bucket);
      }
      bucket.items.push({ img, index });
    });
    return groups;
  }, [sortedImages]);

  // Month -> Date quick-jump index for large volumes
  const monthDateIndex = useMemo(() => {
    const months: Array<{
      monthKey: string;
      monthLabel: string;
      totalPages: number;
      dates: Array<{
        dateKey: string;
        startIndex: number;
        endIndex: number;
        count: number;
        thumbUrl: string;
      }>;
    }> = [];
    const monthMap = new Map<string, (typeof months)[number]>();

    dateGroupedGrid.forEach((group) => {
      const first = group.items[0];
      const last = group.items[group.items.length - 1];
      if (!first || !last) return;
      const prefix = first.img.datePrefix;
      let monthKey = 'undated';
      let monthLabel = `${first.img.year} 卷 · 未标注日期`;
      if (prefix && /^\d{4}\.\d{2}/.test(prefix)) {
        const [y, m] = prefix.split('.');
        monthKey = `${y}.${m}`;
        monthLabel = `${y}年${Number(m)}月`;
      }

      let mBucket = monthMap.get(monthKey);
      if (!mBucket) {
        mBucket = { monthKey, monthLabel, totalPages: 0, dates: [] };
        monthMap.set(monthKey, mBucket);
        months.push(mBucket);
      }
      mBucket.totalPages += group.items.length;
      mBucket.dates.push({
        dateKey: group.dateKey,
        startIndex: first.index,
        endIndex: last.index,
        count: group.items.length,
        thumbUrl: first.img.thumbUrl,
      });
    });

    return months;
  }, [dateGroupedGrid]);

  // Report reading progress back to library
  useEffect(() => {
    if (sortedImages.length > 0) {
      onProgressChange(currentIndex, sortedImages.length);
    }
  }, [currentIndex, sortedImages.length, onProgressChange]);

  // Keep selectedIds synced after deletion
  useEffect(() => {
    const valid = new Set(sortedImages.map((i) => i.id));
    setSelectedIds((prev) => {
      const next = new Set<string>();
      prev.forEach((id) => {
        if (valid.has(id)) next.add(id);
      });
      return next;
    });
    if (currentIndex >= sortedImages.length && sortedImages.length > 0) {
      setCurrentIndex(sortedImages.length - 1);
    }
  }, [sortedImages, currentIndex]);

  // Lock background page scroll while reader is mounted
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Auto-clear brief haptic cue banner
  useEffect(() => {
    if (!hapticNotice) return;
    const t = window.setTimeout(() => setHapticNotice(null), 2400);
    return () => window.clearTimeout(t);
  }, [hapticNotice]);

  // Smooth requestAnimationFrame auto-scroll in vertical mode
  useEffect(() => {
    if (!autoScrolling || settings.readingMode !== 'vertical' || viewMode !== 'reader' || manageMode) {
      return;
    }
    let rafId = 0;
    const pxPerFrame = Math.max(0.6, settings.autoScrollSpeed * 0.85);
    const tick = () => {
      const el = scrollContainerRef.current;
      if (el) {
        el.scrollTop += pxPerFrame;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
          setAutoScrolling(false);
          return;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoScrolling, settings.readingMode, settings.autoScrollSpeed, viewMode, manageMode]);

  const jumpToPage = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(sortedImages.length - 1, idx));
      setCurrentIndex(clamped);
      setZoomedId(null);
      if (settings.readingMode === 'vertical') {
        const el = itemRefs.current.get(clamped);
        if (el) {
          el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'start' });
        }
      }
    },
    [sortedImages.length, settings.readingMode]
  );

  const exitManageMode = useCallback(() => {
    setManageMode(false);
    setSelectedIds(new Set());
    const restoreView = viewBeforeManageRef.current;
    setViewMode(restoreView);
    if (restoreView === 'reader' && settings.readingMode === 'vertical') {
      requestAnimationFrame(() => {
        const el = itemRefs.current.get(currentIndex);
        if (el) {
          el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'start' });
        }
      });
    }
  }, [currentIndex, settings.readingMode]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inspectorItem) setInspectorItem(null);
        else if (confirmOpen) setConfirmOpen(false);
        else if (dateDrawerOpen) setDateDrawerOpen(false);
        else if (settingsSheetOpen) setSettingsSheetOpen(false);
        else if (manageMode) exitManageMode();
        else onClose();
      } else if (settings.readingMode !== 'vertical' && viewMode === 'reader') {
        const step = settings.readingMode === 'double_spread' ? 2 : 1;
        if (e.key === 'ArrowRight') {
          jumpToPage(settings.readingMode === 'single_rtl' ? currentIndex - step : currentIndex + step);
        } else if (e.key === 'ArrowLeft') {
          jumpToPage(settings.readingMode === 'single_rtl' ? currentIndex + step : currentIndex - step);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    inspectorItem,
    confirmOpen,
    dateDrawerOpen,
    settingsSheetOpen,
    manageMode,
    exitManageMode,
    onClose,
    settings.readingMode,
    viewMode,
    currentIndex,
    jumpToPage,
  ]);

  // IntersectionObserver + O(log N) rAF scroll fallback for deterministic iOS virtual window sync
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (viewMode !== 'reader' || settings.readingMode !== 'vertical' || !container) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        let bestIdx = -1;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio > bestRatio) {
            const idx = Number((entry.target as HTMLElement).dataset.pageIndex);
            if (!Number.isNaN(idx)) {
              bestRatio = entry.intersectionRatio;
              bestIdx = idx;
            }
          }
        }
        if (bestIdx >= 0) setCurrentIndex(bestIdx);
      },
      { root: container, threshold: [0.25, 0.5, 0.75] }
    );

    itemRefs.current.forEach((el) => observer.observe(el));

    // O(log N) binary search over mounted page frames on fast iOS momentum flicks
    let rafPending = false;
    const syncNearestIndex = () => {
      rafPending = false;
      const count = sortedImages.length;
      if (count === 0) return;
      const midY = container.clientHeight * 0.45;
      let lo = 0;
      let hi = count - 1;
      let best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const el = itemRefs.current.get(mid);
        if (!el) break;
        const rect = el.getBoundingClientRect();
        if (rect.top <= midY && rect.bottom >= midY) {
          best = mid;
          break;
        }
        if (rect.top > midY) {
          hi = mid - 1;
        } else {
          best = mid;
          lo = mid + 1;
        }
      }
      setCurrentIndex((prev) => (prev === best ? prev : best));
    };

    const onScroll = () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(syncNearestIndex);
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', onScroll);
    };
  }, [sortedImages, viewMode, settings.readingMode]);

  // Predictive Anti-Risk-Control Preloader
  useEffect(() => {
    if (sortedImages.length === 0) return;
    const lookAhead = Math.max(1, Math.min(6, settings.preloadAhead));
    const maxConc = Math.max(1, Math.min(4, settings.maxConcurrent));
    const targets: string[] = [];

    for (let offset = 1; offset <= lookAhead; offset++) {
      const candidate = sortedImages[currentIndex + offset];
      if (!candidate) break;
      const raw = candidate.imageUrl;
      if (raw && !preloadedSet.current.has(raw)) targets.push(raw);
    }
    if (targets.length === 0) return;

    let cancelled = false;
    let cursor = 0;
    const worker = async () => {
      while (!cancelled && cursor < targets.length) {
        const raw = targets[cursor++];
        if (preloadedSet.current.has(raw)) continue;
        preloadedSet.current.add(raw);
        try {
          const url = await resolveImageUrlAsync(raw);
          if (cancelled || !url) continue;
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.referrerPolicy = 'no-referrer';
            img.decoding = 'async';
            img.onload = () => {
              if (typeof img.decode === 'function') {
                img.decode().catch(() => {}).finally(resolve);
              } else {
                resolve();
              }
            };
            img.onerror = () => resolve();
            img.src = url;
          });
        } catch {
          // Ignore transient preload error
        }
      }
    };
    const runners = Array.from({ length: Math.min(maxConc, targets.length) }, () => worker());
    void Promise.all(runners);
    return () => {
      cancelled = true;
    };
  }, [currentIndex, sortedImages, settings.preloadAhead, settings.maxConcurrent]);

  // Scroll to initial index on mount
  useEffect(() => {
    if (initialIndex > 0 && settings.readingMode === 'vertical') {
      const raf = requestAnimationFrame(() => jumpToPage(initialIndex));
      return () => cancelAnimationFrame(raf);
    }
  }, [initialIndex, jumpToPage, settings.readingMode]);

  /**
   * Enter Management Mode with haptic vibration AND automatically shrink into
   * multi-column thumbnail grid showing multiple images at once, scrolled right
   * to the page the user long-pressed!
   */
  const enterManageModeWithHaptic = useCallback(
    async (initialId?: string) => {
      setPressRing(null);
      setAutoScrolling(false);
      setZoomedId(null);
      viewBeforeManageRef.current = viewMode;
      setViewMode('grid');
      setManageMode(true);
      setHudVisible(true);
      setSettingsSheetOpen(false);

      const anchorId = initialId ?? currentItem?.id;
      if (initialId) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.add(initialId);
          return next;
        });
      }

      if (anchorId) {
        requestAnimationFrame(() => {
          const gridEl = gridItemRefs.current.get(anchorId);
          if (gridEl) {
            gridEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
      }

      const mode = await triggerHapticImpact('MEDIUM', settings.hapticFeedback);
      setHapticNotice(
        mode === 'native' || mode === 'web'
          ? '已震动提示 · 已缩小为多图管理视图'
          : '已缩小为多图管理视图（安装 IPA / APK 同步触发物理震动）'
      );
    },
    [settings.hapticFeedback, viewMode, currentItem]
  );

  const toggleSelect = useCallback(
    (id: string) => {
      void triggerHapticSelection(settings.hapticFeedback);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [settings.hapticFeedback]
  );

  // Center-zone long-press handler in reading view (avoids iOS edge-swipe conflict)
  const handlePointerDown = (e: React.PointerEvent, id: string, requireCenter = false) => {
    if (manageMode || e.button === 2) return;
    if (requireCenter) {
      const ratioX = e.clientX / Math.max(1, window.innerWidth);
      if (ratioX < 0.14 || ratioX > 0.86) return;
    }
    pressOrigin.current = { x: e.clientX, y: e.clientY };
    setPressRing({ x: e.clientX, y: e.clientY });
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      void enterManageModeWithHaptic(id);
    }, 420);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!pressOrigin.current || longPressTimer.current === null) return;
    const dx = Math.abs(e.clientX - pressOrigin.current.x);
    const dy = Math.abs(e.clientY - pressOrigin.current.y);
    if (dx > 12 || dy > 12) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
      setPressRing(null);
    }
  };

  const cancelLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    setPressRing(null);
    pressOrigin.current = null;
  };

  const handlePageTap = (e: React.MouseEvent, item: MangaImageItem) => {
    e.stopPropagation();
    if (manageMode) {
      toggleSelect(item.id);
      return;
    }

    const now = Date.now();
    if (
      settings.doubleTapZoom &&
      lastTapRef.current.id === item.id &&
      now - lastTapRef.current.time < 280
    ) {
      lastTapRef.current = { time: 0, id: '' };
      if (zoomedId === item.id) {
        setZoomedId(null);
      } else {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = Math.max(10, Math.min(90, ((e.clientX - rect.left) / rect.width) * 100));
        const y = Math.max(10, Math.min(90, ((e.clientY - rect.top) / rect.height) * 100));
        setZoomOrigin({ x, y });
        setZoomedId(item.id);
      }
      return;
    }
    lastTapRef.current = { time: now, id: item.id };

    if (settings.readingMode !== 'vertical' && viewMode === 'reader' && !zoomedId) {
      const ratioX = e.clientX / window.innerWidth;
      const step = settings.readingMode === 'double_spread' ? 2 : 1;
      if (ratioX < 0.28) {
        jumpToPage(settings.readingMode === 'single_rtl' ? currentIndex + step : currentIndex - step);
        return;
      }
      if (ratioX > 0.72) {
        jumpToPage(settings.readingMode === 'single_rtl' ? currentIndex - step : currentIndex + step);
        return;
      }
    }

    setHudVisible((v) => !v);
    if (settingsSheetOpen) setSettingsSheetOpen(false);
    if (dateDrawerOpen) setDateDrawerOpen(false);
  };

  // Batch management actions
  const handleSelectRange = () => {
    if (selectedIds.size < 2) return;
    const indices = sortedImages
      .map((img, idx) => (selectedIds.has(img.id) ? idx : -1))
      .filter((i) => i >= 0);
    if (indices.length < 2) return;
    const min = Math.min(...indices);
    const max = Math.max(...indices);
    const next = new Set(selectedIds);
    for (let i = min; i <= max; i++) next.add(sortedImages[i].id);
    setSelectedIds(next);
    void triggerHapticSelection(settings.hapticFeedback);
  };

  const handleSelectSameDate = () => {
    const anchor = sortedImages.find((img) => selectedIds.has(img.id)) ?? currentItem;
    if (!anchor?.datePrefix) return;
    const targetDate = anchor.datePrefix;
    const next = new Set(selectedIds);
    sortedImages.forEach((img) => {
      if (img.datePrefix === targetDate) next.add(img.id);
    });
    setSelectedIds(next);
    void triggerHapticSelection(settings.hapticFeedback);
    setHapticNotice(`已全选 ${targetDate} 当日全部图片`);
  };

  const handleSelectAll = () => {
    if (selectedIds.size === sortedImages.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(sortedImages.map((i) => i.id)));
    void triggerHapticSelection(settings.hapticFeedback);
  };

  const selectedItems = useMemo(
    () => sortedImages.filter((img) => selectedIds.has(img.id)),
    [sortedImages, selectedIds]
  );

  const selectedTotalBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [selectedItems]
  );

  const handleConfirmDelete = async () => {
    if (selectedItems.length === 0) return;
    setDeleting(true);
    try {
      await onDeleteImages(selectedItems);
      setSelectedIds(new Set());
      setConfirmOpen(false);
      if (sortedImages.length - selectedItems.length <= 0) {
        setManageMode(false);
      }
    } finally {
      setDeleting(false);
    }
  };

  const cycleSortMode = () => {
    const order: SortMode[] = ['date_desc', 'date_asc', 'name_asc'];
    const next = order[(order.indexOf(sortMode) + 1) % order.length];
    setSortMode(next);
    onUpdateSettings({ defaultSort: next });
  };

  const sortLabel =
    sortMode === 'date_desc'
      ? '最新日期优先'
      : sortMode === 'date_asc'
        ? '最早日期优先'
        : '文件名顺序';

  const brightnessOpacity = Math.max(0, (100 - settings.brightness) / 100);
  const warmTintOpacity = Math.max(0, settings.warmTint / 100);

  const pagedItems = useMemo(() => {
    if (sortedImages.length === 0) return [];
    if (settings.readingMode === 'double_spread') {
      const first = sortedImages[currentIndex];
      const second = sortedImages[currentIndex + 1];
      return second ? [first, second] : [first];
    }
    return sortedImages[currentIndex] ? [sortedImages[currentIndex]] : [];
  }, [sortedImages, currentIndex, settings.readingMode]);

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col transition-colors ${BACKDROP_CLASS_MAP[settings.backdrop]}`}
    >
      {brightnessOpacity > 0 && (
        <div
          className="fixed inset-0 z-40 pointer-events-none bg-black"
          style={{ opacity: brightnessOpacity }}
        />
      )}
      {warmTintOpacity > 0 && (
        <div
          className="fixed inset-0 z-40 pointer-events-none bg-[#FF9F0A] mix-blend-multiply"
          style={{ opacity: warmTintOpacity }}
        />
      )}

      {/* Long-press Apple Charge Ring */}
      {pressRing && (
        <div
          className="fixed z-50 pointer-events-none -translate-x-1/2 -translate-y-1/2"
          style={{ left: pressRing.x, top: pressRing.y }}
        >
          <div className="w-16 h-16 rounded-full border-2 border-[#0A84FF] bg-[#0A84FF]/15 animate-ping" />
        </div>
      )}

      {/* Haptic Vibration Triggered Micro-Notice */}
      {hapticNotice && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-2xl bg-[#1C1C1E]/95 backdrop-blur-xl text-white px-4 py-2.5 shadow-2xl border border-white/12 text-xs font-medium whitespace-nowrap">
          <Vibrate className="w-3.5 h-3.5 text-[#0A84FF] shrink-0" />
          <span>{hapticNotice}</span>
        </div>
      )}

      {/* Top Frosted Glass HUD */}
      <header
        className={`fixed top-0 left-0 right-0 z-30 pt-safe bg-white/88 dark:bg-[#111113]/88 backdrop-blur-xl border-b border-black/8 dark:border-white/10 text-[#1D1D1F] dark:text-[#F5F5F7] transition-transform duration-200 ${
          hudVisible || manageMode ? 'translate-y-0' : '-translate-y-full pointer-events-none'
        }`}
      >
        <div className="max-w-5xl mx-auto h-13 px-2 sm:px-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={manageMode ? exitManageMode : onClose}
            className="min-h-[44px] px-2 inline-flex items-center gap-1 text-sm font-medium text-[#007AFF] hover:opacity-80 whitespace-nowrap shrink-0"
          >
            <ChevronLeft className="w-5 h-5" />
            <span>{manageMode ? '返回阅读' : '返回卷架'}</span>
          </button>

          <div className="min-w-0 flex-1 text-center">
            <div className="text-sm font-semibold truncate">
              {manageMode ? `多图管理 · ${subtitle}` : title}
            </div>
            <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] truncate font-mono tabular-nums">
              {manageMode
                ? `共 ${sortedImages.length} 张 · 已选 ${selectedIds.size} 张`
                : `${subtitle} · ${sortedImages.length > 0 ? `${currentIndex + 1}/${sortedImages.length}` : '0 页'}${
                    currentFmt ? ` · ${currentFmt.format}${currentFmt.isAnimated ? ' 动图' : ''}` : ''
                  }`}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {manageMode ? (
              <button
                type="button"
                onClick={() => setGridDense((v) => !v)}
                aria-label="切换网格列数密度"
                className="min-h-[40px] px-2.5 inline-flex items-center gap-1 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-xs font-medium whitespace-nowrap"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[#007AFF]" />
                <span>{gridDense ? '4列' : '3列'}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setViewMode((v) => (v === 'reader' ? 'grid' : 'reader'))}
                  aria-label={viewMode === 'reader' ? '缩小为多图总览' : '恢复全屏阅读'}
                  className="min-h-[44px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                >
                  {viewMode === 'reader' ? <Grid className="w-4 h-4" /> : <Rows3 className="w-4 h-4" />}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSettingsSheetOpen((v) => !v);
                    setDateDrawerOpen(false);
                    setHudVisible(true);
                  }}
                  aria-label="阅读器设置"
                  className={`min-h-[44px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors ${
                    settingsSheetOpen
                      ? 'bg-[#007AFF]/15 text-[#007AFF]'
                      : 'hover:bg-black/5 dark:hover:bg-white/10'
                  }`}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                if (manageMode) exitManageMode();
                else void enterManageModeWithHaptic();
              }}
              className={`min-h-[38px] px-3 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                manageMode
                  ? 'bg-[#007AFF] text-white'
                  : 'text-[#007AFF] hover:bg-[#007AFF]/10'
              }`}
            >
              {manageMode ? '完成' : '管理'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Canvas */}
      <main
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto overscroll-y-contain will-change-scroll"
        onClick={() => {
          if (!manageMode) {
            setHudVisible((v) => !v);
            if (settingsSheetOpen) setSettingsSheetOpen(false);
            if (dateDrawerOpen) setDateDrawerOpen(false);
          }
        }}
        onTouchStart={(e) => {
          if (settings.readingMode !== 'vertical' && viewMode === 'reader' && e.touches.length === 1) {
            touchSwipeStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }
        }}
        onTouchEnd={(e) => {
          if (
            settings.readingMode !== 'vertical' &&
            viewMode === 'reader' &&
            touchSwipeStart.current &&
            !zoomedId &&
            !manageMode
          ) {
            const touch = e.changedTouches[0];
            const dx = touch.clientX - touchSwipeStart.current.x;
            const dy = Math.abs(touch.clientY - touchSwipeStart.current.y);
            touchSwipeStart.current = null;
            if (Math.abs(dx) > 55 && dy < 70) {
              const step = settings.readingMode === 'double_spread' ? 2 : 1;
              if (dx < 0) {
                jumpToPage(
                  settings.readingMode === 'single_rtl' ? currentIndex - step : currentIndex + step
                );
              } else {
                jumpToPage(
                  settings.readingMode === 'single_rtl' ? currentIndex + step : currentIndex - step
                );
              }
            }
          }
        }}
      >
        {sortedImages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center">
            <p className="text-base font-semibold">本卷已无图片</p>
            <p className="text-xs opacity-65 mt-1.5">
              该年份卷内的图片已清空，可返回作者卷架查看其他年份。
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              className="mt-5 px-5 min-h-[44px] rounded-xl bg-[#007AFF] text-white text-sm font-medium"
            >
              返回卷架
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          /* ================= ZOOMED-OUT MULTI-IMAGE MANAGEMENT / OVERVIEW GRID ================= */
          <div className="max-w-5xl mx-auto px-3 sm:px-6 pt-18 pb-36 space-y-6">
            {manageMode && (
              <div className="flex items-center justify-between text-xs opacity-75 px-1">
                <span>轻点缩略图可快速多选，点击上方「完成」立即回到阅读位置</span>
              </div>
            )}

            {dateGroupedGrid.map((group) => {
              const allGroupSelected = group.items.every(({ img }) => selectedIds.has(img.id));
              return (
                <section key={group.dateKey} className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold font-mono tabular-nums">
                      <span>{group.dateKey}</span>
                      <span className="text-[11px] font-normal opacity-65">
                        · {group.items.length} 张
                      </span>
                    </div>
                    {manageMode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void triggerHapticSelection(settings.hapticFeedback);
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            group.items.forEach(({ img }) => {
                              if (allGroupSelected) next.delete(img.id);
                              else next.add(img.id);
                            });
                            return next;
                          });
                        }}
                        className="text-xs font-medium text-[#0A84FF] min-h-[34px] px-2"
                      >
                        {allGroupSelected ? '取消当日' : '全选当日'}
                      </button>
                    )}
                  </div>

                  <div
                    className={`grid gap-2 sm:gap-3 ${
                      gridDense
                        ? 'grid-cols-4 sm:grid-cols-5 md:grid-cols-6'
                        : 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5'
                    }`}
                  >
                    {group.items.map(({ img, index }) => {
                      const isSelected = selectedIds.has(img.id);
                      const isBookmarked = bookmarkedIds.has(img.id);
                      const isCurrent = index === currentIndex;
                      const fmt = detectImageFormat(img.fileName);
                      return (
                        <div
                          key={img.id}
                          ref={(el) => {
                            if (el) gridItemRefs.current.set(img.id, el);
                            else gridItemRefs.current.delete(img.id);
                          }}
                          onPointerDown={(e) => handlePointerDown(e, img.id, false)}
                          onPointerMove={handlePointerMove}
                          onPointerUp={cancelLongPress}
                          onPointerCancel={cancelLongPress}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (manageMode) {
                              toggleSelect(img.id);
                            } else {
                              setViewMode('reader');
                              requestAnimationFrame(() => jumpToPage(index));
                            }
                          }}
                          className={`group relative aspect-[3/4] rounded-xl sm:rounded-2xl overflow-hidden bg-[#2C2C2E] cursor-pointer select-none transition-all duration-150 active:scale-[0.96] ${
                            manageMode && isSelected
                              ? 'ring-3 ring-[#0A84FF] scale-[0.96]'
                              : isCurrent
                                ? 'ring-2 ring-white/55'
                                : ''
                          }`}
                        >
                          <CloudImage
                            rawSrc={img.thumbUrl}
                            alt={img.fileName}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            className={`w-full h-full object-cover transition-opacity ${
                              manageMode && isSelected ? 'opacity-80' : 'opacity-100'
                            }`}
                          />

                          {/* Subtle page index + format */}
                          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-2 py-1.5 flex items-center justify-between text-[10px] font-mono tabular-nums text-white/95">
                            <span>#{index + 1}</span>
                            <span className="opacity-85">{fmt.format}</span>
                          </div>

                          {isBookmarked && !manageMode && (
                            <div className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-black/55 backdrop-blur-sm flex items-center justify-center text-[#FF9F0A]">
                              <Bookmark className="w-3 h-3 fill-current" />
                            </div>
                          )}

                          {manageMode && (
                            <div
                              className={`absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center border-2 shadow-md transition-all ${
                                isSelected
                                  ? 'bg-[#007AFF] border-white text-white scale-105'
                                  : 'bg-black/45 border-white/80 text-transparent backdrop-blur-sm'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        ) : settings.readingMode === 'vertical' ? (
          /* ================= VERTICAL WEBTOON STREAM MODE (11-PAGE VIRTUALIZED WINDOW) ================= */
          <div
            className={`mx-auto w-full ${WIDTH_CLASS_MAP[settings.imageWidthMode]} pt-14 pb-32`}
            style={{ display: 'flex', flexDirection: 'column', gap: `${settings.pageGap}px` }}
          >
            {/* Subtle Previous Volume Quick Switcher */}
            {prevVolume && onSwitchVolume && (
              <div className="px-4 pt-3 pb-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void triggerHapticSelection(settings.hapticFeedback);
                    onSwitchVolume(prevVolume);
                  }}
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-black/8 dark:bg-white/8 hover:bg-black/12 dark:hover:bg-white/12 flex items-center justify-between gap-3 text-xs font-medium transition-colors"
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <ArrowLeft className="w-3.5 h-3.5 text-[#0A84FF] shrink-0" />
                    <span className="truncate">上一卷 · {prevVolume.year} 卷</span>
                  </span>
                  <span className="font-mono tabular-nums opacity-70 shrink-0">
                    {prevVolume.imageCount} 页
                  </span>
                </button>
              </div>
            )}

            {sortedImages.map((img, idx) => {
              const prevImg = idx > 0 ? sortedImages[idx - 1] : null;
              const showDateDivider =
                img.datePrefix && (!prevImg || prevImg.datePrefix !== img.datePrefix);
              const isBookmarked = bookmarkedIds.has(img.id);
              const isBroken = brokenIds.has(img.id);
              const isLoaded = loadedIds.has(img.id);
              const isZoomed = zoomedId === img.id;
              const fmt = detectImageFormat(img.fileName);
              const ratio = aspectMap[img.id] ?? (img.width && img.height ? img.width / img.height : 0.75);
              const isInVirtualWindow =
                idx >= currentIndex - VIRTUAL_WINDOW_BEHIND &&
                idx <= currentIndex + VIRTUAL_WINDOW_AHEAD;

              return (
                <div
                  key={img.id}
                  data-page-index={idx}
                  ref={(el) => {
                    if (el) itemRefs.current.set(idx, el);
                    else itemRefs.current.delete(idx);
                  }}
                  className="manga-page-frame relative select-none"
                  onPointerDown={(e) => handlePointerDown(e, img.id, true)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={cancelLongPress}
                  onPointerCancel={cancelLongPress}
                  onClick={(e) => handlePageTap(e, img)}
                >
                  {showDateDivider && (
                    <div className="px-4 py-2.5 flex items-center justify-between text-[11px] font-mono tabular-nums opacity-75">
                      <span className="font-semibold opacity-100">{img.datePrefix}</span>
                      <span>
                        {img.year} 卷 · 第 {idx + 1} 页起
                      </span>
                    </div>
                  )}

                  <div
                    className="relative w-full overflow-hidden bg-black/15 dark:bg-[#1C1C1E]"
                    style={{ aspectRatio: `${ratio}` }}
                  >
                    {!isInVirtualWindow ? (
                      /* Unmounted placeholder: exact aspectRatio retained, GPU bitmap reclaimed */
                      <div className="absolute inset-0 flex items-center justify-center opacity-35">
                        <span className="text-[11px] font-mono tabular-nums">
                          {idx + 1} / {sortedImages.length}
                        </span>
                      </div>
                    ) : isBroken ? (
                      <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#1C1C1E] text-[#AEAEB2]">
                        <ImageOff className="w-8 h-8 mb-2 opacity-60" />
                        <p className="text-xs font-medium truncate max-w-full">{img.fileName}</p>
                        <p className="text-[11px] opacity-70 mt-1">图片暂不可达，请检查网盘连接</p>
                      </div>
                    ) : (
                      <>
                        {!isLoaded && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 opacity-60">
                            <Loader2 className="w-5 h-5 animate-spin" />
                            <span className="text-[11px] font-mono tabular-nums">
                              {idx + 1} / {sortedImages.length}
                            </span>
                          </div>
                        )}
                        <CloudImage
                          rawSrc={img.imageUrl}
                          alt={img.fileName}
                          referrerPolicy="no-referrer"
                          loading="eager"
                          decoding="async"
                          draggable={false}
                          onLoad={(e) => {
                            const target = e.currentTarget;
                            if (target.naturalWidth && target.naturalHeight) {
                              const nextRatio = target.naturalWidth / target.naturalHeight;
                              setAspectMap((prev) =>
                                prev[img.id] === nextRatio ? prev : { ...prev, [img.id]: nextRatio }
                              );
                            }
                            setLoadedIds((prev) => {
                              if (prev.has(img.id)) return prev;
                              const next = new Set(prev);
                              next.add(img.id);
                              return next;
                            });
                          }}
                          onError={() => {
                            setBrokenIds((prev) => {
                              const next = new Set(prev);
                              next.add(img.id);
                              return next;
                            });
                          }}
                          style={
                            isZoomed
                              ? {
                                  transform: 'scale(2.15)',
                                  transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%`,
                                }
                              : undefined
                          }
                          className={`w-full h-full object-contain transition-[opacity,transform] duration-200 ${
                            isLoaded ? 'opacity-100' : 'opacity-0'
                          }`}
                        />
                      </>
                    )}

                    {isBookmarked && (
                      <div className="absolute top-3 left-3 w-7 h-7 rounded-full bg-black/55 backdrop-blur-sm flex items-center justify-center text-[#FF9F0A]">
                        <Bookmark className="w-3.5 h-3.5 fill-current" />
                      </div>
                    )}

                    {settings.showPageMeta && (
                      <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-3.5 py-2.5 flex items-center justify-between text-[11px] text-white/92 font-mono tabular-nums">
                        <span className="truncate max-w-[65%]">{img.fileName}</span>
                        <span className="shrink-0 opacity-90">
                          {fmt.format} · {formatFileSize(img.sizeBytes)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Seamless End-of-Volume Next Volume Transition Card */}
            <div className="px-4 pt-6 pb-8" onClick={(e) => e.stopPropagation()}>
              {nextVolume && onSwitchVolume ? (
                <div className="rounded-3xl bg-white/10 dark:bg-[#1C1C1E] border border-black/10 dark:border-white/12 p-5 space-y-4">
                  <div className="flex items-center gap-4">
                    <div className="w-16 aspect-[3/4] rounded-xl overflow-hidden bg-[#2C2C2E] shrink-0">
                      {nextVolume.coverUrl ? (
                        <CloudImage
                          rawSrc={nextVolume.coverUrl}
                          alt={`${nextVolume.year} 卷封面`}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center opacity-50">
                          <BookOpen className="w-5 h-5" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-[11px] font-medium opacity-70">
                        本卷已读完 · 无缝续读下一卷
                      </div>
                      <div className="text-lg font-bold font-mono tabular-nums truncate">
                        {nextVolume.year} 卷
                      </div>
                      <div className="text-xs font-mono tabular-nums opacity-75">
                        共 {nextVolume.imageCount} 页 · 最新 {nextVolume.latestDate ?? '—'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        void triggerHapticImpact('LIGHT', settings.hapticFeedback);
                        onSwitchVolume(nextVolume);
                      }}
                      className="flex-1 min-h-[46px] px-4 rounded-2xl bg-[#007AFF] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 hover:bg-[#0066D6] transition-all active:scale-[0.98]"
                    >
                      <span>进入 {nextVolume.year} 卷</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="min-h-[46px] px-4 rounded-2xl bg-black/10 dark:bg-white/10 text-sm font-medium whitespace-nowrap"
                    >
                      返回卷架
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-3xl bg-black/8 dark:bg-white/6 border border-black/8 dark:border-white/10 p-6 text-center space-y-3">
                  <div className="text-sm font-semibold">已读完「{title}」全部已收录分卷</div>
                  <button
                    type="button"
                    onClick={onClose}
                    className="min-h-[44px] px-5 rounded-2xl bg-[#007AFF] text-white text-xs font-semibold"
                  >
                    返回作者卷架
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* ================= SINGLE PAGE (RTL/LTR) & DOUBLE SPREAD MODE ================= */
          <div className="min-h-full w-full flex flex-col items-center justify-center px-2 sm:px-6 py-16 gap-4">
            <div
              className={`w-full flex items-center justify-center gap-2 ${
                settings.readingMode === 'double_spread' ? 'max-w-6xl' : 'max-w-3xl'
              } ${settings.readingMode === 'single_rtl' ? 'flex-row-reverse' : 'flex-row'}`}
            >
              {pagedItems.map((img) => {
                const isZoomed = zoomedId === img.id;
                return (
                  <div
                    key={img.id}
                    onPointerDown={(e) => handlePointerDown(e, img.id, true)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    onClick={(e) => handlePageTap(e, img)}
                    className="relative flex-1 max-h-[82dvh] flex items-center justify-center overflow-hidden rounded-xl select-none"
                  >
                    <CloudImage
                      rawSrc={img.imageUrl}
                      alt={img.fileName}
                      referrerPolicy="no-referrer"
                      decoding="async"
                      draggable={false}
                      style={
                        isZoomed
                          ? {
                              transform: 'scale(2.15)',
                              transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%`,
                            }
                          : undefined
                      }
                      className="max-h-[82dvh] w-auto max-w-full object-contain transition-transform duration-200"
                    />
                  </div>
                );
              })}
            </div>

            {nextVolume &&
              onSwitchVolume &&
              currentIndex >=
                sortedImages.length - (settings.readingMode === 'double_spread' ? 2 : 1) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void triggerHapticImpact('LIGHT', settings.hapticFeedback);
                    onSwitchVolume(nextVolume);
                  }}
                  className="min-h-[44px] px-5 rounded-2xl bg-[#007AFF] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xl hover:bg-[#0066D6]"
                >
                  <span>本卷已末页 · 进入 {nextVolume.year} 卷</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
          </div>
        )}
      </main>

      {/* In-Reader Visual & Mode Settings Drawer */}
      {settingsSheetOpen && !manageMode && (
        <div
          className="fixed bottom-[106px] sm:bottom-[102px] left-1/2 -translate-x-1/2 z-40 w-[94vw] max-w-md rounded-3xl bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-2xl text-[#1D1D1F] dark:text-[#F5F5F7] p-5 shadow-2xl border border-black/8 dark:border-white/12 space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div>
            <div className="text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-2">
              阅读翻页模式
            </div>
            <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
              {(['vertical', 'single_rtl', 'single_ltr', 'double_spread'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ readingMode: mode });
                    setAutoScrolling(false);
                  }}
                  className={`min-h-[36px] rounded-lg text-[11px] font-medium transition-all whitespace-nowrap ${
                    settings.readingMode === mode
                      ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  {READING_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">阅读底色</span>
            <div className="flex items-center gap-2">
              {(
                [
                  { id: 'oled', label: '纯黑', swatch: 'bg-black border-white/25' },
                  { id: 'slate', label: '深灰', swatch: 'bg-[#161618] border-white/20' },
                  { id: 'paper', label: '暖纸', swatch: 'bg-[#F4EFE6] border-black/15' },
                  { id: 'white', label: '纯白', swatch: 'bg-white border-black/15' },
                ] as const
              ).map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  onClick={() => onUpdateSettings({ backdrop: bg.id })}
                  title={bg.label}
                  className={`w-8 h-8 rounded-full border ${bg.swatch} ${
                    settings.backdrop === bg.id
                      ? 'ring-2 ring-[#007AFF] ring-offset-2 ring-offset-white dark:ring-offset-[#1C1C1E]'
                      : ''
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[#6E6E73] dark:text-[#98989D] w-16 shrink-0">屏幕压暗</span>
              <input
                type="range"
                min={45}
                max={100}
                value={settings.brightness}
                onChange={(e) => onUpdateSettings({ brightness: Number(e.target.value) })}
                className="flex-1 accent-[#007AFF]"
              />
              <span className="text-xs font-mono tabular-nums w-9 text-right">
                {settings.brightness}%
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[#6E6E73] dark:text-[#98989D] w-16 shrink-0">护眼暖色</span>
              <input
                type="range"
                min={0}
                max={40}
                value={settings.warmTint}
                onChange={(e) => onUpdateSettings({ warmTint: Number(e.target.value) })}
                className="flex-1 accent-[#FF9F0A]"
              />
              <span className="text-xs font-mono tabular-nums w-9 text-right">
                {settings.warmTint}%
              </span>
            </div>

            {settings.readingMode === 'vertical' && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-[#6E6E73] dark:text-[#98989D] w-16 shrink-0">页间留白</span>
                <input
                  type="range"
                  min={0}
                  max={24}
                  step={2}
                  value={settings.pageGap}
                  onChange={(e) => onUpdateSettings({ pageGap: Number(e.target.value) })}
                  className="flex-1 accent-[#007AFF]"
                />
                <span className="text-xs font-mono tabular-nums w-9 text-right">
                  {settings.pageGap}px
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 pt-2 border-t border-black/6 dark:border-white/8 text-[11px]">
            <button
              type="button"
              onClick={() => onUpdateSettings({ doubleTapZoom: !settings.doubleTapZoom })}
              className={`min-h-[38px] px-2 rounded-xl font-medium flex items-center justify-center gap-1 ${
                settings.doubleTapZoom
                  ? 'bg-[#007AFF]/12 text-[#007AFF]'
                  : 'bg-[#F2F2F7] dark:bg-[#2C2C2E] text-[#6E6E73]'
              }`}
            >
              <ZoomIn className="w-3.5 h-3.5" />
              <span>双击放大</span>
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ hapticFeedback: !settings.hapticFeedback })}
              className={`min-h-[38px] px-2 rounded-xl font-medium flex items-center justify-center gap-1 ${
                settings.hapticFeedback
                  ? 'bg-[#007AFF]/12 text-[#007AFF]'
                  : 'bg-[#F2F2F7] dark:bg-[#2C2C2E] text-[#6E6E73]'
              }`}
            >
              <Vibrate className="w-3.5 h-3.5" />
              <span>长按震动</span>
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ showPageMeta: !settings.showPageMeta })}
              className={`min-h-[38px] px-2 rounded-xl font-medium flex items-center justify-center gap-1 ${
                settings.showPageMeta
                  ? 'bg-[#007AFF]/12 text-[#007AFF]'
                  : 'bg-[#F2F2F7] dark:bg-[#2C2C2E] text-[#6E6E73]'
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              <span>页脚信息</span>
            </button>
          </div>
        </div>
      )}

      {/* Bottom Floating HUD — Management Mode Bar OR Reading Controls */}
      {manageMode ? (
        <footer className="fixed bottom-0 left-0 right-0 z-30 pb-safe bg-white/94 dark:bg-[#1C1C1E]/94 backdrop-blur-xl text-[#1D1D1F] dark:text-[#F5F5F7] border-t border-black/8 dark:border-white/10">
          <div className="max-w-5xl mx-auto px-3 sm:px-4 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 overflow-x-auto">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-medium bg-[#F2F2F7] dark:bg-[#2C2C2E] whitespace-nowrap"
                >
                  {selectedIds.size === sortedImages.length ? '取消全选' : '全选本卷'}
                </button>
                <button
                  type="button"
                  onClick={handleSelectSameDate}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-medium bg-[#F2F2F7] dark:bg-[#2C2C2E] whitespace-nowrap"
                >
                  选中同日
                </button>
                <button
                  type="button"
                  onClick={handleSelectRange}
                  disabled={selectedIds.size < 2}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-medium bg-[#F2F2F7] dark:bg-[#2C2C2E] disabled:opacity-40 whitespace-nowrap"
                >
                  区间连选
                </button>
              </div>
              <span className="text-xs font-mono tabular-nums text-[#6E6E73] dark:text-[#AEAEB2] shrink-0">
                已选 {selectedIds.size} 张 · {formatFileSize(selectedTotalBytes)}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={selectedItems.length !== 1}
                onClick={() => selectedItems[0] && setInspectorItem(selectedItems[0])}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl text-xs font-medium bg-[#F2F2F7] dark:bg-[#2C2C2E] disabled:opacity-40"
              >
                <Info className="w-4 h-4 text-[#007AFF]" />
                <span>图片详情</span>
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  onToggleBookmarks(Array.from(selectedIds));
                  void triggerHapticSelection(settings.hapticFeedback);
                  setHapticNotice(`已更新 ${selectedIds.size} 张图片收藏状态`);
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl text-xs font-medium bg-[#F2F2F7] dark:bg-[#2C2C2E] disabled:opacity-40"
              >
                <Bookmark className="w-4 h-4 text-[#FF9F0A]" />
                <span>收藏所选</span>
              </button>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => setConfirmOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl text-xs font-semibold bg-[#FF3B30] text-white disabled:opacity-35 hover:bg-[#E0352B]"
              >
                <Trash2 className="w-4 h-4" />
                <span>删除 ({selectedIds.size})</span>
              </button>
            </div>
          </div>
        </footer>
      ) : (
        <footer
          className={`fixed bottom-0 left-0 right-0 z-30 pb-safe bg-white/88 dark:bg-[#111113]/88 backdrop-blur-xl text-[#1D1D1F] dark:text-[#F5F5F7] border-t border-black/8 dark:border-white/10 transition-transform duration-200 ${
            hudVisible ? 'translate-y-0' : 'translate-y-full pointer-events-none'
          }`}
        >
          <div className="max-w-5xl mx-auto px-4 py-2.5 space-y-2">
            {sortedImages.length > 1 && (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => jumpToPage(currentIndex - 1)}
                  disabled={currentIndex <= 0}
                  aria-label="上一页"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg opacity-80 disabled:opacity-30"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] w-8 text-right shrink-0">
                  {currentIndex + 1}
                </span>
                <input
                  type="range"
                  min={0}
                  max={sortedImages.length - 1}
                  value={currentIndex}
                  onChange={(e) => jumpToPage(Number(e.target.value))}
                  aria-label="阅读进度"
                  className="flex-1 accent-[#007AFF] h-1.5 cursor-pointer"
                />
                <span className="text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] w-8 shrink-0">
                  {sortedImages.length}
                </span>
                <button
                  type="button"
                  onClick={() => jumpToPage(currentIndex + 1)}
                  disabled={currentIndex >= sortedImages.length - 1}
                  aria-label="下一页"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg opacity-80 disabled:opacity-30"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-1.5 text-xs overflow-x-auto">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setDateDrawerOpen((v) => !v);
                    setSettingsSheetOpen(false);
                  }}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl font-medium whitespace-nowrap ${
                    dateDrawerOpen
                      ? 'bg-[#007AFF] text-white'
                      : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                  }`}
                >
                  <Calendar className={`w-3.5 h-3.5 ${dateDrawerOpen ? 'text-white' : 'text-[#007AFF]'}`} />
                  <span className="font-mono tabular-nums">
                    {currentItem?.datePrefix ? currentItem.datePrefix.slice(0, 7) : '日期目录'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={cycleSortMode}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] font-medium whitespace-nowrap shrink-0"
                >
                  {sortMode === 'date_desc' ? (
                    <ArrowDownWideNarrow className="w-3.5 h-3.5 text-[#007AFF]" />
                  ) : (
                    <ArrowUpNarrowWide className="w-3.5 h-3.5 text-[#007AFF]" />
                  )}
                  <span>{sortLabel}</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {settings.readingMode === 'vertical' && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!autoScrolling && settings.autoScrollSpeed === 0) {
                        onUpdateSettings({ autoScrollSpeed: 2 });
                      }
                      setAutoScrolling((v) => !v);
                    }}
                    className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl font-medium whitespace-nowrap ${
                      autoScrolling
                        ? 'bg-[#007AFF] text-white'
                        : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                    }`}
                  >
                    {autoScrolling ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{autoScrolling ? '暂停滚屏' : '自动滚屏'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const widths: ReaderSettings['imageWidthMode'][] = ['full', 'fit', 'compact'];
                    const next = widths[(widths.indexOf(settings.imageWidthMode) + 1) % widths.length];
                    onUpdateSettings({ imageWidthMode: next });
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] font-medium whitespace-nowrap"
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span>
                    {settings.imageWidthMode === 'full'
                      ? '铺满'
                      : settings.imageWidthMode === 'fit'
                        ? '适中'
                        : '窄幅'}
                  </span>
                </button>

                {currentItem && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleBookmarks([currentItem.id]);
                      void triggerHapticSelection(settings.hapticFeedback);
                    }}
                    aria-label="收藏当前页"
                    className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl ${
                      bookmarkedIds.has(currentItem.id)
                        ? 'bg-[#FF9F0A]/18 text-[#FF9F0A]'
                        : 'bg-[#F2F2F7] dark:bg-[#2C2C2E]'
                    }`}
                  >
                    <Bookmark
                      className={`w-4 h-4 ${bookmarkedIds.has(currentItem.id) ? 'fill-current' : ''}`}
                    />
                  </button>
                )}
              </div>
            </div>
          </div>
        </footer>
      )}

      {/* In-Volume Month & Date Quick-Jump Drawer */}
      {dateDrawerOpen && !manageMode && (
        <div
          className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-2 sm:p-4"
          onClick={() => setDateDrawerOpen(false)}
        >
          <div
            className="w-full max-w-md max-h-[72dvh] flex flex-col rounded-3xl bg-white/96 dark:bg-[#1C1C1E]/96 backdrop-blur-2xl text-[#1D1D1F] dark:text-[#F5F5F7] shadow-2xl border border-black/8 dark:border-white/12 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-black/6 dark:border-white/8 flex items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="text-base font-semibold">卷内日期目录</h3>
                <p className="text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                  {subtitle} · 共 {monthDateIndex.length} 个月份分组 · {sortedImages.length} 页
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDateDrawerOpen(false)}
                aria-label="关闭日期目录"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
              {monthDateIndex.map((month) => (
                <section key={month.monthKey} className="space-y-1.5">
                  <div className="px-1.5 flex items-center justify-between text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">
                    <span>{month.monthLabel}</span>
                    <span className="font-mono tabular-nums font-normal">{month.totalPages} 页</span>
                  </div>

                  <div className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E]/80 divide-y divide-black/5 dark:divide-white/6 overflow-hidden">
                    {month.dates.map((d) => {
                      const isActiveDate =
                        currentIndex >= d.startIndex && currentIndex <= d.endIndex;
                      return (
                        <button
                          key={d.dateKey}
                          type="button"
                          onClick={() => {
                            setDateDrawerOpen(false);
                            setViewMode('reader');
                            void triggerHapticSelection(settings.hapticFeedback);
                            requestAnimationFrame(() => jumpToPage(d.startIndex));
                          }}
                          className={`w-full px-3 py-2.5 flex items-center gap-3 text-left transition-colors ${
                            isActiveDate
                              ? 'bg-[#007AFF]/12 text-[#007AFF]'
                              : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                          }`}
                        >
                          <div className="w-9 h-11 rounded-lg overflow-hidden bg-[#E5E5EA] dark:bg-[#3A3A3C] shrink-0">
                            <CloudImage
                              rawSrc={d.thumbUrl}
                              alt={d.dateKey}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold font-mono tabular-nums truncate">
                              {d.dateKey}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums opacity-70">
                              第 {d.startIndex + 1} 页起 · 共 {d.count} 张
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 opacity-50 shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}

              {/* Quick Prev/Next Volume shortcuts inside the drawer */}
              {(prevVolume || nextVolume) && onSwitchVolume && (
                <div className="pt-2 border-t border-black/6 dark:border-white/8 grid grid-cols-2 gap-2">
                  {prevVolume ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDateDrawerOpen(false);
                        onSwitchVolume(prevVolume);
                      }}
                      className="min-h-[42px] px-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 text-[#007AFF]" />
                      <span className="truncate">{prevVolume.year} 卷</span>
                    </button>
                  ) : (
                    <div />
                  )}
                  {nextVolume && (
                    <button
                      type="button"
                      onClick={() => {
                        setDateDrawerOpen(false);
                        onSwitchVolume(nextVolume);
                      }}
                      className="min-h-[42px] px-3 rounded-xl bg-[#007AFF] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                    >
                      <span className="truncate">{nextVolume.year} 卷</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Image Detail Inspector Sheet */}
      {inspectorItem && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4"
          onClick={() => setInspectorItem(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white dark:bg-[#1C1C1E] text-[#1D1D1F] dark:text-[#F5F5F7] p-6 shadow-2xl border border-black/8 dark:border-white/10 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#007AFF]" />
                <h3 className="text-base font-semibold">图片详细信息</h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectorItem(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-4 py-1.5 border-b border-black/6 dark:border-white/8">
                <dt className="text-[#6E6E73] dark:text-[#98989D] shrink-0">文件名</dt>
                <dd className="font-mono text-right break-all">{inspectorItem.fileName}</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-black/6 dark:border-white/8">
                <dt className="text-[#6E6E73] dark:text-[#98989D] shrink-0">图片格式</dt>
                <dd className="font-mono text-right">
                  {detectImageFormat(inspectorItem.fileName).format}
                  {detectImageFormat(inspectorItem.fileName).isAnimated ? '（支持原帧动图播放）' : ''}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-black/6 dark:border-white/8">
                <dt className="text-[#6E6E73] dark:text-[#98989D] shrink-0">识别日期前缀</dt>
                <dd className="font-mono tabular-nums text-right">
                  {inspectorItem.datePrefix ?? '无日期前缀'}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-black/6 dark:border-white/8">
                <dt className="text-[#6E6E73] dark:text-[#98989D] shrink-0">文件体积</dt>
                <dd className="font-mono tabular-nums text-right">
                  {formatFileSize(inspectorItem.sizeBytes)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5">
                <dt className="text-[#6E6E73] dark:text-[#98989D] shrink-0">云端路径</dt>
                <dd className="font-mono text-right break-all opacity-80">{inspectorItem.fullPath}</dd>
              </div>
            </dl>
          </div>
        </div>
      )}

      {/* Apple-Style Destructive Confirmation Action Sheet */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4"
          onClick={() => !deleting && setConfirmOpen(false)}
        >
          <div
            className="w-full max-w-sm space-y-2.5 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="rounded-3xl bg-white/95 dark:bg-[#2C2C2E]/95 backdrop-blur-xl overflow-hidden shadow-2xl border border-black/5 dark:border-white/10">
              <div className="px-6 py-5 text-center border-b border-black/8 dark:border-white/10">
                <h3 className="text-base font-semibold text-[#1D1D1F] dark:text-white">
                  确认删除 {selectedItems.length} 张漫画图片？
                </h3>
                <p className="mt-1.5 text-xs text-[#6E6E73] dark:text-[#AEAEB2] leading-relaxed">
                  共 {formatFileSize(selectedTotalBytes)}，将同步从云端网盘移除（夸克/百度移入回收站）。
                </p>
              </div>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="w-full min-h-[52px] flex items-center justify-center gap-2 text-base font-semibold text-[#FF3B30] hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50"
              >
                {deleting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{deleting ? '正在云端删除…' : `删除 ${selectedItems.length} 张图片`}</span>
              </button>
            </div>

            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmOpen(false)}
              className="w-full min-h-[52px] rounded-2xl bg-white dark:bg-[#2C2C2E] text-base font-semibold text-[#007AFF] shadow-xl hover:opacity-95 transition-opacity"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
