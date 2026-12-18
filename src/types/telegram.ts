export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramWebApp {
  ready: () => void;
  expand: () => void;
  close?: () => void;
  sendData?: (data: string) => void;
  openTelegramLink?: (url: string) => void;
  showAlert?: (message: string, callback?: () => void) => void;
  downloadFile?: (params: { url: string; file_name: string }) => void;
  initData?: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
    query_id?: string;
  };
  colorScheme?: 'light' | 'dark';
  platform?: string;
  version?: string;
  HapticFeedback?: {
    impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
    notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
    selectionChanged?: () => void;
  };
}

export interface SendFileResult {
  ok: boolean;
  messageId?: number;
  fileName?: string;
  error?: string;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

export type ModelQuality = 'isnet' | 'isnet_fp16';
export type CompareMode = 'side-by-side' | 'slider';
export type BackdropId = 'transparent' | 'white' | 'yellow' | 'charcoal';
export type DeliveryMode = 'builtin' | 'custom';

export interface AppSettings {
  brandName: string;
  deliveryMode: DeliveryMode;
  customEndpoint: string;
}

export const FREE_IMAGE_LIMIT = 2;
export const TELEGRAM_CHANNEL_HANDLE = '@emotch';
export const TELEGRAM_CHANNEL_NAME = 'Emotch Deals';
export const TELEGRAM_CHANNEL_URL = 'https://t.me/emotch';

export interface UsageState {
  usedCount: number;
  unlimitedUnlocked: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  brandName: 'Tveezal BG',
  deliveryMode: 'builtin',
  customEndpoint: '',
};

const STORAGE_KEY = 'tg_bg_remover_settings_v1';
const USAGE_STORAGE_KEY = 'tveezal_bg_usage_v1';

export function loadUsageState(): UsageState {
  try {
    const raw = window.localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return { usedCount: 0, unlimitedUnlocked: false };
    const parsed = JSON.parse(raw) as Partial<UsageState>;
    const usedCount =
      typeof parsed.usedCount === 'number' && Number.isFinite(parsed.usedCount) && parsed.usedCount >= 0
        ? Math.floor(parsed.usedCount)
        : 0;
    return {
      usedCount,
      unlimitedUnlocked: Boolean(parsed.unlimitedUnlocked),
    };
  } catch {
    return { usedCount: 0, unlimitedUnlocked: false };
  }
}

export function saveUsageState(state: UsageState): void {
  try {
    window.localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in restricted webviews
  }
}

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const savedBrand =
      typeof parsed.brandName === 'string' ? parsed.brandName.trim() : '';
    const resolvedBrand =
      savedBrand && savedBrand !== 'AI Background Remover'
        ? savedBrand.slice(0, 60)
        : DEFAULT_SETTINGS.brandName;
    return {
      brandName: resolvedBrand,
      deliveryMode: parsed.deliveryMode === 'custom' ? 'custom' : 'builtin',
      customEndpoint:
        typeof parsed.customEndpoint === 'string' ? parsed.customEndpoint.trim() : '',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in restricted webviews
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  const tg = window.Telegram?.WebApp;
  if (!tg) return null;
  return tg;
}

export function isInsideTelegramContext(tg: TelegramWebApp | null): boolean {
  if (!tg) return false;
  if (Boolean(tg.initData && tg.initData.length > 0) || Boolean(tg.initDataUnsafe?.user?.id)) {
    return true;
  }
  return Boolean(tg.platform && tg.platform !== 'unknown');
}

export function getTelegramInitData(tg: TelegramWebApp | null = getTelegramWebApp()): string {
  return tg?.initData ?? '';
}

export function getTelegramUserId(tg: TelegramWebApp | null = getTelegramWebApp()): number | null {
  return tg?.initDataUnsafe?.user?.id ?? null;
}
