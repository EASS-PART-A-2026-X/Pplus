import { Copy, MapPin } from 'lucide-react';
import type { Customer } from '@/api/client';
import { Chip } from '@/components/ui';
import { copyText } from '@/features/partners/contact';

type Address = Customer['addresses'][number];

const addressLine = (a: Address) => [a.street, a.city, a.zip].filter(Boolean).join(', ');

/**
 * A customer's delivery addresses, default first, each with a copy button so the address can be
 * pasted straight into the driver's message instead of calling the customer to ask.
 */
export function AddressList({ addresses, onAdd }: { addresses: Customer['addresses']; onAdd?: () => void }) {
  const list = addresses.slice().sort((a, b) => Number(b.is_default) - Number(a.is_default));
  return (
    <section aria-labelledby="sec-addresses">
      <h2 id="sec-addresses" className="mb-2 text-title-s font-semibold">
        כתובות למשלוח
      </h2>
      {!list.length ? (
        <p className="text-[14px] text-ink-2">
          אין כתובת שמורה.
          {onAdd && (
            <>
              {' '}
              <button type="button" onClick={onAdd} className="font-medium text-bag hover:underline">
                הוסף
              </button>
            </>
          )}
        </p>
      ) : (
        <ul className="divide-y divide-line border-y border-line text-[14px]">
          {list.map((a, i) => (
            <li key={i} className="flex items-start gap-2 py-2">
              <MapPin className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.label || a.city}</span>
                  {a.is_default && list.length > 1 && <Chip tone="bag">ברירת מחדל</Chip>}
                </span>
                <span className="block text-[13px] text-ink-2">{addressLine(a)}</span>
              </span>
              <button
                type="button"
                onClick={() => void copyText(addressLine(a), 'הכתובת')}
                aria-label={`העתק כתובת: ${addressLine(a)}`}
                title="העתק כתובת"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-s text-ink-2 hover:bg-mist hover:text-ink"
              >
                <Copy className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
