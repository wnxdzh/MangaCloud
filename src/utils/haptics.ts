/**
 * Native-first Haptic Feedback Bridge:
 * 1. In Capacitor iOS IPA / Android APK builds, invokes Apple Taptic Engine / Android Vibrator
 *    via window.Capacitor.Plugins.Haptics (installed automatically by our GitHub Actions workflows).
 * 2. In Android / supported mobile browsers, invokes navigator.vibrate().
 * 3. Always resolves cleanly so UI can pair with visual spring/ripple feedback on iOS Safari Web.
 */

type ImpactStyle = 'LIGHT' | 'MEDIUM' | 'HEAVY';

interface CapacitorHapticsPlugin {
  impact?: (opts: { style: ImpactStyle }) => Promise<void>;
  notification?: (opts: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }) => Promise<void>;
  selectionStart?: () => Promise<void>;
  selectionChanged?: () => Promise<void>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      Haptics?: CapacitorHapticsPlugin;
    };
  };
}

export async function triggerHapticImpact(
  style: ImpactStyle = 'MEDIUM',
  enabled = true
): Promise<'native' | 'web' | 'visual-only'> {
  if (!enabled || typeof window === 'undefined') return 'visual-only';

  const cap = (window as CapacitorWindow).Capacitor;
  const nativeHaptics = cap?.Plugins?.Haptics;
  if (nativeHaptics?.impact) {
    try {
      await nativeHaptics.impact({ style });
      return 'native';
    } catch {
      // Fall through to web vibration API
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      const pattern =
        style === 'HEAVY' ? [24, 30, 18] : style === 'MEDIUM' ? [18, 24, 12] : 10;
      const ok = navigator.vibrate(pattern);
      if (ok) return 'web';
    } catch {
      // Ignore browser vibration restriction
    }
  }

  return 'visual-only';
}

export async function triggerHapticSelection(enabled = true): Promise<void> {
  if (!enabled || typeof window === 'undefined') return;
  const cap = (window as CapacitorWindow).Capacitor;
  const nativeHaptics = cap?.Plugins?.Haptics;
  if (nativeHaptics?.selectionChanged) {
    try {
      await nativeHaptics.selectionChanged();
      return;
    } catch {
      // Fall through
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(8);
    } catch {
      // Ignore
    }
  }
}

export function detectImageFormat(fileName: string): { format: string; isAnimated: boolean } {
  const match = fileName.match(/\.([a-z0-9]+)$/i);
  const ext = (match?.[1] ?? 'JPG').toUpperCase();
  const normalized = ext === 'JPEG' ? 'JPG' : ext === 'TIF' ? 'TIFF' : ext;
  const isAnimated = normalized === 'GIF' || normalized === 'APNG';
  return { format: normalized, isAnimated };
}
