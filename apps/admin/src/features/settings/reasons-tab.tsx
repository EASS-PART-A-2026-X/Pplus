import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, unwrap, type Reason } from '@/api/client';
import { useReasons } from '@/api/hooks';
import { DataTable, type Column } from '@/components/data-table';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Chip, Field, IconButton, Input } from '@/components/ui';
import { cx } from '@/lib/cx';
import { errText, Toggle, TabHeader } from './shared';

/* ── Adjustment reasons: the owners extend the list (02 §7.4) ──────── */

export function ReasonsTab() {
  const reasons = useReasons();
  const qc = useQueryClient();
  /** 'new', the reason being edited, or null (closed). The code is the reason's identity: set once. */
  const [editing, setEditing] = useState<Reason | 'new' | null>(null);
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [needsNote, setNeedsNote] = useState(false);
  const open = (r: Reason | 'new') => {
    setEditing(r);
    setName(r === 'new' ? '' : r.name_he);
    setCode(r === 'new' ? '' : r.code);
    setNeedsNote(r === 'new' ? false : r.requires_note);
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['adjustment-reasons'] });
  const create = useMutation({
    mutationFn: () =>
      cur
        ? unwrap(
            api.PATCH('/api/v1/adjustment-reasons/{code}', {
              params: { path: { code: cur.code } },
              body: { name_he: name.trim(), requires_note: needsNote } as never,
            }),
          )
        : unwrap(
            api.POST('/api/v1/adjustment-reasons', {
              body: { code, name_he: name.trim(), requires_note: needsNote, sort: (reasons.data?.length ?? 0) + 1 } as never,
            }),
          ),
    onSuccess: () => {
      refresh();
      setEditing(null);
      toast.success(cur ? 'הסיבה עודכנה' : 'הסיבה נוספה');
    },
    onError: (e) => toast.error(errText(e, cur ? 'העדכון נכשל.' : 'ההוספה נכשלה.')),
  });
  const toggle = useMutation({
    mutationFn: ({ c, body }: { c: string; body: Record<string, unknown> }) =>
      unwrap(api.PATCH('/api/v1/adjustment-reasons/{code}', { params: { path: { code: c } }, body: body as never })),
    onSuccess: refresh,
    onError: (e) => toast.error(errText(e, 'השינוי נכשל.')),
  });
  const columns: Column<Reason>[] = [
    {
      id: 'active',
      header: 'פעילה',
      className: 'w-20',
      cell: (r) => (
        <Toggle label={`${r.name_he} פעילה`} checked={r.is_active} onChange={(v) => toggle.mutate({ c: r.code, body: { is_active: v } })} />
      ),
    },
    {
      id: 'name',
      header: 'סיבה',
      // Name, code and note requirement in one cell: three narrow columns wrapped the names on a phone.
      cell: (r) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cx('text-[14.5px] font-medium', !r.is_active && 'text-ink-2')}>{r.name_he}</span>
            {r.requires_note && <Chip>דורשת הערה</Chip>}
            {!r.is_active && <span className="text-[12.5px] text-ink-3">כבויה, לא תוצע בהתאמה חדשה</span>}
          </div>
          <div className="text-[12.5px] text-ink-3">
            <bdi dir="ltr">{r.code}</bdi>
          </div>
        </div>
      ),
    },
  ];
  return (
    <div id="reasons">
      <TabHeader
        title="סיבות התאמה"
        text="כל התאמת מלאי נרשמת עם אחת הסיבות האלה. סיבה שכבר בשימוש אפשר לכבות, לא למחוק."
        aside={
          <Button id="reason-new" size="s" icon={<Plus className="size-4" />} onClick={() => open('new')}>
            סיבה חדשה
          </Button>
        }
      />
      <DataTable
        label="סיבות התאמה"
        rows={reasons.data}
        columns={columns}
        rowKey={(r) => r.code}
        loading={reasons.isLoading}
        error={reasons.error}
        onRetry={() => reasons.refetch()}
        pageSize={0}
        stickyHeader={false}
        empty="עוד אין סיבות התאמה. בלי סיבה אי אפשר לרשום התאמת מלאי."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => open('new')}>
            הוסף סיבה ראשונה
          </Button>
        }
        rowClassName={(r) => (r.is_active ? undefined : 'bg-mist/30')}
        rowActions={(r) => (
          <IconButton size="s" label={`ערוך ${r.name_he}`} onClick={() => open(r)}>
            <Pencil className="size-4" />
          </IconButton>
        )}
      />
      <Modal open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={cur ? 'עריכת סיבת התאמה' : 'סיבת התאמה חדשה'} width={440}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="שם" htmlFor="rs-name" required>
            <Input id="rs-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="החזרה מלקוח" />
          </Field>
          <Field
            label="קוד"
            htmlFor="rs-code"
            required
            hint={cur ? 'הקוד נשמר בכל התאמה שנרשמה, ולכן אי אפשר לשנות אותו.' : 'אותיות אנגליות קטנות וקו תחתון, למשל customer_return'}
          >
            <Input
              id="rs-code"
              dir="ltr"
              disabled={!!cur}
              value={code}
              onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z_]/g, ''))}
              className="text-end"
            />
          </Field>
          <label className="flex items-center gap-3 text-[14px]">
            <Toggle label="דורשת הערה" checked={needsNote} onChange={setNeedsNote} />
            דורשת הערה חופשית
          </label>
          <div className="flex flex-row-reverse justify-start gap-2 pt-2">
            <Button type="submit" variant="primary" disabled={!name.trim() || !code} loading={create.isPending}>
              {cur ? 'שמור' : 'הוסף סיבה'}
            </Button>
            <ModalClose asChild>
              <Button type="button" variant="quiet">
                ביטול
              </Button>
            </ModalClose>
          </div>
        </form>
      </Modal>
    </div>
  );
}
