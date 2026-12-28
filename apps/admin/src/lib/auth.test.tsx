import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { makeClient } from '@/test/render';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  setCsrf: vi.fn(),
  handler: { current: null as null | (() => void) },
}));

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { GET: mocks.get, POST: mocks.post },
  setCsrfToken: mocks.setCsrf,
  setUnauthorizedHandler: (fn: null | (() => void)) => {
    mocks.handler.current = fn;
  },
}));

import { ApiError } from '@/api/client';
import { LoginPage } from '@/pages/login';
import { AuthGate, useLogout } from './auth';

const session = {
  user: { id: 'u1', email: 'admin@pplus.local', display_name: 'Admin', role: 'owner', tenant: { id: 't1', slug: 'pplus', name_he: 'העסק' }, totp_enabled: false },
  csrf_token: 'csrf-1',
  mfa_required: false,
};
const pendingSession = { ...session, mfa_required: true, user: { ...session.user, totp_enabled: true } };
const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) });
const fail = (status: number, body: object) => ({ data: undefined, error: body, response: new Response(null, { status }) });
const signedOut = () => fail(401, { code: 'auth.unauthenticated', message_he: 'יש להתחבר כדי להמשיך' });

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}

function mount(path = '/') {
  const client = makeClient();
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      {
        element: (
          <AuthGate>
            <Where />
            <SignOut />
          </AuthGate>
        ),
        children: [{ path: '*', element: null }],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, client };
}

function SignOut() {
  const logout = useLogout();
  return (
    <button type="button" onClick={() => logout.mutate()}>
      צא
    </button>
  );
}

beforeEach(() => {
  mocks.post.mockReset();
  mocks.handler.current = null;
});

