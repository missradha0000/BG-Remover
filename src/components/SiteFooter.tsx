interface SiteFooterProps {
  brandName: string;
}

export function SiteFooter({ brandName }: SiteFooterProps) {
  return (
    <footer className="border-t border-stone-900/10 bg-[#FDE047]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-center sm:justify-start">
        <div className="text-xs font-bold text-stone-950">{brandName}</div>
      </div>
    </footer>
  );
}
