import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { api, ApiError, setCsrfToken, setUnauthorizedHandler, unwrap, type AuthSession } from '@/api/client';

const AUTH_KEY = ['auth'] as const;

/**
 * Who is signed in and the session's CSRF token: the one bootstrap call (`GET /auth/me`). With
 * AUTH_MODE=dev it succeeds at once as the seed user (csrf_token null), so nothing changes there.
 */
export function useAuth() {
  return useQuery({
    queryKey: AUTH_KEY,
    queryFn: async (): Promise<AuthSession> => {
      const session = await unwrap(api.GET('/api/v1/auth/me'));
      setCsrfToken(session.csrf_token ?? null);
      return session;
    },
    staleTime: Infinity,
    retry: false,
  });
}

/** True when the failure is "not signed in" (a dev backend never answers it). */
export const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string }) => unwrap(api.POST('/api/v1/auth/login', { body })),
    onSuccess: (session) => {
      setCsrfToken(session.csrf_token ?? null);
      // Nothing cached belongs to this person yet: start clean, then seed the bootstrap answer.
      qc.clear();
      qc.setQueryData(AUTH_KEY, session);
    },
  });
}

/**
 * The second step of a sign-in: a 6-digit app code (`/auth/totp`) or a recovery code (`/auth/recovery`).
 * The pending session becomes a full one, so the answer replaces the bootstrap data.
 */
export function useSecondFactor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, code }: { kind: 'totp' | 'recovery'; code: string }) =>
      unwrap(api.POST(kind === 'totp' ? '/api/v1/auth/totp' : '/api/v1/auth/recovery', { body: { code } })),
    onSuccess: (session) => {
      setCsrfToken(session.csrf_token ?? null);
      qc.clear();
      qc.setQueryData(AUTH_KEY, session);
    },
  });
}

export const AUTH_QUERY_KEY = AUTH_KEY;

export function useLogout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/auth/logout')),
    // Whatever the server says, this browser is done with the session.
    onSettled: () => {
      setCsrfToken(null);
      qc.clear();
      navigate('/login', { replace: true });
    },
  });
}

/**
 * Wraps the signed-in app: waits for `/auth/me`, sends a signed-out visitor to /login (remembering
 * where they were going), and turns any later 401 into the same redirect.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const location = useLocation();
  const auth = useAuth();
  useEffect(() => {
    // A 401 from any call re-asks /auth/me, which answers 401 too and lands on the redirect below.
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      void qc.invalidateQueries({ queryKey: AUTH_KEY });
    });
    return () => setUnauthorizedHandler(null);
  }, [qc]);
  if (auth.isError && isSignedOut(auth.error)) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  // A session that still owes its second factor can call nothing else: finish the sign-in first.
  if (auth.data?.mfa_required) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  if (auth.isPending) return <div role="status" aria-label="טוען" className="min-h-dvh" />;
  return <>{children}</>;
}