describe('AuthGate', () => {
  it('lets a signed-in user (or AUTH_MODE=dev) straight through and records the CSRF token', async () => {
    mocks.get.mockResolvedValue(ok(session));
    mount('/items');
    expect(await screen.findByTestId('where')).toHaveTextContent('/items');
    expect(mocks.setCsrf).toHaveBeenCalledWith('csrf-1');
  });

  it('with AUTH_MODE=dev (no csrf token) it still lets everything through', async () => {
    mocks.get.mockResolvedValue(ok({ ...session, csrf_token: null }));
    mount('/today');
    expect(await screen.findByTestId('where')).toHaveTextContent('/today');
    expect(mocks.setCsrf).toHaveBeenCalledWith(null);
  });

  it('sends a signed-out visitor to /login', async () => {
    mocks.get.mockResolvedValue(signedOut());
    const { router } = mount('/items?q=1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByRole('button', { name: 'כניסה' })).toBeInTheDocument();
  });

  it('a 401 from any later call redirects to /login', async () => {
    mocks.get.mockResolvedValueOnce(ok(session));
    const { router } = mount('/items');
    await screen.findByTestId('where');
    expect(mocks.handler.current).toBeTypeOf('function');
    mocks.get.mockResolvedValue(signedOut());
    mocks.handler.current?.();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});

describe('LoginPage', () => {
  async function openLogin() {
    mocks.get.mockResolvedValue(signedOut());
    const view = mount('/items?q=1');
    await screen.findByRole('button', { name: 'כניסה' });
    return view;
  }

  it('is a Hebrew right-to-left form', async () => {
    await openLogin();
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'rtl');
    expect(screen.getByLabelText(/אימייל/)).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText(/סיסמה/)).toHaveAttribute('type', 'password');
  });

  it('signs in, stores the CSRF token and returns to where the person was going', async () => {
    const { router } = await openLogin();
    mocks.post.mockResolvedValue(ok(session));
    await userEvent.type(screen.getByLabelText(/אימייל/), 'admin@pplus.local');
    await userEvent.type(screen.getByLabelText(/סיסמה/), 'secret pass');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/items'));
    expect(router.state.location.search).toBe('?q=1');
    expect(mocks.post).toHaveBeenCalledWith('/api/v1/auth/login', { body: { email: 'admin@pplus.local', password: 'secret pass' } });
    expect(mocks.setCsrf).toHaveBeenCalledWith('csrf-1');
  });

  it('shows the server problem inline and stays on the form', async () => {
    const { router } = await openLogin();
    mocks.post.mockResolvedValue(fail(401, { code: 'auth.invalid_credentials', message_he: 'האימייל או הסיסמה שגויים', title: 'x' }));
    await userEvent.type(screen.getByLabelText(/אימייל/), 'admin@pplus.local');
    await userEvent.type(screen.getByLabelText(/סיסמה/), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('האימייל או הסיסמה שגויים');
    expect(router.state.location.pathname).toBe('/login');
  });

  it('says so when the server cannot be reached', async () => {
    await openLogin();
    mocks.post.mockRejectedValue(new TypeError('Failed to fetch'));
    await userEvent.type(screen.getByLabelText(/אימייל/), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/סיסמה/), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('לא הצלחנו להתחבר לשרת');
  });

  it('forwards an already signed-in visitor (AUTH_MODE=dev) away from /login', async () => {
    mocks.get.mockResolvedValue(ok({ ...session, csrf_token: null }));
    const { router } = mount('/login');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('ignores an off-site "from"', async () => {
    mocks.get.mockResolvedValue(signedOut());
    const client = makeClient();
    const router = createMemoryRouter([{ path: '/login', element: <LoginPage /> }, { path: '*', element: <Where /> }], {
      initialEntries: [{ pathname: '/login', state: { from: '//evil.example' } }],
    });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    mocks.post.mockResolvedValue(ok(session));
    await userEvent.type(await screen.findByLabelText(/אימייל/), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/סיסמה/), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('two-step sign-in', () => {
  async function loginToCodeStep() {
    mocks.get.mockResolvedValue(signedOut());
    const view = mount('/items?q=1');
    await screen.findByRole('button', { name: 'כניסה' });
    mocks.post.mockResolvedValueOnce(ok(pendingSession));
    await userEvent.type(screen.getByLabelText(/אימייל/), 'admin@pplus.local');
    await userEvent.type(screen.getByLabelText(/סיסמה/), 'secret pass');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await screen.findByRole('heading', { name: 'אימות דו-שלבי' });
    return view;
  }

  it('asks for the 6-digit code after the password, and stays on /login', async () => {
    const { router } = await loginToCodeStep();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByLabelText(/קוד אימות/)).toHaveAttribute('autocomplete', 'one-time-code');
    expect(screen.getByRole('button', { name: 'אימות' })).toBeDisabled();
  });

  it('a correct code completes the sign-in and returns to where the person was going', async () => {
    const { router } = await loginToCodeStep();
    mocks.post.mockResolvedValueOnce(ok(session));
    await userEvent.type(screen.getByLabelText(/קוד אימות/), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'אימות' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/items'));
    expect(mocks.post).toHaveBeenLastCalledWith('/api/v1/auth/totp', { body: { code: '123456' } });
    expect(mocks.setCsrf).toHaveBeenLastCalledWith('csrf-1');
  });

  it('a wrong code is shown inline and nothing moves', async () => {
    const { router } = await loginToCodeStep();
    mocks.post.mockResolvedValueOnce(fail(422, { code: 'auth.mfa_invalid', message_he: 'קוד האימות שגוי', title: 'x' }));
    await userEvent.type(screen.getByLabelText(/קוד אימות/), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'אימות' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('קוד האימות שגוי');
    expect(router.state.location.pathname).toBe('/login');
  });

  it('a recovery code can be used instead', async () => {
    const { router } = await loginToCodeStep();
    await userEvent.click(screen.getByRole('button', { name: /יש לי קוד שחזור/ }));
    mocks.post.mockResolvedValueOnce(ok(session));
    await userEvent.type(screen.getByLabelText(/קוד שחזור/), 'ABCDE-FGH23');
    await userEvent.click(screen.getByRole('button', { name: 'אימות' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/items'));
    expect(mocks.post).toHaveBeenLastCalledWith('/api/v1/auth/recovery', { body: { code: 'ABCDE-FGH23' } });
  });

  it('can switch back from the recovery code to the app code', async () => {
    await loginToCodeStep();
    await userEvent.click(screen.getByRole('button', { name: /יש לי קוד שחזור/ }));
    await userEvent.click(screen.getByRole('button', { name: 'חזרה לקוד מהאפליקציה' }));
    expect(screen.getByLabelText(/קוד אימות/)).toBeInTheDocument();
  });

  it('a reload mid-way (the session is pending) lands on the code step, not in the app', async () => {
    mocks.get.mockResolvedValue(ok(pendingSession));
    const { router } = mount('/items');
    await screen.findByRole('heading', { name: 'אימות דו-שלבי' });
    expect(router.state.location.pathname).toBe('/login');
  });
});

describe('logout', () => {
  it('posts to /auth/logout, forgets the token and goes to /login', async () => {
    mocks.get.mockResolvedValue(ok(session));
    mocks.post.mockResolvedValue({ data: undefined, error: undefined, response: new Response(null, { status: 204 }) });
    const { router } = mount('/items');
    const signOut = await screen.findByRole('button', { name: 'צא' });
    mocks.get.mockResolvedValue(signedOut()); // the server no longer knows the session
    await userEvent.click(signOut);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(mocks.post).toHaveBeenCalledWith('/api/v1/auth/logout');
    expect(mocks.setCsrf).toHaveBeenLastCalledWith(null);
  });

  it('still leaves when the server refuses (the session is gone anyway)', async () => {
    mocks.get.mockResolvedValue(ok(session));
    mocks.post.mockResolvedValue(fail(401, { code: 'auth.unauthenticated' }));
    const { router } = mount('/items');
    const signOut = await screen.findByRole('button', { name: 'צא' });
    mocks.get.mockResolvedValue(signedOut());
    await userEvent.click(signOut);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});

describe('ApiError on login', () => {
  it('is what unwrap throws for a 401', () => {
    expect(new ApiError(401, { code: 'auth.invalid_credentials' }).status).toBe(401);
  });
});
