import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Link2, ShieldCheck, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type UserRole, type UserRow } from '@/api/client';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Chip, ErrorState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { AUTH_QUERY_KEY, useAuth } from '@/lib/auth';
import { copyText } from '@/lib/clipboard';
import { fmtDateTime } from '@/lib/format';

const USERS_KEY = ['users'] as const;
const ROLE_LABEL: Record<UserRole, string> = { owner: 'בעלים', admin: 'מנהל מערכת' };
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.userMessage : fallback);

/** The address a person opens to use a token: invitations and reset links are screens of this app. */
export const linkFor = (kind: 'invite' | 'reset', token: string) => `${window.location.origin}/${kind}/${token}`;

/** Users and permissions (B4) and the caller's own two-step verification (B3). */
export function UsersTab() {
  const users = useQuery({
    queryKey: USERS_KEY,
    queryFn: () => unwrap(api.GET('/api/v1/users')),
    retry: false,
  });
  const forbidden = users.error instanceof ApiError && users.error.code === 'auth.forbidden';
  return (
    <div id="users" className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-[60ch]">
          <h2 className="text-[18px] leading-snug font-semibold">משתמשים והרשאות</h2>
          <p className="mt-1 text-[13.5px] text-pretty text-ink-2">
            בעלים עובדים עם המחסן, המלאי והמסמכים. מנהלי מערכת מנהלים גם יכולות, כללים, פרטי עסק ומשתמשים.
          </p>
        </div>
        {users.data && <InviteButton />}
      </header>
      {users.isPending && <Skeleton className="h-40 w-full" />}
      {forbidden && (
        <p role="status" className="rounded-m border border-line p-4 text-[13.5px] text-ink-2">
          רק מנהל מערכת יכול לראות ולנהל משתמשים.
        </p>
      )}
      {users.isError && !forbidden && <ErrorState error={users.error} onRetry={() => users.refetch()} />}
      {users.data && <UsersTable rows={users.data} />}
      <TotpCard />
    </div>
  );
}

/* ── The table ─────────────────────────────────────────────────────── */

function UsersTable({ rows }: { rows: UserRow[] }) {
  const qc = useQueryClient();
  const me = useAuth().data?.user.id;
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { role?: UserRole; is_active?: boolean } }) =>
      unwrap(api.PATCH('/api/v1/users/{user_id}', { params: { path: { user_id: id } }, body })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: USERS_KEY });
      toast.success('המשתמש עודכן');
    },
    onError: (e) => toast.error(errText(e, 'העדכון נכשל.')),
  });
  return (
    <>
      <div className="overflow-x-auto rounded-m border border-line">
        <table aria-label="משתמשים" className="w-full min-w-[640px] text-start text-[14px]">
          <thead className="bg-mist text-[12.5px] text-ink-2">
            <tr>
              <th scope="col" className="px-3 py-2 text-start font-medium">שם</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">אימייל</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">תפקיד</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">פעיל</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">אימות דו-שלבי</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">נוצר</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                <span className="sr-only">פעולות</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((u) => (
              <tr key={u.id}>
                <th scope="row" className="px-3 py-2 text-start font-medium">
                  {u.full_name}
                  {u.id === me && <span className="ms-2 text-[12px] font-normal text-ink-3">(אתם)</span>}
                </th>
                <td className="px-3 py-2" dir="ltr">
                  <span className="block text-start">{u.email}</span>
                </td>
                <td className="px-3 py-2">
                  <Select
                    aria-label={`תפקיד של ${u.full_name}`}
                    className="w-36"
                    value={u.role}
                    disabled={patch.isPending}
                    onChange={(e) => patch.mutate({ id: u.id, body: { role: e.target.value as UserRole } })}
                  >
                    <option value="owner">{ROLE_LABEL.owner}</option>
                    <option value="admin">{ROLE_LABEL.admin}</option>
                  </Select>
                </td>
                <td className="px-3 py-2">
                  <Switch
                    label={`פעיל: ${u.full_name}`}
                    checked={u.is_active}
                    disabled={patch.isPending}
                    onCheckedChange={(on) => patch.mutate({ id: u.id, body: { is_active: on } })}
                  />
                </td>
                <td className="px-3 py-2">
                  <Chip tone={u.totp_enabled ? 'posted' : 'neutral'}>{u.totp_enabled ? 'פעיל' : 'כבוי'}</Chip>
                </td>
                <td className="px-3 py-2 text-[13px] text-ink-2">{fmtDateTime(u.created_at)}</td>
                <td className="px-3 py-2">
                  <Button size="s" variant="quiet" icon={<Link2 className="size-4" aria-hidden />} onClick={() => setResetFor(u)} aria-label={`קישור איפוס ל${u.full_name}`}>
                    קישור איפוס
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ResetLinkDialog user={resetFor} onClose={() => setResetFor(null)} />
    </>
  );
}

