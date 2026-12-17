import * as DM from '@radix-ui/react-dropdown-menu';
import { Check, CircleHelp, Keyboard, LogOut, Monitor, Moon, Settings, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useMe, useShape } from '@/api/hooks';
import { useAuth, useLogout } from '@/lib/auth';
import { PROFILE } from '@/lib/labels';
import { useTheme, type ThemePref } from '@/lib/theme';
import { Kbd } from './ui';

/** True in the Vite dev server (and the E2E suite): the backend runs with AUTH_MODE=dev there. */
export const DEV_MODE = import.meta.env.DEV;

const ROLE: Record<'owner' | 'admin', string> = { owner: 'בעלים', admin: 'מנהל מערכת' };

const DEV_TITLE = 'AUTH_MODE=dev: כל הבקשות פועלות בשם משתמש ה-seed. במצב session יש כניסה עם סיסמה.';

/** A thin coloured strip across the top of the window, only in development (G-5). */
export function DevStrip() {
  if (!DEV_MODE) return null;
  return (
    <div
      role="note"
      title={DEV_TITLE}
      className="no-print pointer-events-none fixed inset-x-0 top-0 z-[60] h-[3px] bg-signal"
    >
      <span className="sr-only">מצב פיתוח</span>
    </div>
  );
}

const item =
  'flex min-h-10 cursor-pointer items-center gap-3 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist data-[disabled]:cursor-not-allowed data-[disabled]:text-ink-2 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-ink-2';

const THEMES: [ThemePref, string, ReactNode][] = [
  ['light', 'בהיר', <Sun key="l" />],
  ['dark', 'כהה', <Moon key="d" />],
  ['system', 'לפי המערכת', <Monitor key="s" />],
];

/** The avatar menu (G-5): who is working, in which business, and the per-person settings. */
export function UserMenu({ onShortcuts }: { onShortcuts: () => void }) {
  const navigate = useNavigate();
  const shape = useShape().data;
  const { pref, setPref } = useTheme();
  const me = useMe().data;
  // Only a session has something to end: with AUTH_MODE=dev (csrf_token null) there is no sign-out.
  const hasSession = !!useAuth().data?.csrf_token;
  const logout = useLogout();
  const user = { name: me?.display_name ?? '…', role: me ? ROLE[me.role] : '' };
  const business = [me?.tenant.name_he, shape ? `חבילה ${PROFILE[shape.profile].name}` : ''].filter(Boolean).join(' · ');

  return (
    <DM.Root>
      <DM.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-10 items-center gap-2 rounded-s px-1 text-[13px] text-ink-2 transition-colors hover:bg-mist data-[state=open]:bg-mist lg:px-2"
        >
          <span aria-hidden className="flex size-8 items-center justify-center rounded-full bg-mist text-[13px] font-semibold text-ink ring-1 ring-line">
            {user.name[0]}
          </span>
          <span className="hidden text-start leading-tight lg:block">
            <span className="block text-ink">{user.name}</span>{' '}
            <span className="block text-[11.5px] text-ink-2">{DEV_MODE ? 'מצב פיתוח' : user.role}</span>
          </span>
          {/* The name is the visible text plus what the button opens (WCAG 2.5.3); below lg only the latter. */}
          <span className="sr-only"> תפריט משתמש</span>
        </button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="anim-pop z-50 w-64 rounded-m border border-line bg-paper p-1 shadow-float"
        >
          <div className="flex items-center gap-3 px-3 pt-2 pb-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-bag-tint text-[15px] font-semibold text-bag">
              {user.name[0]}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[14px] font-semibold text-ink">{user.name}</span>
              <span className="block truncate text-[12.5px] text-ink-2">{user.role}</span>
              {business && <span className="block truncate text-[12.5px] text-ink-2">{business}</span>}
            </span>
          </div>
          {DEV_MODE && (
            <div className="mx-1 mb-1 rounded-s bg-signal-tint px-3 py-2 text-[12.5px] leading-snug text-ink" title={DEV_TITLE}>
              <span className="font-semibold text-signal">מצב פיתוח</span> · כל הבקשות בשם משתמש ה-seed
            </div>
          )}
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Item className={item} onSelect={() => navigate('/settings')}>
            <Settings />
            <span className="flex-1">הגדרות</span>
          </DM.Item>
          <DM.Item className={item} onSelect={onShortcuts}>
            <Keyboard />
            <span className="flex-1">קיצורי מקלדת</span>
            <Kbd>?</Kbd>
          </DM.Item>
          <DM.Item className={item} onSelect={() => navigate('/settings/guide')}>
            <CircleHelp />
            <span className="flex-1">מדריך למשתמש</span>
          </DM.Item>
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Label className="px-3 pt-1.5 pb-1 text-[12.5px] font-medium text-ink-2">ערכת צבעים</DM.Label>
          <DM.RadioGroup value={pref} onValueChange={(v) => setPref(v as ThemePref)} aria-label="ערכת צבעים">
            {THEMES.map(([v, label, icon]) => (
              <DM.RadioItem key={v} value={v} className={item} onSelect={(e) => e.preventDefault()}>
                {icon}
                <span className="flex-1">{label}</span>
                <DM.ItemIndicator>
                  <Check className="size-4 text-bag" />
                </DM.ItemIndicator>
              </DM.RadioItem>
            ))}
          </DM.RadioGroup>
          {hasSession && (
            <>
              <DM.Separator className="my-1 h-px bg-line" />
              <DM.Item className={item} disabled={logout.isPending} onSelect={() => logout.mutate()}>
                <LogOut />
                <span className="flex-1">התנתקות</span>
              </DM.Item>
            </>
          )}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
