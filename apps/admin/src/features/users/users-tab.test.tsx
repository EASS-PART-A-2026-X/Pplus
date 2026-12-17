import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { UsersTab } from './users-tab';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const copy = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/lib/clipboard', () => ({ copyText: copy }));

const users = [
  { id: 'u-me', email: 'admin@pplus.local', full_name: 'דנה מנהלת', role: 'admin', is_active: true, totp_enabled: false, created_at: '2026-12-01T08:00:00Z' },
  { id: 'u-2', email: 'yossi@pplus.local', full_name: 'יוסי מחסנאי', role: 'owner', is_active: true, totp_enabled: true, created_at: '2026-12-02T08:00:00Z' },
];
const auth = { user: { id: 'u-me', email: 'admin@pplus.local', totp_enabled: false }, csrf_token: 'c', mfa_required: false };

beforeEach(() => {
  copy.mockClear();
  setFixtures({ users, auth });
});

function mount() {
  const router = createMemoryRouter([{ path: '/', element: <UsersTab /> }], { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const calls = (method: string, path: string) => fake.calls.filter((c) => c.method === method && c.path === path);

describe('users table', () => {
  it('lists each user with role, active switch and two-step status', async () => {
    mount();
    const table = await screen.findByRole('table', { name: 'משתמשים' });
    const row = within(table).getByRole('row', { name: /יוסי מחסנאי/ });
    expect(within(row).getByText('yossi@pplus.local')).toBeInTheDocument();
    expect(within(row).getByRole('combobox', { name: 'תפקיד של יוסי מחסנאי' })).toHaveValue('owner');
    expect(within(row).getByRole('switch', { name: 'פעיל: יוסי מחסנאי' })).toBeChecked();
    expect(within(row).getByText('פעיל', { selector: 'span' })).toBeInTheDocument();
    expect(within(table).getByText('(אתם)')).toBeInTheDocument();
  });

  it('changing a role patches the user', async () => {
    const user = userEvent.setup();
    mount();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'תפקיד של יוסי מחסנאי' }), 'admin');
    await waitFor(() =>
      expect(fakeApiClient.PATCH).toHaveBeenCalledWith('/api/v1/users/{user_id}', expect.objectContaining({ params: { path: { user_id: 'u-2' } }, body: { role: 'admin' } })),
    );
  });

  it('the active switch deactivates a user', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('switch', { name: 'פעיל: יוסי מחסנאי' }));
    await waitFor(() => expect(calls('PATCH', '/api/v1/users/{user_id}')[0]?.body).toEqual({ is_active: false }));
  });

  it('a non-admin is told the list is for admins', async () => {
    setFixtures({ users, auth, usersForbidden: true });
    fake.failures.set('GET /api/v1/users', { status: 403, body: { code: 'auth.forbidden', message_he: 'אין לך הרשאה' } });
    mount();
    expect(await screen.findByText('רק מנהל מערכת יכול לראות ולנהל משתמשים.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'משתמשים' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'הזמן משתמש' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'אימות דו-שלבי (TOTP)' })).toBeInTheDocument();
  });
});

describe('invite', () => {
  it('creates an invitation and shows its copyable link once', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'הזמן משתמש' }));
    const dialog = await screen.findByRole('dialog', { name: 'הזמנת משתמש' });
    await user.type(within(dialog).getByLabelText(/אימייל/), 'dana@pplus.local');
    await user.selectOptions(within(dialog).getByLabelText('תפקיד'), 'admin');
    await user.click(within(dialog).getByRole('button', { name: 'צור הזמנה' }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/invitations', { body: { email: 'dana@pplus.local', role: 'admin' } }));
    const link = await within(dialog).findByLabelText('קישור הזמנה');
    expect(link).toHaveValue(`${window.location.origin}/invite/tenant-1.invite-secret`);
    await user.click(within(dialog).getByRole('button', { name: 'העתק קישור' }));
    expect(copy).toHaveBeenCalledWith(`${window.location.origin}/invite/tenant-1.invite-secret`, 'הקישור הועתק');
  });

  it('needs a plausible email before it can be sent', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'הזמן משתמש' }));
    const dialog = await screen.findByRole('dialog', { name: 'הזמנת משתמש' });
    expect(within(dialog).getByRole('button', { name: 'צור הזמנה' })).toBeDisabled();
  });
});

describe('reset link', () => {
  it('issues a link for the chosen user, optionally resetting two-step verification', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'קישור איפוס ליוסי מחסנאי' }));
    const dialog = await screen.findByRole('dialog', { name: /קישור איפוס סיסמה: יוסי מחסנאי/ });
    await user.click(within(dialog).getByRole('switch', { name: 'אפס גם את האימות הדו-שלבי' }));
    await user.click(within(dialog).getByRole('button', { name: 'צור קישור' }));
    await waitFor(() =>
      expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/users/{user_id}/reset-link', { params: { path: { user_id: 'u-2' } }, body: { reset_totp: true } }),
    );
    expect(await within(dialog).findByLabelText('קישור איפוס')).toHaveValue(`${window.location.origin}/reset/tenant-1.reset-secret`);
    await user.click(within(dialog).getByRole('button', { name: 'העתק קישור' }));
    expect(copy).toHaveBeenCalled();
  });
});

describe('two-step verification card', () => {
  it('enrols: shows the secret, confirms a code and shows the recovery codes once', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'הפעל אימות דו-שלבי' }));
    expect(await screen.findByTestId('totp-secret')).toHaveTextContent('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
    expect(screen.getByText(/otpauth:\/\/totp\//)).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'אשר והפעל' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/קוד בן 6 ספרות/), '123456');
    await user.click(confirm);
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/auth/totp/confirm', { body: { code: '123456' } }));
    const list = await screen.findByRole('list', { name: 'קודי שחזור' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    await user.click(screen.getByRole('button', { name: 'העתק את הקודים' }));
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('ABCDE-FGH20\nABCDE-FGH21'), 'הקודים הועתקו');
    await user.click(screen.getByRole('button', { name: 'שמרתי את הקודים' }));
    expect(screen.queryByRole('list', { name: 'קודי שחזור' })).toBeNull();
  });

  it('a wrong code keeps the enrolment open', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'הפעל אימות דו-שלבי' }));
    fake.failures.set('POST /api/v1/auth/totp/confirm', { status: 422, body: { code: 'auth.mfa_invalid', message_he: 'קוד האימות שגוי' } });
    await user.type(await screen.findByLabelText(/קוד בן 6 ספרות/), '000000');
    await user.click(screen.getByRole('button', { name: 'אשר והפעל' }));
    await waitFor(() => expect(calls('POST', '/api/v1/auth/totp/confirm')).toHaveLength(1));
    expect(screen.queryByRole('list', { name: 'קודי שחזור' })).toBeNull();
    expect(screen.getByTestId('totp-secret')).toBeInTheDocument();
  });

  it('shows it is on, with no enrol button, when the user already has it', async () => {
    setFixtures({ users, auth: { ...auth, user: { ...auth.user, totp_enabled: true } } });
    mount();
    const card = (await screen.findByRole('heading', { name: 'אימות דו-שלבי (TOTP)' })).closest('section')!;
    await waitFor(() => expect(within(card).getByText('פעיל')).toBeInTheDocument());
    expect(within(card).queryByRole('button', { name: 'הפעל אימות דו-שלבי' })).toBeNull();
  });
});