/* ── A one-time link the admin copies and sends ────────────────────── */

function CopyableLink({ label, url }: { label: string; url: string }) {
  return (
    <div className="space-y-2">
      <label htmlFor="shared-link" className="text-[13px] font-medium text-ink-2">
        {label}
      </label>
      <div className="flex gap-2">
        <Input id="shared-link" readOnly dir="ltr" className="text-start" value={url} onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" icon={<Copy className="size-4" aria-hidden />} onClick={() => void copyText(url, 'הקישור הועתק')}>
          העתק קישור
        </Button>
      </div>
      <p className="text-[13px] text-ink-3">הקישור מוצג פעם אחת, תקף 24 שעות ופועל פעם אחת בלבד.</p>
    </div>
  );
}

function ResetLinkDialog({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [resetTotp, setResetTotp] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const issue = useMutation({
    mutationFn: () =>
      unwrap(api.POST('/api/v1/users/{user_id}/reset-link', { params: { path: { user_id: user!.id } }, body: { reset_totp: resetTotp } })),
    onSuccess: (r) => {
      setUrl(linkFor('reset', r.reset_token));
      qc.invalidateQueries({ queryKey: USERS_KEY });
    },
    onError: (e) => toast.error(errText(e, 'יצירת הקישור נכשלה.')),
  });
  const close = () => {
    setUrl(null);
    setResetTotp(false);
    issue.reset();
    onClose();
  };
  return (
    <Modal open={user !== null} onOpenChange={(o) => !o && close()} title={user ? `קישור איפוס סיסמה: ${user.full_name}` : ''} width={520}>
      {url ? (
        <div className="space-y-4">
          <CopyableLink label="קישור איפוס" url={url} />
          <div className="flex justify-start pt-2">
            <Button variant="primary" onClick={close}>
              סיום
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            issue.mutate();
          }}
        >
          <p className="text-[13.5px] text-ink-2">יצירת הקישור מנתקת את המשתמש מכל המכשירים. הוא יבחר סיסמה חדשה דרך הקישור.</p>
          <label className="flex items-center gap-3 text-[14px]">
            <Switch label="אפס גם את האימות הדו-שלבי" checked={resetTotp} onCheckedChange={setResetTotp} />
            אפס גם את האימות הדו-שלבי
          </label>
          <div className="flex flex-row-reverse justify-start gap-2 pt-2">
            <Button type="submit" variant="primary" loading={issue.isPending}>
              צור קישור
            </Button>
            <ModalClose asChild>
              <Button type="button" variant="quiet">
                ביטול
              </Button>
            </ModalClose>
          </div>
        </form>
      )}
    </Modal>
  );
}

/* ── Invite ────────────────────────────────────────────────────────── */

function InviteButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" icon={<UserPlus className="size-4" aria-hidden />} onClick={() => setOpen(true)}>
        הזמן משתמש
      </Button>
      <InviteDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('owner');
  const [url, setUrl] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/invitations', { body: { email: email.trim(), role } })),
    onSuccess: (r) => setUrl(linkFor('invite', r.invite_token)),
    onError: (e) => toast.error(errText(e, 'ההזמנה נכשלה.')),
  });
  const close = () => {
    setEmail('');
    setRole('owner');
    setUrl(null);
    invite.reset();
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    invite.mutate();
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} title="הזמנת משתמש" width={520}>
      {url ? (
        <div className="space-y-4">
          <CopyableLink label="קישור הזמנה" url={url} />
          <div className="flex justify-start pt-2">
            <Button variant="primary" onClick={close}>
              סיום
            </Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Field label="אימייל" htmlFor="invite-email" required>
            <Input id="invite-email" type="email" dir="ltr" className="text-start" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="תפקיד" htmlFor="invite-role">
            <Select id="invite-role" className="w-48" value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
              <option value="owner">{ROLE_LABEL.owner}</option>
              <option value="admin">{ROLE_LABEL.admin}</option>
            </Select>
          </Field>
          <div className="flex flex-row-reverse justify-start gap-2 pt-2">
            <Button type="submit" variant="primary" disabled={!/^[^@\s]+@[^@\s]+$/.test(email.trim())} loading={invite.isPending}>
              צור הזמנה
            </Button>
            <ModalClose asChild>
              <Button type="button" variant="quiet">
                ביטול
              </Button>
            </ModalClose>
          </div>
        </form>
      )}
    </Modal>
  );
}

