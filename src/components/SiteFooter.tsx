import type { AdContactConfig } from '../data/siteConfig';
import { getTelegramWebApp } from '../types/telegram';

interface SiteFooterProps {
  brandName: string;
  adContact: AdContactConfig;
}

export function SiteFooter({ brandName, adContact }: SiteFooterProps) {
  const handleContactClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const tg = getTelegramWebApp();
    if (
      tg &&
      typeof tg.openTelegramLink === 'function' &&
      /^https:\/\/t\.me\//i.test(adContact.url)
    ) {
      e.preventDefault();
      tg.openTelegramLink(adContact.url);
    }
  };

  return (
    <footer className="border-t border-stone-900/10 bg-[#FDE047]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
        <div className="text-xs font-bold text-stone-950">{brandName}</div>

        <p className="text-xs sm:text-sm text-stone-900 leading-relaxed">
          {adContact.text}{' '}
          <a
            href={adContact.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleContactClick}
            className="font-bold text-stone-950 underline underline-offset-4 hover:text-stone-700 transition-colors"
          >
            {adContact.linkLabel}
          </a>
        </p>
      </div>
    </footer>
  );
}
