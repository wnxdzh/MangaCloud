import type { AuthorFolder, MangaImageItem, YearFolder } from '../types';
import { parseDatePrefix, sortMangaImages } from './dateSort';

const GENERATED_ASSETS = {
  tokyoRain: '/src/assets/images/manga_cover_tokyo_rain_1798082539609.jpg',
  rooftopDusk: '/src/assets/images/manga_page_rooftop_dusk_1798082518686.jpg',
  shrineSnow: '/src/assets/images/manga_page_shrine_snow_1798082519232.jpg',
  celestialAtelier: '/src/assets/images/manga_cover_celestial_atelier_1798082519737.jpg',
  trainWindow: '/src/assets/images/manga_page_train_window_1798082521540.jpg',
  kyotoTea: '/src/assets/images/manga_cover_kyoto_tea_1798082520202.jpg',
};

function parseFormatMeta(fileName: string): { format: string; isAnimated: boolean } {
  const m = fileName.match(/\.([a-z0-9]+)$/i);
  const ext = (m?.[1] ?? 'JPG').toUpperCase();
  const format = ext === 'JPEG' ? 'JPG' : ext === 'TIF' ? 'TIFF' : ext;
  return { format, isAnimated: format === 'GIF' || format === 'APNG' };
}

function makeDemoImage(
  driveId: string,
  authorId: string,
  authorName: string,
  year: string,
  fileName: string,
  imageUrl: string,
  sizeBytes: number
): MangaImageItem {
  const parsed = parseDatePrefix(fileName, year);
  const fmt = parseFormatMeta(fileName);
  return {
    id: `demo_${authorId}_${year}_${fileName}`,
    driveId,
    provider: 'demo',
    authorId,
    authorName,
    year,
    fileName,
    format: fmt.format,
    isAnimated: fmt.isAnimated,
    fullPath: `/漫画书库/${authorName}/${year}/${fileName}`,
    datePrefix: parsed.dateLabel,
    sortTimestamp: parsed.timestamp,
    sizeBytes,
    width: 1200,
    height: 1600,
    imageUrl,
    thumbUrl: imageUrl,
  };
}

export function createInitialDemoAuthors(driveId: string): AuthorFolder[] {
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
            ['2026.11.18_海港黄昏_02.webp', GENERATED_ASSETS.tokyoRain, 1_295_300],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.12.30_除夕古道_01.jpg', GENERATED_ASSETS.shrineSnow, 1_945_000],
            ['2025.12.30_除夕古道_02.jpg', GENERATED_ASSETS.kyotoTea, 1_612_400],
            ['2025.08.14_夏末电车_01.jpg', GENERATED_ASSETS.trainWindow, 1_490_800],
            ['2025.08.14_夏末电车_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_580_920],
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
            ['2026.12.23_云端星图室_02.jpg', GENERATED_ASSETS.trainWindow, 1_644_000],
            ['2026.12.19_临海列车_01.jpg', GENERATED_ASSETS.trainWindow, 1_590_200],
            ['2026.12.19_临海列车_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_720_300],
            ['2026.10.05_秋日玻璃坊_01.jpg', GENERATED_ASSETS.celestialAtelier, 2_045_100],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.11.09_初雪鸟居_01.jpg', GENERATED_ASSETS.shrineSnow, 1_880_000],
            ['2025.06.22_梅雨茶寮_01.jpg', GENERATED_ASSETS.kyotoTea, 1_540_600],
            ['2025.06.22_梅雨茶寮_02.jpg', GENERATED_ASSETS.celestialAtelier, 1_920_400],
          ],
        },
        {
          year: '2024',
          files: [
            ['2024.12.25_冬日手稿_01.jpg', GENERATED_ASSETS.shrineSnow, 1_760_200],
            ['2024.09.12_海风日记_01.jpg', GENERATED_ASSETS.rooftopDusk, 1_610_500],
          ],
        },
      ],
    },
    {
      id: 'author_shirakawa',
      name: '白川茶寮 · Shirakawa',
      cover: GENERATED_ASSETS.kyotoTea,
      years: [
        {
          year: '2026',
          files: [
            ['2026.12.24_京都雨窗_01.jpg', GENERATED_ASSETS.kyotoTea, 1_690_400],
            ['2026.12.24_京都雨窗_02.jpg', GENERATED_ASSETS.shrineSnow, 1_920_100],
            ['2026.12.15_旧街灯影_01.jpg', GENERATED_ASSETS.tokyoRain, 1_855_300],
            ['2026.12.15_旧街灯影_02.jpg', GENERATED_ASSETS.rooftopDusk, 1_640_800],
          ],
        },
        {
          year: '2025',
          files: [
            ['2025.10.18_山涧石阶_01.jpg', GENERATED_ASSETS.shrineSnow, 1_810_200],
            ['2025.04.03_春潮电车_01.jpg', GENERATED_ASSETS.trainWindow, 1_520_900],
          ],
        },
      ],
    },
  ];

  return specs.map((spec) => {
    const years: YearFolder[] = spec.years
      .map((y) => {
        const rawImages = y.files.map(([name, url, size]) =>
          makeDemoImage(driveId, spec.id, spec.name, y.year, name, url, size)
        );
        const sorted = sortMangaImages(rawImages, 'date_desc');
        return {
          year: y.year,
          path: `/漫画书库/${spec.name}/${y.year}`,
          folderId: `${spec.id}_${y.year}`,
          imageCount: sorted.length,
          latestDate: sorted[0]?.datePrefix ?? null,
          coverUrl: sorted[0]?.imageUrl ?? spec.cover,
          images: sorted,
        };
      })
      .sort((a, b) => Number(b.year) - Number(a.year));

    const allImages = years.flatMap((y) => y.images);
    const newest = sortMangaImages(allImages, 'date_desc')[0];

    return {
      id: spec.id,
      driveId,
      provider: 'demo',
      name: spec.name,
      path: `/漫画书库/${spec.name}`,
      coverUrl: newest?.imageUrl ?? spec.cover,
      totalImages: allImages.length,
      latestDate: newest?.datePrefix ?? null,
      years,
    };
  });
}
