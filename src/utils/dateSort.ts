import type { MangaImageItem, SortMode } from '../types';

export interface ParsedDatePrefix {
  dateLabel: string | null;
  timestamp: number;
  remainder: string;
}

/**
 * Parses date prefixes from manga filenames such as:
 * - "2026.12.24_雨夜新宿_01.jpg"
 * - "2026-12-24 001.png"
 * - "2026_12_24_cover.webp"
 * - "20261224_page2.jpg"
 * - "2026年12月24日_03.jpg"
 * Also handles single-digit month/day like "2026.3.9".
 */
export function parseDatePrefix(fileName: string, fallbackYear?: string): ParsedDatePrefix {
  const trimmed = fileName.trim();

  // Pattern 1: YYYY.MM.DD / YYYY-MM-DD / YYYY_MM_DD / YYYY年MM月DD日
  const sepRegex = /(?:^|[\s_\-[【(])((?:19|20)\d{2})[.\-_/年](\d{1,2})[.\-_/月](\d{1,2})日?/;
  const sepMatch = trimmed.match(sepRegex);
  if (sepMatch) {
    const year = Number(sepMatch[1]);
    const month = Number(sepMatch[2]);
    const day = Number(sepMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      const timestamp = Date.UTC(year, month - 1, day);
      const remainder = trimmed.slice((sepMatch.index ?? 0) + sepMatch[0].length).replace(/^[.\-_\s]+/, '');
      return {
        dateLabel: `${year}.${mm}.${dd}`,
        timestamp,
        remainder: remainder || trimmed,
      };
    }
  }

  // Pattern 2: Compact YYYYMMDD at start or after separator
  const compactRegex = /(?:^|[\s_\-[【(])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?=\D|$)/;
  const compactMatch = trimmed.match(compactRegex);
  if (compactMatch) {
    const year = Number(compactMatch[1]);
    const month = Number(compactMatch[2]);
    const day = Number(compactMatch[3]);
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const timestamp = Date.UTC(year, month - 1, day);
    const remainder = trimmed.slice((compactMatch.index ?? 0) + compactMatch[0].length).replace(/^[.\-_\s]+/, '');
    return {
      dateLabel: `${year}.${mm}.${dd}`,
      timestamp,
      remainder: remainder || trimmed,
    };
  }

  // Pattern 3: YYYY.MM or YYYY-MM
  const ymRegex = /(?:^|[\s_\-[【(])((?:19|20)\d{2})[.\-_/年](\d{1,2})月?(?=\D|$)/;
  const ymMatch = trimmed.match(ymRegex);
  if (ymMatch) {
    const year = Number(ymMatch[1]);
    const month = Number(ymMatch[2]);
    if (month >= 1 && month <= 12) {
      const mm = String(month).padStart(2, '0');
      return {
        dateLabel: `${year}.${mm}`,
        timestamp: Date.UTC(year, month - 1, 1),
        remainder: trimmed,
      };
    }
  }

  // Fallback to parent folder year if numeric (e.g. "2026")
  if (fallbackYear && /^(?:19|20)\d{2}$/.test(fallbackYear)) {
    return {
      dateLabel: null,
      timestamp: Date.UTC(Number(fallbackYear), 0, 1) - 1,
      remainder: trimmed,
    };
  }

  return {
    dateLabel: null,
    timestamp: 0,
    remainder: trimmed,
  };
}

const naturalCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Sorts manga pages with newest date prefix first (e.g. 2026.12.24 at the top),
 * while preserving natural page order (01, 02, 03... 10) within the same date!
 */
export function sortMangaImages(items: MangaImageItem[], mode: SortMode): MangaImageItem[] {
  const copy = [...items];

  copy.sort((a, b) => {
    if (mode === 'date_desc') {
      if (b.sortTimestamp !== a.sortTimestamp) {
        return b.sortTimestamp - a.sortTimestamp;
      }
      // Same date: keep page 01 -> 02 -> 03 ascending naturally!
      return naturalCollator.compare(a.fileName, b.fileName);
    }

    if (mode === 'date_asc') {
      if (a.sortTimestamp !== b.sortTimestamp) {
        return a.sortTimestamp - b.sortTimestamp;
      }
      return naturalCollator.compare(a.fileName, b.fileName);
    }

    if (mode === 'name_asc') {
      return naturalCollator.compare(a.fileName, b.fileName);
    }

    return naturalCollator.compare(b.fileName, a.fileName);
  });

  return copy;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
