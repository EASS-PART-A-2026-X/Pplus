import { useMutation } from '@tanstack/react-query';
import { Check, KeyRound, UserCheck } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, unwrap } from '@/api/client';
import { Logo } from '@/components/logo';
import { Button, Field, Input, useFieldId } from '@/components/ui';

const MIN_PASSWORD = 12;

/** The page frame of the one-time link screens (outside the shell, like /login). */
function LinkCard({ title, lead, onSubmit, children }: { title: string; lead: string; onSubmit: (e: FormEvent) => void; children: ReactNode }) {
  return (
    <main dir="rtl" className="grid min-h-dvh place-items-center bg-mist px-4 py-10">
      <form
        onSubmit={onSubmit}
        aria-labelledby="link-title"
        className="flex w-full max-w-[400px] flex-col gap-5 rounded-m border border-line bg-paper p-6 shadow-float sm:p-8"
      >
        <div className="flex items-center gap-3">
          <Logo />
          <div className="leading-tight">
            <h1 id="link-title" className="text-title-m font-semibold text-ink">
              {title}
            </h1>
            <p className="text-[13px] text-ink-2">{lead}</p>
          </div>
        </div>
        {children}
      </form>
    </main>
  );
}

function PasswordFields({ password, setPassword, again, setAgain, invalid }: { password: string; setPassword: (v: string) => void; again: string; setAgain: (v: string) => void; invalid: boolean }) {
  const passId = useFieldId('link-password');
  const againId = useFieldId('link-password-again');
  const mismatch = again !== '' && again !== password;
  return (
    <>
      <Field label="סיסמה חדשה" htmlFor={passId} required hint={`לפחות ${MIN_PASSWORD} תווים`}>
        <Input id={passId} type="password" autoComplete="new-password" dir="ltr" className="text-start" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} invalid={invalid} />
      </Field>
      <Field label="הסיסמה שוב" htmlFor={againId} required error={mismatch ? 'הסיסמאות אינן זהות' : null}>
        <Input id={againId} type="password" autoComplete="new-password" dir="ltr" className="text-start" required value={again} onChange={(e) => setAgain(e.target.value)} invalid={mismatch} />
      </Field>
    </>
  );
}

const problemOf = (e: unknown) => (e instanceof ApiError ? e.userMessage : e ? 'לא הצלחנו להתחבר לשרת. בדקו את החיבור ונסו שוב.' : null);

function Done({ text }: { text: string }) {
  return (
    <>
      <p role="status" className="flex items-center gap-2 rounded-s bg-mist px-3 py-3 text-[14px] text-ink">
        <Check aria-hidden className="size-4 shrink-0 text-bag" />
        {text}
      </p>
      <Link to="/login" className="inline-flex h-12 items-center justify-center rounded-s bg-bag px-5 text-[15px] font-medium text-paper hover:bg-bag-hover">
        מעבר לכניסה
      </Link>
    </>
  );
}

/** `/invite/:token`: the invited person picks a name and a password. */
export function InvitePage() {
  const { token = '' } = useParams();
  const nameId = useFieldId('invite-name');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const accept = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/invitations/{token}/accept', { params: { path: { token } }, body: { full_name: fullName.trim(), password } })),
  });
  const ready = fullName.trim() !== '' && password.length >= MIN_PASSWORD && password === again;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !accept.isPending) accept.mutate();
  };
  const problem = problemOf(accept.error);
  return (
    <LinkCard title="הצטרפות ל-Pplus" lead="קבעו שם וסיסמה כדי להצטרף" onSubmit={submit}>
      {accept.isSuccess ? (
        <Done text="החשבון נוצר. אפשר להיכנס." />
      ) : (
        <>
          <Field label="שם מלא" htmlFor={nameId} required>
            <Input id={nameId} autoComplete="name" required autoFocus value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          <PasswordFields password={password} setPassword={setPassword} again={again} setAgain={setAgain} invalid={!!problem} />
          {problem && (
            <p role="alert" className="rounded-s bg-danger-tint px-3 py-2 text-[13.5px] text-danger">
              {problem}
            </p>
          )}
          <Button type="submit" variant="primary" size="l" icon={<UserCheck aria-hidden className="size-4" />} loading={accept.isPending} disabled={!ready}>
            יצירת החשבון
          </Button>
        </>
      )}
    </LinkCard>
  );
}

/** `/reset/:token`: a new password through the one-time link an admin sent. */
export function ResetPage() {
  const { token = '' } = useParams();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const reset = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/reset-password', { body: { token, password } })),
  });
  const ready = password.length >= MIN_PASSWORD && password === again;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !reset.isPending) reset.mutate();
  };
  const problem = problemOf(reset.error);
  return (
    <LinkCard title="איפוס סיסמה" lead="בחרו סיסמה חדשה לחשבון" onSubmit={submit}>
      {reset.isSuccess ? (
        <Done text="הסיסמה עודכנה. אפשר להיכנס עם הסיסמה החדשה." />
      ) : (
        <>
          <PasswordFields password={password} setPassword={setPassword} again={again} setAgain={setAgain} invalid={!!problem} />
          {problem && (
            <p role="alert" className="rounded-s bg-danger-tint px-3 py-2 text-[13.5px] text-danger">
              {problem}
            </p>
          )}
          <Button type="submit" variant="primary" size="l" icon={<KeyRound aria-hidden className="size-4" />} loading={reset.isPending} disabled={!ready}>
            עדכון הסיסמה
          </Button>
        </>
      )}
    </LinkCard>
  );
}
