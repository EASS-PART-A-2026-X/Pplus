import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { ContactActions, ContactRow, copyText } from './contact';

const contact = (over: Record<string, unknown> = {}) =>
  ({ id: 'k1', name: 'דנה לוי', role: 'רכש', phone: '050-123-4567', email: 'dana@example.com', ...over }) as never;

beforeEach(() => {
  toast.success.mockClear();
  toast.error.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('copyText', () => {
  it('uses the Clipboard API and confirms', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyText('050', 'הטלפון');
    expect(writeText).toHaveBeenCalledWith('050');
    expect(toast.success).toHaveBeenCalledWith('הטלפון הועתק');
  });

  it('falls back to a hidden textarea and execCommand when the Clipboard API is blocked', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('no'))) } });
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    await copyText('dana@example.com', 'הדוא״ל');
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('הדוא״ל הועתק');
  });

  it('reports a failed fallback', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('no'))) } });
    document.execCommand = vi.fn(() => false) as unknown as typeof document.execCommand;
    await copyText('x', 'הטלפון');
    expect(toast.error).toHaveBeenCalledWith('ההעתקה נכשלה');
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('ContactRow', () => {
  it('shows name, role, a tel link with copy, a WhatsApp link and a mail link with copy', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<ul><ContactRow contact={contact()} /></ul>);
    const row = screen.getByTestId('contact-row');
    expect(within(row).getByText('דנה לוי')).toBeInTheDocument();
    expect(within(row).getByText('רכש')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: '050-123-4567' })).toHaveAttribute('href', 'tel:050-123-4567');
    expect(within(row).getByRole('link', { name: 'WhatsApp לדנה לוי' })).toHaveAttribute('href', 'https://wa.me/972501234567');
    expect(within(row).getByRole('link', { name: 'dana@example.com' })).toHaveAttribute('href', 'mailto:dana@example.com');
    await userEvent.click(within(row).getByRole('button', { name: 'העתק טלפון של דנה לוי' }));
    expect(writeText).toHaveBeenCalledWith('050-123-4567');
    await userEvent.click(within(row).getByRole('button', { name: 'העתק דוא״ל של דנה לוי' }));
    expect(writeText).toHaveBeenLastCalledWith('dana@example.com');
  });

  it('a landline has no WhatsApp link; a contact with no details shows only the name', () => {
    const { rerender } = render(<ul><ContactRow contact={contact({ phone: '03-1234567', email: null })} /></ul>);
    expect(screen.queryByRole('link', { name: /WhatsApp/ })).toBeNull();
    rerender(<ul><ContactRow contact={contact({ phone: null, email: null, role: null })} /></ul>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('דנה לוי')).toBeInTheDocument();
  });
});

describe('ContactActions', () => {
  it('offers call, WhatsApp and mail for a contact that has all of them', () => {
    render(<ContactActions contact={contact()} className="cls" />);
    const nav = screen.getByRole('navigation', { name: 'יצירת קשר עם דנה לוי' });
    expect(nav).toHaveClass('cls');
    expect(within(nav).getByRole('link', { name: /התקשר/ })).toHaveAttribute('href', 'tel:050-123-4567');
    const wa = within(nav).getByRole('link', { name: /WhatsApp/ });
    expect(wa).toHaveAttribute('target', '_blank');
    expect(within(nav).getByRole('link', { name: /שלח מייל/ })).toHaveAttribute('href', 'mailto:dana@example.com');
    expect(nav.style.gridTemplateColumns.startsWith('repeat(3,')).toBe(true);
  });

  it('shows only what the contact has, and nothing without any channel', () => {
    const { container, rerender } = render(<ContactActions contact={contact({ phone: null, email: 'a@b.co' })} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    rerender(<ContactActions contact={contact({ phone: null, email: null })} />);
    expect(container).toBeEmptyDOMElement();
  });
});
