import Link from 'next/link';
import { site, telHref } from '@/content/site';

export function Footer() {
  return (
    <footer className="border-t border-line bg-mist text-body-s">
      {/* Bottom padding keeps the last line clear of the two floating buttons. */}
      <div className="wrap flex flex-wrap items-center gap-x-6 gap-y-2 pt-6 pb-24 text-ink-2">
        <span className="font-medium text-ink">{site.legalName}</span>
        <span>{site.address}</span>
        <a href={telHref(site.phone)} className="hover:underline">
          <span dir="ltr" className="ltr">
            {site.phone}
          </span>
        </a>
        <a href={`mailto:${site.email}`} className="hover:underline">
          <span dir="ltr" className="ltr">
            {site.email}
          </span>
        </a>
        <Link href="/accessibility" className="ms-auto font-medium text-ink underline underline-offset-4">
          הצהרת נגישות
        </Link>
      </div>
    </footer>
  );
}