/* ── My two-step verification (TOTP) ───────────────────────────────── */

function TotpCard() {
  const qc = useQueryClient();
  const auth = useAuth();
  const enabled = auth.data?.user.totp_enabled ?? false;
  const [pending, setPending] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const enroll = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/totp/enroll')),
    onSuccess: (r) => setPending(r),
    onError: (e) => toast.error(errText(e, 'ההרשמה נכשלה.')),
  });
  const confirm = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/totp/confirm', { body: { code: code.trim() } })),
    onSuccess: (r) => {
      setRecoveryCodes(r.recovery_codes);
      setPending(null);
      setCode('');
      qc.invalidateQueries({ queryKey: AUTH_QUERY_KEY });
      qc.invalidateQueries({ queryKey: USERS_KEY });
    },
    onError: (e) => toast.error(errText(e, 'האימות נכשל.')),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate();
  };
  return (
    <section aria-labelledby="totp-h" className="rounded-m border border-line p-5">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldCheck className="size-5 text-ink-2" aria-hidden />
        <h3 id="totp-h" className="text-title-s font-semibold">
          אימות דו-שלבי (TOTP)
        </h3>
        <Chip tone={enabled ? 'posted' : 'neutral'}>{enabled ? 'פעיל' : 'כבוי'}</Chip>
      </div>
      <p className="mt-2 max-w-[60ch] text-[13.5px] text-ink-2">
        בכניסה תתבקשו גם להזין קוד בן 6 ספרות מאפליקציית אימות בטלפון. כך סיסמה שדלפה לבדה כבר לא מספיקה.
      </p>

      {recoveryCodes && (
        <div className="mt-4 space-y-3 rounded-s border border-line bg-mist p-4">
          <p className="text-[13.5px] font-medium">האימות הדו-שלבי פעיל. שמרו את קודי השחזור במקום בטוח: כל קוד עובד פעם אחת, והם לא יוצגו שוב.</p>
          <ul dir="ltr" aria-label="קודי שחזור" className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-[14px]">
            {recoveryCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="s" icon={<Copy className="size-4" aria-hidden />} onClick={() => void copyText(recoveryCodes.join('\n'), 'הקודים הועתקו')}>
              העתק את הקודים
            </Button>
            <Button size="s" variant="quiet" onClick={() => setRecoveryCodes(null)}>
              שמרתי את הקודים
            </Button>
          </div>
        </div>
      )}

      {!enabled && !pending && (
        <div className="mt-4">
          <Button variant="primary" icon={<KeyRound className="size-4" aria-hidden />} loading={enroll.isPending} onClick={() => enroll.mutate()}>
            הפעל אימות דו-שלבי
          </Button>
        </div>
      )}

      {pending && (
        <form className="mt-4 space-y-4" onSubmit={submit}>
          <p className="text-[13.5px] text-ink-2">
            הוסיפו חשבון באפליקציית האימות (Google Authenticator, Authy או דומה): סרקו את הקישור או הזינו את המפתח ידנית, והקלידו את הקוד שמופיע.
          </p>
          <div className="space-y-1">
            <div className="text-[13px] font-medium text-ink-2">מפתח סודי</div>
            <div className="flex gap-2">
              <code dir="ltr" className="rounded-s bg-mist px-3 py-2 font-mono text-[14px] tracking-wider select-all" data-testid="totp-secret">
                {pending.secret}
              </code>
              <Button type="button" size="s" icon={<Copy className="size-4" aria-hidden />} onClick={() => void copyText(pending.secret, 'המפתח הועתק')}>
                העתק מפתח
              </Button>
            </div>
            <a href={pending.otpauth_uri} dir="ltr" className="block text-[12.5px] break-all text-ink-3 underline">
              {pending.otpauth_uri}
            </a>
          </div>
          <Field label="קוד בן 6 ספרות" htmlFor="totp-code" required>
            <Input
              id="totp-code"
              dir="ltr"
              className="w-40 text-start tracking-widest"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={code.length !== 6} loading={confirm.isPending}>
              אשר והפעל
            </Button>
            <Button type="button" variant="quiet" onClick={() => setPending(null)}>
              ביטול
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
