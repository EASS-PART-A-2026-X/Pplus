import { Archive, ArchiveRestore, ArrowDownToLine, ChevronLeft, ChevronRight, Copy, CopyPlus, Globe, Link2, Pencil, Printer, Truck, Wrench } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { type ItemFull } from '@/api/client';
import { BidiText } from '@/components/bidi';
import { Button, Chip, IconButton, PageHeader, Stamp, type OverflowItem } from '@/components/ui';
import { BarcodeLabelPrint } from '@/features/barcode-label';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { copyText } from '@/lib/clipboard';
import { useHotkeys } from '@/lib/forms';
import { fmtNum } from '@/lib/format';
import { isItemNavList, itemNeighbours, readItemList, rememberItemList } from '@/lib/item-nav';
import { stockState } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';
import { useItemEdit, usePublish } from '@/features/item/item-edit';

/* ── Header: breadcrumb + prev/next, name, identifiers, actions (G-2, ITEM-4, ITEM-5) ── */

export function ItemHeader({ item, categoryName, onEdit }: { item: ItemFull; categoryName?: string; onEdit: (tab: string, field: string) => void }) {
  const navigate = useNavigate();
  const phone = useMedia('(max-width: 767px)');
  const st = stockState(item);
  const edit = useItemEdit(item);
  const publish = usePublish(item);
  const [printing, setPrinting] = useState(false);
  const nav = useItemNav(item.id);
  const donePrinting = useCallback(() => setPrinting(false), []);

  const receipt = () => navigate(`/receipts/new?items=${item.id}`);
  const adjust = () => navigate(`/adjustments/new?items=${item.id}`);
  const editItem = () => onEdit('spec', 'name_he');

  const overflow: OverflowItem[] = [
    ...(phone
      ? ([
          { label: 'קבלה', icon: <ArrowDownToLine />, onSelect: receipt },
          { label: 'תקן יתרה', icon: <Wrench />, onSelect: adjust },
          { label: 'ערוך מוצר', icon: <Pencil />, onSelect: editItem },
          'separator',
        ] as OverflowItem[])
      : []),
    { label: 'שכפל מוצר', icon: <CopyPlus />, onSelect: () => navigate(`/items/new?from=${item.id}`) },
    { label: 'הדפס מדבקת ברקוד', icon: <Printer />, onSelect: () => setPrinting(true) },
    { label: 'העתק קישור', icon: <Link2 />, onSelect: () => void copyText(window.location.href, 'הקישור למוצר הועתק') },
    {
      label: item.is_published ? 'הסר מהאתר' : 'פרסם באתר',
      icon: <Globe />,
      disabled: publish.isPending,
      onSelect: () => publish.mutate(!item.is_published),
    },
    'separator',
    item.is_active
      ? {
          label: 'השבת מוצר',
          icon: <Archive />,
          danger: true,
          onSelect: () => void edit.change(shortName(item.name_he), { is_active: false }, { is_active: true }, 'המוצר הושבת'),
        }
      : {
          label: 'הפעל מוצר',
          icon: <ArchiveRestore />,
          onSelect: () => void edit.change(shortName(item.name_he), { is_active: true }, { is_active: false }, 'המוצר הופעל'),
        },
  ];

  return (
    <>
      <PageHeader
        back={
          <div className="mb-1 flex items-center justify-between gap-3">
            <Link to={nav.list?.from ?? '/items'} className="inline-block text-[13px] text-ink-2 hover:text-ink">
              מוצרים{categoryName ? ` / ${categoryName}` : ''}
            </Link>
            {nav.at && <ItemPager at={nav.at} go={nav.go} />}
          </div>
        }
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-balance">
              <TitleText text={shortName(item.name_he)} />
            </span>
            {st === 'out' && <Chip tone="danger">אזל</Chip>}
            {st === 'low' && <Chip tone="signal">מתחת לנקודת הזמנה</Chip>}
            {item.is_published && <Stamp>באתר</Stamp>}
            {!item.is_active && <Chip>לא פעיל</Chip>}
          </span>
        }
        meta={
          <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {phone && (
              // On a phone the stock figure leads, above the five metadata lines.
              <span data-header-stock className="basis-full text-[15px] text-ink">
                <span className="text-ink-2">זמין </span>
                <span className="font-semibold">
                  <Qty item={item} figure="available" />
                </span>
                <span className="text-ink-2"> · במלאי </span>
                <Qty item={item} figure="on_hand" />
              </span>
            )}
            <ItemSpecLine item={item} />
            <span>
              מק״ט <CopyValue value={item.sku} what="sku" />
            </span>
            {item.barcode && (
              <span>
                ברקוד <CopyValue value={item.barcode} what="barcode" />
              </span>
            )}
          </span>
        }
        secondary={
          <>
            {!phone && (
              <Button icon={<Pencil className="size-4" />} onClick={editItem}>
                ערוך
              </Button>
            )}
            <Button icon={<Wrench className="size-4" />} onClick={adjust}>
              תקן יתרה
            </Button>
            <Button icon={<ArrowDownToLine className="size-4" />} onClick={receipt}>
              קבלה
            </Button>
          </>
        }
        overflow={overflow}
        primary={{ label: 'משלוח', icon: <Truck className="size-4" />, onClick: () => navigate(`/shipments/new?items=${item.id}`) }}
      />
      {printing && <BarcodeLabelPrint item={item} onDone={donePrinting} />}
    </>
  );
}

