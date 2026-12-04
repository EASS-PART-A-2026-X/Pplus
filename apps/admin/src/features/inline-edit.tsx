import { Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Input, Select } from '@/components/ui';
import { cx } from '@/lib/cx';

/* Inline editing (ITEM-1): the value is a button; a click turns it into a field; Enter saves,
   Esc cancels, leaving the field saves a change (or cancels when nothing changed). */

export type InlineOption = { value: string; label: string };

export type InlineFieldProps = {
  id: string;
  /** The field's name: its label, and the start of the value button's accessible name. */
  label: string;
  /** Visible label when it should read differently from `label` ("1 קרטון ="). */
  caption?: ReactNode;
  /** What the value reads as (also its accessible name). Empty → "—". */
  text: string;
  /** Rich view of the value; defaults to `text`. */
  display?: ReactNode;
  /** The value the field starts from. */
  value: string;
  editing: boolean;
  onEditingChange: (on: boolean) => void;
  /** Resolves true when saved (the field closes); false keeps it open. */
  onSave: (value: string) => Promise<boolean>;
  /** An error message, or null when the value is fine. */
  validate?: (value: string) => string | null;
  /** Called on every keystroke, for live previews. */
  onDraft?: (value: string | null) => void;
  numeric?: boolean;
  dir?: 'ltr';
  suffix?: ReactNode;
  placeholder?: string;
  options?: InlineOption[];
  hint?: ReactNode;
  className?: string;
};

export function InlineField({
  id,
  label,
  caption,
  text,
  display,
  value,
  editing,
  onEditingChange,
  onSave,
  validate,
  onDraft,
  numeric,
  dir,
  suffix,
  placeholder,
  options,
  hint,
  className,
}: InlineFieldProps) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  /** Set once the field has closed, so a late blur (focus lost on unmount) does nothing. */
  const closed = useRef(!editing);
  const viewRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);

  useEffect(() => {
    closed.current = !editing;
    if (editing) {
      setDraft(value);
      setError(null);
    } else if (wasEditing.current) {
      onDraft?.(null);
      // Back on the value button, so the keyboard keeps its place.
      requestAnimationFrame(() => viewRef.current?.focus({ preventScroll: true }));
    }
    wasEditing.current = editing;
    // Deliberately keyed on `editing` alone: it must reset the draft only when editing starts, not
    // each time the parent re-renders with a new `value`/`onDraft` identity (that would clobber typing).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const cancel = () => {
    busy.current = false;
    closed.current = true;
    onEditingChange(false);
  };

  const commit = async (v: string) => {
    if (busy.current || closed.current) return;
    if (v === value) return cancel();
    const err = validate?.(v) ?? null;
    setError(err);
    if (err) return;
    busy.current = true;
    setSaving(true);
    const ok = await onSave(v).catch(() => false);
    setSaving(false);
    busy.current = false;
    if (ok) {
      closed.current = true;
      onEditingChange(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void commit(draft);
    }
  };

  return (
    <div
      className={cx('grid grid-cols-[minmax(96px,150px)_minmax(0,1fr)] items-start gap-x-4 border-b border-line py-1.5', className)}
      data-inline-field={id}
    >
      {editing ? (
        <>
          <label htmlFor={id} className="pt-2.5 text-[13.5px] text-ink-2">
            {caption ?? label}
          </label>
          <div className="min-w-0 py-0.5">
            {options ? (
              <Select
                id={id}
                autoFocus
                aria-label={caption ? label : undefined}
                value={draft}
                disabled={saving}
                onChange={(e) => {
                  setDraft(e.target.value);
                  void commit(e.target.value);
                }}
                onKeyDown={onKeyDown}
                onBlur={() => !busy.current && !closed.current && cancel()}
                className="max-w-[360px]"
              >
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id={id}
                autoFocus
                aria-label={caption ? label : undefined}
                numeric={numeric}
                {...(dir ? { dir } : {})}
                value={draft}
                placeholder={placeholder}
                suffix={suffix}
                invalid={!!error}
                aria-invalid={!!error || undefined}
                aria-describedby={error ? `${id}-err` : `${id}-keys`}
                aria-busy={saving || undefined}
                readOnly={saving}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setError(null);
                  onDraft?.(e.target.value);
                }}
                onKeyDown={onKeyDown}
                onBlur={() => void commit(draft)}
                className={cx('max-w-[360px]', dir === 'ltr' && !numeric && 'text-end')}
              />
            )}
            {error ? (
              <p id={`${id}-err`} role="alert" className="mt-1 text-[13px] text-danger">
                {error}
              </p>
            ) : (
              <p id={`${id}-keys`} className="mt-1 text-[12.5px] text-ink-3">
                {hint ? <>{hint} · </> : null}
                {saving ? 'שומר…' : options ? 'בחירה שומרת · Esc מבטל' : 'Enter שומר · Esc מבטל'}
              </p>
            )}
          </div>
        </>
      ) : (
        <>
          <span className="pt-2 text-[13.5px] text-ink-2">{caption ?? label}</span>
          <button
            ref={viewRef}
            type="button"
            aria-label={`${label}: ${text || 'ריק'}. ערוך`}
            title="לחץ לעריכה"
            onClick={() => onEditingChange(true)}
            className="group flex min-h-9 w-full min-w-0 items-center justify-between gap-3 rounded-s px-2 text-start text-[14.5px] text-ink transition-colors -ms-2 hover:bg-mist focus-visible:bg-mist"
          >
            <span className={cx('min-w-0 break-words', !text && 'text-ink-3')}>{text ? (display ?? text) : '—'}</span>
            <Pencil aria-hidden className="size-3.5 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          </button>
        </>
      )}
    </div>
  );
}

/** One field open at a time, opened from outside too (the side card's pencils). */
export function useInlineEditing(request?: { field: string; n: number } | null) {
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    if (request) setEditing(request.field);
  }, [request]);
  return {
    editing,
    props: (field: string) => ({
      editing: editing === field,
      onEditingChange: (on: boolean) => setEditing((cur) => (on ? field : cur === field ? null : cur)),
    }),
  };
}

export const numberError = (v: string, opts: { required?: boolean; integer?: boolean; positive?: boolean } = {}) => {
  const t = v.trim();
  if (!t) return opts.required ? 'הזן ערך' : null;
  if (!/^\d+(\.\d+)?$/.test(t)) return 'הזן מספר';
  if (opts.integer && !/^\d+$/.test(t)) return 'הזן מספר שלם';
  if (opts.positive && Number(t) <= 0) return 'הזן מספר גדול מ-0';
  return null;
};
