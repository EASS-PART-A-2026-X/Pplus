import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, unwrap, type Category, type Uom } from '@/api/client';
import { useAllItems, useCategories, useUoms } from '@/api/hooks';
import { DataTable, type Column } from '@/components/data-table';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Chip, Field, IconButton, Input, Select } from '@/components/ui';
import { fmtNum } from '@/lib/format';
import { toastUndo } from '@/lib/undo';
import { errText, Toggle, TabHeader } from './shared';

/* ── Categories and units of measure (SET-2, use case C08) ─────────── */

export const usedText = (n: number) => (n === 1 ? 'מוצר אחד' : `${fmtNum(n)} מוצרים`);

export function CatalogTab() {
  return (
    <div className="space-y-10">
      <CategoriesSection />
      <UomsSection />
    </div>
  );
}

function CategoriesSection() {
  const cats = useCategories();
  const items = useAllItems();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items.data ?? []) m.set(it.category_id, (m.get(it.category_id) ?? 0) + 1);
    return m;
  }, [items.data]);
  const rows = useMemo(
    () => (cats.data ? [...cats.data].sort((a, b) => a.sort - b.sort || a.name_he.localeCompare(b.name_he, 'he')) : undefined),
    [cats.data],
  );

  const remove = async (c: Category) => {
    try {
      await unwrap(api.DELETE('/api/v1/categories/{category_id}', { params: { path: { category_id: c.id } } }));
    } catch (e) {
      toast.error(errText(e, 'המחיקה נכשלה.'));
      return;
    }
    await refresh();
    toastUndo({
      message: `הקטגוריה "${c.name_he}" נמחקה`,
      undo: async () => {
        await unwrap(
          api.POST('/api/v1/categories', { body: { slug: c.slug, name_he: c.name_he, name_en: c.name_en, sort: c.sort } as never }),
        );
        await refresh();
      },
      undoneMessage: 'הקטגוריה הוחזרה',
    });
  };

  const columns: Column<Category>[] = [
    {
      id: 'name',
      header: 'שם',
      cell: (c) => (
        <div>
          <div className="font-medium">{c.name_he}</div>
          {c.name_en && (
            <div className="text-[12.5px] text-ink-3">
              <bdi dir="ltr">{c.name_en}</bdi>
            </div>
          )}
        </div>
      ),
    },
    { id: 'slug', header: 'מזהה', cell: (c) => <span className="ltr text-[12.5px] text-ink-2">{c.slug}</span> },
    {
      id: 'used',
      header: 'מוצרים',
      num: true,
      cell: (c) => (items.data ? <span className="tnum">{fmtNum(usage.get(c.id) ?? 0)}</span> : '…'),
    },
  ];

  return (
    <section id="categories" aria-labelledby="cats-h">
      <TabHeader
        id="cats-h"
        title="קטגוריות"
        text="כל מוצר שייך לקטגוריה אחת. קטגוריה שיש בה מוצרים אי אפשר למחוק."
        aside={
          <Button size="s" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            קטגוריה חדשה
          </Button>
        }
      />
      <DataTable
        label="קטגוריות"
        rows={rows}
        columns={columns}
        rowKey={(c) => c.id}
        loading={cats.isLoading}
        error={cats.error}
        onRetry={() => cats.refetch()}
        pageSize={0}
        dense
        stickyHeader={false}
        empty="עוד אין קטגוריות. כל מוצר צריך קטגוריה, אז מתחילים כאן."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            הוסף קטגוריה ראשונה
          </Button>
        }
        rowActions={(c) => {
          const n = usage.get(c.id) ?? 0;
          return (
            <>
              <IconButton size="s" label={`ערוך ${c.name_he}`} onClick={() => setEditing(c)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                size="s"
                label={n ? `אי אפשר למחוק את ${c.name_he}: יש בה ${usedText(n)}` : `מחק ${c.name_he}`}
                disabled={n > 0 || !items.data}
                className="disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                onClick={() => void remove(c)}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </>
          );
        }}
      />
      <CategoryModal
        key={editing === 'new' ? 'new' : (editing?.id ?? 'closed')}
        editing={editing}
        nextSort={Math.max(0, ...(cats.data ?? []).map((c) => c.sort)) + 1}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />
    </section>
  );
}

