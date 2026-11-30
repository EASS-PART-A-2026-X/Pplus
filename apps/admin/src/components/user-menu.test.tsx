import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const mocks = vi.hoisted(() => ({ shape: { data: undefined as unknown } }));
// Who is signed in comes from GET /me since phase B1.
const me = { display_name: 'Admin', role: 'admin', tenant: { name_he: 'העסק' } };
vi.mock('@/api/hooks', () => ({ useShape: () => mocks.shape, useMe: () => ({ data: me }) }));

import { DevStrip, DEV_MODE, UserMenu } from './user-menu';

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function renderMenu(onShortcuts = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/start']}>
      <Routes>
        <Route path="*" element={<UserMenu onShortcuts={onShortcuts} />} />
        <Route path="/settings" element={<Where />} />
        <Route path="/settings/guide" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return { onShortcuts };
}

beforeEach(() => {
  mocks.shape.data = undefined;
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('DevStrip', () => {
  it('shows a development marker in dev builds', () => {
    // Vitest runs with import.meta.env.DEV set, the same as the Vite dev server.
    expect(DEV_MODE).toBe(true);
    render(<DevStrip />);
    expect(screen.getByRole('note')).toBeInTheDocument();
    expect(screen.getByText('מצב פיתוח')).toBeInTheDocument();
  });
});

describe('UserMenu', () => {
  it('the trigger shows the user initial and an accessible menu name', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: /תפריט משתמש/ });
    expect(trigger).toHaveTextContent('A');
  });

  it('the menu names the business by its profile once the shape loads', async () => {
    mocks.shape.data = { profile: 'basic', terminology: {} };
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    expect(await screen.findByText(/חבילה/)).toBeInTheDocument();
  });

  it('the menu hides the business line while the shape is loading', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    expect(await screen.findByText('מנהל מערכת')).toBeInTheDocument();
    expect(screen.queryByText(/חבילה/)).toBeNull();
  });

  it('navigates to settings and to the guide', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'הגדרות' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/settings'));
  });

  it('the keyboard shortcuts entry opens the shortcut sheet', async () => {
    const { onShortcuts } = renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /קיצורי מקלדת/ }));
    expect(onShortcuts).toHaveBeenCalledTimes(1);
  });

  it('the guide entry goes to the user guide', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'מדריך למשתמש' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/settings/guide'));
  });

  it('switches the colour theme from the menu and remembers the choice', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'כהה' }));
    expect(localStorage.getItem('pplus.theme.v1')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('the system theme choice clears the stored preference', async () => {
    localStorage.setItem('pplus.theme.v1', 'dark');
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'לפי המערכת' }));
    expect(localStorage.getItem('pplus.theme.v1')).toBeNull();
  });

  it('sign-out is shown but disabled until password sign-in exists', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    const item = await screen.findByRole('menuitem', { name: /התנתקות/ });
    expect(item).toHaveAttribute('data-disabled');
    expect(item).toHaveTextContent('זמין עם כניסה בסיסמה');
  });

  it('shows the development note in the menu', async () => {
    renderMenu();
    await userEvent.click(screen.getByRole('button', { name: /תפריט משתמש/ }));
    expect(await screen.findByText(/כל הבקשות בשם משתמש ה-seed/)).toBeInTheDocument();
  });
});
