import { Chat, Mail, Phone, Pin } from '@/components/icons';
import { ProductGrid } from '@/components/product-grid';
import { QuoteForm } from '@/components/quote-form';
import { customers, products } from '@/content/products';
import { site, telHref } from '@/content/site';
import { image } from '@/lib/images';
import { whatsappHello } from '@/lib/lead';

/**
 * One page, one action. A buyer decides in the first seconds whether a supplier is
 * relevant and safe, so the page answers, in order: what do you make, can I trust you,
 * do you have my product, how do I get a price.
 */
export default function Home() {
  const cards = products.map((p) => ({ id: p.id, name: p.name, line: p.line, src: image(p.image) }));
  const heroTiles = ['trash.jpg', 'perforated.jpg', 'dog.jpg', 'drawstring.jpg'] as const;
  const proof = [
    [`מאז ${site.foundedYear}`, 'יצרן ישראלי'],
    ['ISO 9001:2015', 'בקרת איכות'],
    ['כל מידה ועובי', 'ייצור לפי הזמנה'],
    ['כל הארץ', 'אספקה עד אליכם'],
  ];
  const steps = [
    ['שולחים מה צריך', 'מוצר, מידה וכמות. גם תמונה בוואטסאפ מספיקה.'],
    ['מקבלים הצעת מחיר', 'בכתב, בלי התחייבות.'],
    ['מקבלים את הסחורה', 'אספקה לכל הארץ.'],
  ];

  return (
    <>
      <section className="wrap grid items-center gap-8 py-10 lg:grid-cols-2 lg:gap-16 lg:py-20">
        <div>
          <h1 className="display-xl">שקיות וגלילי פוליאתילן, ישר מהמפעל.</h1>
          <p className="mt-4 max-w-[34ch] text-body-l text-ink-2">מייצרים מאז {site.foundedYear}, בכל מידה ועובי. אספקה לכל הארץ.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href="#quote" className="btn btn-primary btn-l">
              קבלו הצעת מחיר
            </a>
            <a href={whatsappHello()} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-l">
              <Chat size={20} />
              וואטסאפ
            </a>
          </div>
          <div className="mt-8 flex items-center gap-3">
            <img src={image('iso.png')} alt="תו תקן ISO 9001:2015" width={56} height={56} className="size-14" />
            <p className="text-body-s text-ink-2">
              המפעל עובד לפי תקן{' '}
              <span dir="ltr" className="ltr font-medium text-ink">
                ISO 9001:2015
              </span>
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3" aria-hidden="true">
          {heroTiles.map((key) => (
            <div key={key} className="rounded-m bg-mist p-3">
              <img src={image(key)} alt="" width={450} height={300} className="aspect-[3/2] w-full object-contain mix-blend-multiply" />
            </div>
          ))}
        </div>
      </section>

      <section aria-label="למה פלסט פלוס" className="border-y border-line bg-mist">
        <dl className="wrap grid grid-cols-2 gap-x-6 gap-y-5 py-6 lg:grid-cols-4">
          {proof.map(([value, label]) => (
            <div key={value}>
              <dd className="font-display text-[1.375rem] leading-tight font-bold">
                <bdi>{value}</bdi>
              </dd>
              <dt className="text-body-s text-ink-2">{label}</dt>
            </div>
          ))}
        </dl>
      </section>

      <section id="products" aria-labelledby="products-title" className="wrap py-12 lg:py-20">
        <h2 id="products-title" className="display-l">
          מה אתם צריכים?
        </h2>
        <p className="mt-2 text-body-l text-ink-2">בחרו מוצר, ונחזור אליכם עם מחיר.</p>
        <div className="mt-8">
          <ProductGrid cards={cards} />
        </div>
        <p className="mt-6 text-ink-2">
          לא מצאתם? מייצרים גם לפי מידה.{' '}
          <a href="#quote" className="font-medium text-bag underline underline-offset-4">
            ספרו לנו מה צריך
          </a>
        </p>
      </section>

      <section id="how" aria-labelledby="how-title" className="border-y border-line bg-mist">
        <div className="wrap py-12 lg:py-16">
          <h2 id="how-title" className="display-l">
            איך מזמינים
          </h2>
          <ol className="mt-8 grid gap-6 md:grid-cols-3">
            {steps.map(([title, text], i) => (
              <li key={title} className="flex gap-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ink font-semibold text-white" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h3 className="text-title font-semibold">{title}</h3>
                  <p className="mt-1 text-ink-2">{text}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-10 border-t border-line pt-6">
            <h3 className="text-body-s font-medium text-ink-2">מספקים ל</h3>
            <ul className="mt-3 flex flex-wrap gap-2">
              {customers.map((c) => (
                <li key={c} className="rounded-s border border-line bg-paper px-3 py-1.5 text-body-s font-medium">
                  {c}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="quote" aria-labelledby="quote-title" className="wrap grid gap-10 py-12 lg:grid-cols-5 lg:gap-16 lg:py-20">
        <div className="lg:col-span-3">
          <h2 id="quote-title" className="display-l">
            קבלו הצעת מחיר
          </h2>
          <p className="mt-2 text-body-l text-ink-2">{site.responsePromise ? `נחזור אליכם ${site.responsePromise}.` : 'שלושה שדות, ונחזור אליכם עם מחיר.'}</p>
          <div className="mt-8">
            <QuoteForm />
          </div>
        </div>
        <div className="lg:col-span-2">
          <h2 className="text-title font-semibold">מעדיפים לדבר?</h2>
          <ul className="mt-4 grid gap-1">
            <li>
              <a href={telHref(site.phone)} className="-mx-3 flex min-h-12 items-center gap-3 rounded-s px-3 hover:bg-mist">
                <Phone className="shrink-0 text-bag" />
                <span dir="ltr" className="ltr text-title font-semibold">
                  {site.phone}
                </span>
              </a>
            </li>
            <li>
              <a href={whatsappHello()} target="_blank" rel="noopener noreferrer" className="-mx-3 flex min-h-12 items-center gap-3 rounded-s px-3 font-medium hover:bg-mist">
                <Chat className="shrink-0 text-bag" />
                הודעה בוואטסאפ
              </a>
            </li>
            <li>
              <a href={`mailto:${site.email}`} className="-mx-3 flex min-h-12 items-center gap-3 rounded-s px-3 font-medium hover:bg-mist">
                <Mail className="shrink-0 text-bag" />
                <span dir="ltr" className="ltr">
                  {site.email}
                </span>
              </a>
            </li>
            <li className="flex min-h-12 items-center gap-3 text-ink-2">
              <Pin className="shrink-0" />
              {site.address}
            </li>
          </ul>
          {site.hours ? <p className="mt-3 text-body-s text-ink-2">שעות פעילות: {site.hours}</p> : null}
        </div>
      </section>
    </>
  );
}