function CategoryModal({
  editing,
  nextSort,
  onClose,
  onSaved,
}: {
  editing: Category | 'new' | null;
  nextSort: number;
  onClose: () => void;
  onSaved: () => unknown;
}) {
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState(cur?.name_he ?? '');
  const [nameEn, setNameEn] = useState(cur?.name_en ?? '');
  const [slug, setSlug] = useState(cur?.slug ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = { name_he: name.trim(), name_en: nameEn.trim() || null, slug };
      return cur
        ? unwrap(api.PATCH('/api/v1/categories/{category_id}', { params: { path: { category_id: cur.id } }, body: body as never }))
        : unwrap(api.POST('/api/v1/categories', { body: { ...body, sort: nextSort } as never }));
    },
    onSuccess: async () => {
      await onSaved();
      onClose();
      toast.success(cur ? 'הקטגוריה עודכנה' : 'הקטגוריה נוספה');
    },
    onError: (e) => toast.error(errText(e, 'השמירה נכשלה.')),
  });
  return (
    <Modal open={editing !== null} onOpenChange={(o) => !o && onClose()} title={cur ? 'עריכת קטגוריה' : 'קטגוריה חדשה'} width={440}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="שם" htmlFor="cat-name" required>
          <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="שקיות אשפה" />
        </Field>
        <Field label="שם באנגלית" htmlFor="cat-en">
          <Input id="cat-en" dir="ltr" className="text-end" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="מזהה" htmlFor="cat-slug" required hint="אותיות אנגליות קטנות, ספרות ומקף, למשל trash-bags. משמש בכתובות ובייבוא.">
          <Input
            id="cat-slug"
            dir="ltr"
            className="text-end"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64))}
          />
        </Field>
        <div className="flex flex-row-reverse justify-start gap-2 pt-2">
          <Button type="submit" variant="primary" disabled={!name.trim() || !slug} loading={save.isPending}>
            {cur ? 'שמור' : 'הוסף קטגוריה'}
          </Button>
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
        </div>
      </form>
    </Modal>
  );
}

function UomsSection() {
  const uoms = useUoms();
  const items = useAllItems();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Uom | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['uoms'] });
  // The list endpoint gives each item's base and display unit; deeper units of a chain are
  // checked by the server (409 uom.in_use).
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items.data ?? [])
      for (const u of new Set([it.base_uom_code, it.display_uom_code])) m.set(u, (m.get(u) ?? 0) + 1);
    return m;
  }, [items.data]);

  const remove = async (u: Uom) => {
    try {
      await unwrap(api.DELETE('/api/v1/uoms/{code}', { params: { path: { code: u.code } } }));
    } catch (e) {
      toast.error(errText(e, 'המחיקה נכשלה.'));
      return;
    }
    await refresh();
    toastUndo({
      message: `היחידה "${u.name_he}" נמחקה`,
      undo: async () => {
        await unwrap(
          api.POST('/api/v1/uoms', {
            body: { code: u.code, name_he: u.name_he, name_en: u.name_en, precision: u.precision, is_weight: u.is_weight } as never,
          }),
        );
        await refresh();
      },
      undoneMessage: 'היחידה הוחזרה',
    });
  };

  const columns: Column<Uom>[] = [
    {
      id: 'name',
      header: 'שם',
      cell: (u) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{u.name_he}</span>
          {u.is_weight && <Chip>משקל</Chip>}
        </div>
      ),
    },
    { id: 'code', header: 'קוד', cell: (u) => <span className="ltr text-[12.5px] text-ink-2">{u.code}</span> },
    { id: 'precision', header: 'ספרות אחרי הנקודה', num: true, cell: (u) => <span className="tnum">{u.precision}</span> },
    {
      id: 'used',
      header: 'מוצרים',
      num: true,
      title: 'מוצרים שזו יחידת הבסיס או יחידת התצוגה שלהם',
      cell: (u) => (items.data ? <span className="tnum">{fmtNum(usage.get(u.code) ?? 0)}</span> : '…'),
    },
  ];

  return (
    <section id="uoms" aria-labelledby="uoms-h">
      <TabHeader
        id="uoms-h"
        title="יחידות מידה"
        text="הרשימה שממנה בונים את שרשרת היחידות של כל מוצר (יחידה ← גליל ← קרטון). יחידה שמוצר משתמש בה אי אפשר למחוק."
        aside={
          <Button size="s" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            יחידה חדשה
          </Button>
        }
      />
      <DataTable
        label="יחידות מידה"
        rows={uoms.data}
        columns={columns}
        rowKey={(u) => u.code}
        loading={uoms.isLoading}
        error={uoms.error}
        onRetry={() => uoms.refetch()}
        pageSize={0}
        dense
        stickyHeader={false}
        empty="עוד אין יחידות מידה. בלי יחידה אי אפשר ליצור מוצר."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            הוסף יחידה ראשונה
          </Button>
        }
        rowActions={(u) => {
          const n = usage.get(u.code) ?? 0;
          return (
            <>
              <IconButton size="s" label={`ערוך ${u.name_he}`} onClick={() => setEditing(u)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                size="s"
                label={n ? `אי אפשר למחוק את ${u.name_he}: ${usedText(n)} משתמשים בה` : `מחק ${u.name_he}`}
                disabled={n > 0 || !items.data}
                className="disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                onClick={() => void remove(u)}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </>
          );
        }}
      />
      <UomModal key={editing === 'new' ? 'new' : (editing?.code ?? 'closed')} editing={editing} onClose={() => setEditing(null)} onSaved={refresh} />
    </section>
  );
}

