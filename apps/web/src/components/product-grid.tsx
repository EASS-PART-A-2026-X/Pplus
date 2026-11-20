'use client';

export type Card = { id: string; name: string; line: string; src: string };

/** The event the quote form listens for, so a tapped product is already filled in. */
export const PRODUCT_EVENT = 'pplus:product';

/**
 * Photos first: a buyer recognises the product faster than they can read its name.
 * Every card leads to the one action on the page, with the product already chosen.
 */
export function ProductGrid({ cards }: { cards: Card[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 lg:grid-cols-4">
      {cards.map((c) => (
        <li key={c.id}>
          <a href="#quote" onClick={() => window.dispatchEvent(new CustomEvent(PRODUCT_EVENT, { detail: c.name }))} className="group flex h-full flex-col overflow-hidden rounded-m border border-line bg-paper hover:border-ink">
            <img src={c.src} alt="" width={450} height={300} loading="lazy" decoding="async" className="aspect-[3/2] w-full object-contain p-2" />
            <span className="flex flex-1 flex-col border-t border-line p-3 sm:p-4">
              <span className="font-semibold">{c.name}</span>
              <span className="mt-1 hidden flex-1 text-body-s text-ink-2 sm:block">{c.line}</span>
              <span className="mt-2 text-body-s font-medium text-bag group-hover:underline">
                הצעת מחיר<span className="sr-only"> ל{c.name}</span>
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
