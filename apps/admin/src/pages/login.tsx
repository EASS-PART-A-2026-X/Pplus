import { KeyRound, LogIn, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { ApiError } from '@/api/client';
import { Logo } from '@/components/logo';
import { Button, Field, Input, useFieldId } from '@/components/ui';
import { isSignedOut, useAuth, useLogin, useSecondFactor } from '@/lib/auth';

/** Where to go after signing in: the page the person was sent away from, else home. Same-origin paths only. */
function destination(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && from !== '/login' ? from : '/';
}

/** `/login` (AUTH_MODE=session). With AUTH_MODE=dev `/auth/me` already succeeds, so this just forwards home. */
export function LoginPage() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const auth = useAuth();
  const login = useLogin();
  const emailId = useFieldId('login-email');
  const passwordId = useFieldId('login-password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  if (auth.data?.mfa_required) return <SecondFactorForm to={destination(state)} />;
  if (auth.data) return <Navigate to={destination(state)} replace />;
  if (auth.isPending) return null;
  // Anything but "not signed in" (the server is down, say) still lets the person try the form.
  const unexpected = auth.isError && !isSignedOut(auth.error);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (login.isPending) return;
    // A user with two-step verification stays here: the answer says `mfa_required` and the code step shows.
    login.mutate(
      { email: email.trim(), password },
      { onSuccess: (session) => !session.mfa_required && navigate(destination(state), { replace: true }) },
    );
  };
  const problem = login.error instanceof ApiError ? login.error.userMessage : login.error ? 'לא הצלחנו להתחבר לשרת. בדקו את החיבור ונסו שוב.' : null;

  return (
    <main dir="rtl" className="grid min-h-dvh place-items-center bg-mist px-4 py-10">
      <form
        onSubmit={submit}
        aria-labelledby="login-title"
        className="flex w-full max-w-[400px] flex-col gap-5 rounded-m border border-line bg-paper p-6 shadow-float sm:p-8"
      >
        <div className="flex items-center gap-3">
          <Logo />
          <div className="leading-tight">
            <h1 id="login-title" className="text-title-m font-semibold text-ink">
              כניסה ל-Pplus
            </h1>
            <p className="text-[13px] text-ink-2">נהלו את המחסן, המלאי והמסמכים</p>
          </div>
        </div>
        {unexpected && (
          <p role="status" className="text-[13px] text-ink-2">
            לא הצלחנו לבדוק אם אתם מחוברים. אפשר לנסות להתחבר.
          </p>
        )}
        <Field label="אימייל" htmlFor={emailId} required>
          <Input
            id={emailId}
            type="email"
            name="email"
            autoComplete="username"
            dir="ltr"
            className="text-start"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            invalid={!!problem}
          />
        </Field>
        <Field label="סיסמה" htmlFor={passwordId} required>
          <Input
            id={passwordId}
            type="password"
            name="password"
            autoComplete="current-password"
            dir="ltr"
            className="text-start"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={!!problem}
          />
        </Field>
        {problem && (
          <p role="alert" className="rounded-s bg-danger-tint px-3 py-2 text-[13.5px] text-danger">
            {problem}
          </p>
        )}
        <Button type="submit" variant="primary" size="l" icon={<LogIn aria-hidden className="size-4" />} loading={login.isPending}>
          כניסה
        </Button>
      </form>
    </main>
  );
}

/**
 * The second step for a user with two-step verification: the 6-digit code of their authenticator app,
 * or (toggle) one of the recovery codes they saved when they turned it on.
 */
function SecondFactorForm({ to }: { to: string }) {
  const navigate = useNavigate();
  const second = useSecondFactor();
  const codeId = useFieldId('mfa-code');
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (second.isPending) return;
    second.mutate(
      { kind: recovery ? 'recovery' : 'totp', code: code.trim() },
      { onSuccess: () => navigate(to, { replace: true }) },
    );
  };
  const switchKind = () => {
    setRecovery((r) => !r);
    setCode('');
    second.reset();
  };
  const problem = second.error instanceof ApiError ? second.error.userMessage : second.error ? 'לא הצלחנו להתחבר לשרת. בדקו את החיבור ונסו שוב.' : null;
  const ready = recovery ? code.trim().length >= 6 : /^\d{6}$/.test(code.trim());

  return (
    <main dir="rtl" className="grid min-h-dvh place-items-center bg-mist px-4 py-10">
      <form
        onSubmit={submit}
        aria-labelledby="mfa-title"
        className="flex w-full max-w-[400px] flex-col gap-5 rounded-m border border-line bg-paper p-6 shadow-float sm:p-8"
      >
        <div className="flex items-center gap-3">
          <Logo />
          <div className="leading-tight">
            <h1 id="mfa-title" className="text-title-m font-semibold text-ink">
              אימות דו-שלבי
            </h1>
            <p className="text-[13px] text-ink-2">
              {recovery ? 'הזינו אחד מקודי השחזור ששמרתם' : 'הזינו את הקוד בן 6 הספרות מאפליקציית האימות'}
            </p>
          </div>
        </div>
        <Field label={recovery ? 'קוד שחזור' : 'קוד אימות'} htmlFor={codeId} required>
          <Input
            id={codeId}
            name="code"
            dir="ltr"
            className="text-start tracking-widest"
            autoComplete="one-time-code"
            inputMode={recovery ? 'text' : 'numeric'}
            maxLength={recovery ? 20 : 6}
            placeholder={recovery ? 'XXXXX-XXXXX' : '123456'}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            invalid={!!problem}
          />
        </Field>
        {problem && (
          <p role="alert" className="rounded-s bg-danger-tint px-3 py-2 text-[13.5px] text-danger">
            {problem}
          </p>
        )}
        <Button type="submit" variant="primary" size="l" icon={<ShieldCheck aria-hidden className="size-4" />} loading={second.isPending} disabled={!ready}>
          אימות
        </Button>
        <Button type="button" variant="quiet" icon={<KeyRound aria-hidden className="size-4" />} onClick={switchKind}>
          {recovery ? 'חזרה לקוד מהאפליקציה' : 'אין לי גישה לאפליקציה, יש לי קוד שחזור'}
        </Button>
      </form>
    </main>
  );
}
