import { type ReactNode } from 'react';
import { ApiError } from '@/api/client';
import { Switch } from '@/components/ui';

export const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.userMessage : fallback);

export function Toggle({ checked, onChange, disabled, locked, label, id }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; locked?: boolean; label: string; id?: string }) {
  return <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} locked={locked} label={label} />;
}

/** Every tab opens the same way: what this section is, in one sentence, and its main action. */
export function TabHeader({ title, text, aside, id }: { title: ReactNode; text?: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 max-w-[60ch]">
        <h2 id={id} className="text-[18px] leading-snug font-semibold">
          {title}
        </h2>
        {text && <p className="mt-1 text-[13.5px] text-pretty text-ink-2">{text}</p>}
      </div>
      {aside}
    </header>
  );
}
