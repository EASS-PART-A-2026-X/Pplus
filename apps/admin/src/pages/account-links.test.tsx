import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { InvitePage, ResetPage } from './account-links';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const PASSWORD = 'a long enough password';

beforeEach(() => {
  setFixtures({});
  fakeApiClient.POST.mockClear();
});

function mount(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/invite/:token', element: <InvitePage /> },
      { path: '/reset/:token', element: <ResetPage /> },
      { path: '/login', element: <p>כניסה</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('/invite/:token', () => {
  it('is a Hebrew right-to-left form that needs name and a matching 12+ character password', async () => {
    const user = userEvent.setup();
    mount('/invite/tenant-1.secret');
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'rtl');
    const submit = screen.getByRole('button', { name: 'יצירת החשבון' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText(/שם מלא/), 'דנה לוי');
    await user.type(screen.getByLabelText(/סיסמה חדשה/), 'short');
    await user.type(screen.getByLabelText(/הסיסמה שוב/), 'short');
    expect(submit).toBeDisabled();
  });

  it('accepts the invitation with the token from the address and then points to sign-in', async () => {
    const user = userEvent.setup();
    fake.fixtures.users = [];
    mount('/invite/tenant-1.secret');
    await user.type(screen.getByLabelText(/שם מלא/), 'דנה לוי');
    await user.type(screen.getByLabelText(/סיסמה חדשה/), PASSWORD);
    await user.type(screen.getByLabelText(/הסיסמה שוב/), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'יצירת החשבון' }));
    await waitFor(() =>
      expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/invitations/{token}/accept', {
        params: { path: { token: 'tenant-1.secret' } },
        body: { full_name: 'דנה לוי', password: PASSWORD },
      }),
    );
  });

  it('shows the server problem for a dead invitation', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/invitations/{token}/accept', { status: 404, body: { code: 'invitation.invalid', message_he: 'ההזמנה אינה תקפה, נוצלה או שפג תוקפה' } });
    mount('/invite/tenant-1.dead');
    await user.type(screen.getByLabelText(/שם מלא/), 'דנה');
    await user.type(screen.getByLabelText(/סיסמה חדשה/), PASSWORD);
    await user.type(screen.getByLabelText(/הסיסמה שוב/), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'יצירת החשבון' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ההזמנה אינה תקפה');
  });
});

describe('/reset/:token', () => {
  it('flags passwords that differ', async () => {
    const user = userEvent.setup();
    mount('/reset/tenant-1.secret');
    await user.type(screen.getByLabelText(/סיסמה חדשה/), PASSWORD);
    await user.type(screen.getByLabelText(/הסיסמה שוב/), PASSWORD + 'x');
    expect(screen.getByRole('alert')).toHaveTextContent('הסיסמאות אינן זהות');
    expect(screen.getByRole('button', { name: 'עדכון הסיסמה' })).toBeDisabled();
  });

  it('sets the new password and offers the way to sign in', async () => {
    const user = userEvent.setup();
    fake.fixtures.users = [];
    mount('/reset/tenant-1.secret');
    await user.type(screen.getByLabelText(/סיסמה חדשה/), PASSWORD);
    await user.type(screen.getByLabelText(/הסיסמה שוב/), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'עדכון הסיסמה' }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/auth/reset-password', { body: { token: 'tenant-1.secret', password: PASSWORD } }));
  });
});
