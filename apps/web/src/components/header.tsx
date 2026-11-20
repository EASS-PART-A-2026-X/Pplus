import { site, telHref } from '@/content/site';
import { image } from '@/lib/images';
import { Phone } from './icons';

export function Header() {
  return (
    <header className="no-print sticky top-0 z-40 border-b border-line bg-paper">
      <div className="wrap flex h-16 items-center gap-3 sm:gap-6">
        <a href="/" className="flex shrink-0 items-center gap-2.5" aria-label={`${site.name}, לראש העמוד`}>
          <img src={image('logo.jpg')} alt="" width={36} height={36} className="size-9 rounded-s" />
          <span className="brand-name font-display text-[1.375rem] leading-none font-bold">{site.name}</span>
        </a>
        <nav aria-label="ניווט ראשי" className="ms-4 hidden gap-1 md:flex">
          {[
            ['/#products', 'מוצרים'],
            ['/#how', 'איך מזמינים'],
            ['/#quote', 'צור קשר'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="inline-flex h-10 items-center rounded-s px-3 font-medium hover:bg-mist">
              {label}
            </a>
          ))}
        </nav>
        <div className="ms-auto flex items-center gap-1 sm:gap-3">
          <a href={telHref(site.phone)} className="hidden h-11 items-center gap-2 rounded-s px-3 font-medium hover:bg-mist sm:inline-flex">
            <Phone size={18} className="text-bag" />
            <span dir="ltr" className="ltr">
              {site.phone}
            </span>
          </a>
          <a href={telHref(site.phone)} aria-label={`התקשרו: ${site.phone}`} className="grid size-11 place-items-center rounded-s hover:bg-mist sm:hidden">
            <Phone />
          </a>
          <a href="/#quote" className="btn btn-primary whitespace-nowrap">
            הצעת מחיר
          </a>
        </div>
      </div>
    </header>
  );
}