function UomModal({ editing, onClose, onSaved }: { editing: Uom | 'new' | null; onClose: () => void; onSaved: () => unknown }) {
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState(cur?.name_he ?? '');
  const [code, setCode] = useState(cur?.code ?? '');
  const [precision, setPrecision] = useState(cur?.precision ?? 0);
  const [isWeight, setIsWeight] = useState(cur?.is_weight ?? false);
  const save = useMutation({
    mutationFn: () => {
      const body = { name_he: name.trim(), precision, is_weight: isWeight };
      return cur
        ? unwrap(api.PATCH('/api/v1/uoms/{code}', { params: { path: { code: cur.code } }, body: body as never }))
        : unwrap(api.POST('/api/v1/uoms', { body: { ...body, code } as never }));
    },
    onSuccess: async () => {
      await onSaved();
      onClose();
      toast.success(cur ? 'היחידה עודכנה' : 'היחידה נוספה');
    },
    onError: (e) => toast.error(errText(e, 'השמירה נכשלה.')),
  });
  return (
    <Modal open={editing !== null} onOpenChange={(o) => !o && onClose()} title={cur ? 'עריכת יחידת מידה' : 'יחידת מידה חדשה'} width={440}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="שם" htmlFor="uom-name" required>
          <Input id="uom-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="משטח" />
        </Field>
        <Field
          label="קוד"
          htmlFor="uom-code"
          required
          hint={cur ? 'הקוד קבוע: מוצרים ומסמכים מפנים אליו.' : 'אותיות אנגליות קטנות וקו תחתון, למשל pallet. אי אפשר לשנות אחר כך.'}
        >
          <Input
            id="uom-code"
            dir="ltr"
            className="text-end"
            value={code}
            disabled={!!cur}
            onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z_]/g, '').slice(0, 16))}
          />
        </Field>
        <Field label="ספרות אחרי הנקודה" htmlFor="uom-precision" hint="0 ליחידות שנספרות שלמות; 3 לק״ג, למשל.">
          <Select id="uom-precision" className="w-32" value={String(precision)} onChange={(e) => setPrecision(Number(e.target.value))}>
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex items-center gap-3 text-[14px]">
          <Toggle label="יחידת משקל" checked={isWeight} onChange={setIsWeight} />
          יחידת משקל (שוקלים, לא סופרים)
        </label>
        <div className="flex flex-row-reverse justify-start gap-2 pt-2">
          <Button type="submit" variant="primary" disabled={!name.trim() || !code} loading={save.isPending}>
            {cur ? 'שמור' : 'הוסף יחידה'}
          </Button>
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
        </div>
      </form>
    </Modal>
  );
}
