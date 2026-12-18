export interface PromoBanner {
  id: string;
  /** Replace with any image path or HTTPS image URL */
  image: string;
  /** Destination URL opened when a user taps or clicks the banner */
  link: string;
  /** Accessible alt text for the banner */
  alt: string;
  /** Optional caption shown over the bottom edge; leave empty if your banner image already has text */
  title?: string;
  subtitle?: string;
}

export interface AdContactConfig {
  text: string;
  linkLabel: string;
  /** Replace with your Telegram contact or bot URL (e.g. https://t.me/your_id) */
  url: string;
}

export const SITE_BRAND_NAME = 'Tveezal BG';

export const DEFAULT_WORKER_URL = 'https://tveezalbg.missradha0000.workers.dev';
export const FALLBACK_WORKER_URL = 'https://bg-remover.missradha0000.workers.dev';

/**
 * Optional backend API base URL.
 * Can be overridden via VITE_API_BASE_URL environment variable.
 */
export const API_BASE_URL: string = (
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL)
    : ''
).trim().replace(/\/+$/, '');

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  if (API_BASE_URL) return API_BASE_URL;
  const host = window.location.hostname;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.run.app')
  ) {
    return '';
  }
  // When running on GitHub Pages (missradha0000.github.io) or outside local dev,
  // route requests to the Cloudflare Worker backend.
  return DEFAULT_WORKER_URL;
}

/**
 * Edit, add, or reorder promotional banners below.
 * Changes take effect automatically in the auto-scrolling banner strip.
 */
export const PROMO_BANNERS: ReadonlyArray<PromoBanner> = [
  {
    id: 'emotch-tech-deals',
    image: './src/assets/images/banner_tech_deals_1796895744607.jpg',
    link: 'https://t.me/emotch',
    alt: 'Emotch Deals — Daily Tech & Audio Picks',
    title: 'Emotch Deals',
    subtitle: 'Daily smartwatch & audio drops',
  },
  {
    id: 'emotch-gadget-offers',
    image: './src/assets/images/banner_gadget_drop_1796895746602.jpg',
    link: 'https://t.me/emotch',
    alt: 'Top Gadget & Accessory Offers on Emotch Deals',
    title: 'Top Gadget Drops',
    subtitle: 'Curated deals on headphones & gear',
  },
  {
    id: 'emotch-lifestyle-picks',
    image: './src/assets/images/banner_lifestyle_picks_1796895744577.jpg',
    link: 'https://t.me/emotch',
    alt: 'Everyday Lifestyle Finds on Emotch Deals',
    title: 'Everyday Essentials',
    subtitle: 'Handpicked offers updated daily',
  },
];

/**
 * Footer contact link for banner placements and advertisements.
 * Replace `url` with your Telegram username or bot link whenever ready.
 */
export const AD_CONTACT: AdContactConfig = {
  text: 'Want to feature your banner or advertise here?',
  linkLabel: 'Contact us in Telegram Bot',
  url: 'https://t.me/emotch',
};
