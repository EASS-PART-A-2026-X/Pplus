import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { Button, IconButton } from './ui';

/**
 * Drawer anchored to inset-inline-end — the left edge in RTL — so it never covers the
 * navigation sidebar on inline-start (00 §7). Full width bottom sheet below 640 px.
 */
export function Drawer({
  open,
  onOpenChange,
  title,
  subtitle,
  children,
  footer,
  width = 480,
  onOpenAutoFocus,
  onEscapeKeyDown,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** Where focus goes on open (default: the first focusable element, the close button). */
  onOpenAutoFocus?: (e: Event) => void;
  /** Lets an open popup inside the drawer take Escape first (`e.preventDefault()` keeps the drawer open). */
  onEscapeKeyDown?: (e: KeyboardEvent) => void;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="anim-fade fixed inset-0 z-40 bg-ink/20" />
        <D.Content
          onOpenAutoFocus={onOpenAutoFocus}
          onEscapeKeyDown={onEscapeKeyDown}
          style={{ ['--w' as string]: `${width}px` }}
          className={cx(
            'anim-drawer fixed z-50 flex flex-col bg-paper shadow-float outline-none',
            'inset-x-0 bottom-0 max-h-[92dvh] rounded-t-l',
            'sm:inset-y-0 sm:end-0 sm:start-auto sm:max-h-none sm:w-[var(--w)] sm:max-w-[100vw] sm:rounded-none',
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 pt-5 pb-4">
            <div className="min-w-0">
              <D.Title className="text-title-m font-semibold text-ink">{title}</D.Title>
              {subtitle ? (
                <D.Description asChild>
                  <div className="mt-1 text-[14px] text-ink-2">{subtitle}</div>
                </D.Description>
              ) : (
                <D.Description className="sr-only">{typeof title === 'string' ? title : ''}</D.Description>
              )}
            </div>
            <D.Close asChild>
              <IconButton label="סגור" className="-me-2 -mt-1">
                <X className="size-5" />
              </IconButton>
            </D.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex items-center gap-2 border-t border-line bg-paper px-6 py-3">{footer}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/**
 * Confirm dialog: the body states the consequence, the button names the action (00 §7).
 * Enter confirms only when the confirm button is focused (02 §12) — it is not auto-focused.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirm,
  onConfirm,
  loading,
  tone = 'primary',
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  body: ReactNode;
  confirm: string;
  onConfirm: () => void;
  loading?: boolean;
  tone?: 'primary' | 'danger';
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={title} width={480}>
      <div className="text-[15px] leading-relaxed text-ink-2">{body}</div>
      <div className="mt-6 flex flex-row-reverse flex-wrap justify-start gap-2">
        <Button variant={tone} onClick={onConfirm} loading={loading}>
          {confirm}
        </Button>
        <D.Close asChild>
          <Button variant="quiet">ביטול</Button>
        </D.Close>
      </div>
    </Modal>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  width = 560,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  width?: number;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="anim-fade fixed inset-0 z-40 bg-ink/25" />
        <D.Content
          onOpenAutoFocus={(e) => {
            // Focus the first field, never the confirm button. With no field (a confirm dialog),
            // focus the dialog itself so Enter does nothing until a button is chosen (02 §12).
            e.preventDefault();
            const content = e.currentTarget as HTMLElement;
            (content.querySelector<HTMLElement>('input,select,textarea') ?? content).focus();
          }}
          style={{ maxWidth: `min(${width}px, calc(100vw - 32px))` }}
          className="anim-pop fixed top-[12vh] left-1/2 z-50 max-h-[80vh] w-full -translate-x-1/2 overflow-y-auto rounded-m bg-paper p-6 shadow-float outline-none"
        >
          <D.Title className="mb-3 text-title-m font-semibold">{title}</D.Title>
          <D.Description className="sr-only">{typeof title === 'string' ? title : ''}</D.Description>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

export const ModalClose = D.Close;