/** The name, with a dimension and its unit ("75×90 ס״מ") kept on one line so the unit never orphans. */
function TitleText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d+(?:\.\d+)?\s*[×xX]\s*\d+(?:\.\d+)?\s*ס["״]מ)/).map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="whitespace-nowrap">
            <BidiText text={p} />
          </span>
        ) : (
          <BidiText key={i} text={p} />
        ),
      )}
    </>
  );
}

/** SKU / barcode: a click copies it (ITEM-4). */
function CopyValue({ value, what }: { value: string; what: 'sku' | 'barcode' }) {
  const name = what === 'sku' ? 'מק״ט' : 'ברקוד';
  return (
    <button
      type="button"
      onClick={() => void copyText(value, `${what === 'sku' ? 'המק״ט' : 'הברקוד'} ${value} הועתק`)}
      title={`העתק ${name}`}
      aria-label={`${name} ${value}. העתק`}
      className="group -mx-1 inline-flex items-baseline gap-1 rounded-s px-1 text-ink transition-colors hover:bg-mist"
    >
      <span className="ltr tnum">{value}</span>
      <Copy aria-hidden className="size-3 self-center text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </button>
  );
}

/** The list the person came from (router state or this tab's sessionStorage), J/K to move through it. */
function useItemNav(id: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const fromState = (location.state as { itemList?: unknown } | null)?.itemList;
  const list = useMemo(() => (isItemNavList(fromState) ? fromState : readItemList()), [fromState]);
  useEffect(() => {
    if (isItemNavList(fromState)) rememberItemList(fromState.ids, fromState.from);
  }, [fromState]);
  const at = itemNeighbours(list, id);
  const go = useCallback((to: string) => navigate(`/items/${to}`, { state: location.state }), [navigate, location.state]);
  const step = (dir: 1 | -1) => {
    // Not while a dialog (the explain drawer) has the keyboard.
    if (document.querySelector('[role="dialog"]')) return;
    // From the address bar, not the last render: a quick second press must move on from the new item.
    const cur = decodeURIComponent(window.location.pathname.split('/').pop() ?? id);
    const n = itemNeighbours(list, cur);
    const to = dir > 0 ? n?.next : n?.prev;
    if (to) go(to);
  };
  useHotkeys({ j: () => step(1), k: () => step(-1) }, { enabled: !!at });
  return { list, at, go };
}

function ItemPager({ at, go }: { at: NonNullable<ReturnType<typeof itemNeighbours>>; go: (id: string) => void }) {
  return (
    <nav aria-label="ניווט בין מוצרים" className="no-print flex shrink-0 items-center gap-0.5 text-[12.5px] text-ink-2">
      <IconButton size="s" label="המוצר הקודם (K)" disabled={!at.prev} onClick={() => at.prev && go(at.prev)} className="disabled:opacity-40">
        <ChevronRight className="size-4" aria-hidden />
      </IconButton>
      <span className="tnum px-1" aria-live="polite">
        {fmtNum(at.index + 1)} מתוך {fmtNum(at.total)}
      </span>
      <IconButton size="s" label="המוצר הבא (J)" disabled={!at.next} onClick={() => at.next && go(at.next)} className="disabled:opacity-40">
        <ChevronLeft className="size-4" aria-hidden />
      </IconButton>
    </nav>
  );
}
