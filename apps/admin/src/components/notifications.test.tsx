import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { BalanceCheck, DocSummary, Item } from '@/api/client';

const mocks = vi.hoisted(() => ({
  items: { data: undefined as { items: unknown[] } | undefined },
  docs: { data: undefined as { pages: { items: unknown[] }[] } | undefined },
  checks: { data: undefined as unknown[] | undefined },
  partner: new Map<string, string>(),
}));

vi.mock('@/api/hooks', () => ({
  useItems: () => mocks.items,
  useDocuments: () => mocks.docs,
  useBalanceChecks: () => mocks.checks,
  useLookups: () => ({ partner: mocks.partner }),
}));

import { deriveNotices, lowItemIds, NotificationsBell, useNotices, type Notice } from './notifications';

const NOW = Date.parse('2026-11-10T12:00:00Z');
const DAY = 86_400_000;

const item = (over: Record<string, unknown>) =>
  ({
    id: 'i1',
    name_he: 'שקית 75×90',
    display_uom_code: 'carton',
    stat: { available: '0', available_display: '0' },
    ...over,
  }) as unknown as Item;

const doc = (over: Record<string, unknown>) =>
  ({
    id: 'd1',
    kind: 'receipt',
    status: 'draft',
    occurred_at: new Date(NOW - 3 * DAY).toISOString(),
    partner_id: 'p1',
    ...over,
  }) as unknown as DocSummary;

const check = (over: Record<string, unknown>) =>
  ({ id: 'c1', run_at: '2026-11-09T10:00:00Z', drift_count: 0, ...over }) as unknown as BalanceCheck;

beforeEach(() => {
  mocks.items.data = undefined;
  mocks.docs.data = undefined;
  mocks.checks.data = undefined;
  mocks.partner = new Map([['p1', 'ספק אלפא']]);
  localStorage.clear();
});

describe('deriveNotices', () => {
  it('returns nothing when everything is in order', () => {
    expect(deriveNotices({ low: [], drafts: [], checks: [], partner: new Map(), now: NOW })).toEqual([]);
  });

  it('flags the latest balance check when it found drift, singular and plural', () => {
    const one = deriveNotices({ low: [], drafts: [], checks: [check({ drift_count: 1 })], partner: new Map(), now: NOW });
    expect(one[0]).toMatchObject({ tone: 'danger', icon: 'drift', to: '/settings/ledger', detail: 'יתרה אחת לא תואמת את התנועות' });
    const many = deriveNotices({ low: [], drafts: [], checks: [check({ drift_count: 3 })], partner: new Map(), now: NOW });
    expect(many[0]!.detail).toBe('3 יתרות לא תואמות את התנועות');
  });

  it('uses only the most recent check', () => {
    const out = deriveNotices({
      low: [],
      drafts: [],
      checks: [check({ id: 'old', run_at: '2026-11-01T00:00:00Z', drift_count: 5 }), check({ id: 'new', run_at: '2026-11-09T00:00:00Z', drift_count: 0 })],
      partner: new Map(),
      now: NOW,
    });
    expect(out).toEqual([]);
  });

  it('out-of-stock items are danger, low ones signal, sorted by how little is left', () => {
    const out = deriveNotices({
      low: [
        item({ id: 'low', name_he: 'נמוך', stat: { available: '4', available_display: '4' } }),
        item({ id: 'zero', name_he: 'אזל', stat: { available: '0', available_display: '0' } }),
      ],
      drafts: [],
      checks: [],
      partner: new Map(),
      now: NOW,
    });
    expect(out.map((n) => n.key)).toEqual(['low:zero', 'low:low']);
    expect(out[0]).toMatchObject({ tone: 'danger', icon: 'out', detail: 'אזל מהמלאי' });
    expect(out[1]).toMatchObject({ tone: 'signal', icon: 'low', to: '/items/low' });
    expect(out[1]!.detail).toContain('מתחת לנקודת הזמנה');
    expect(out[1]!.action).toEqual({ label: 'צור קבלה', to: '/receipts/new?items=low' });
  });

  it('a draft older than a day is listed with its partner; newer ones are not', () => {
    const out = deriveNotices({
      low: [],
      drafts: [
        doc({ id: 'old', occurred_at: new Date(NOW - 3 * DAY).toISOString() }),
        doc({ id: 'fresh', occurred_at: new Date(NOW - 3600_000).toISOString() }),
        doc({ id: 'posted', status: 'posted', occurred_at: new Date(NOW - 9 * DAY).toISOString() }),
      ],
      partner: new Map([['p1', 'ספק אלפא']]),
      checks: [],
      now: NOW,
    });
    expect(out.map((n) => n.key)).toEqual(['draft:old']);
    expect(out[0]).toMatchObject({ tone: 'neutral', icon: 'draft', to: '/documents/old' });
    expect(out[0]!.title).toBe('טיוטת קבלה · ספק אלפא');
    expect(out[0]!.detail).toBe('פתוחה 3 ימים');
  });

  it('a one-day-old draft says "more than a day", and a draft with no partner has no name', () => {
    const out = deriveNotices({
      low: [],
      drafts: [doc({ id: 'x', kind: 'shipment', partner_id: null, occurred_at: new Date(NOW - DAY - 1000).toISOString() })],
      partner: new Map(),
      checks: [],
      now: NOW,
    });
    expect(out[0]!.detail).toBe('פתוחה יותר מיום');
    expect(out[0]!.title).toBe('טיוטת משלוח');
  });

  it('ranks drift first, then stock, then drafts', () => {
    const out = deriveNotices({
      low: [item({ id: 'z' })],
      drafts: [doc({ id: 'd' })],
      checks: [check({ drift_count: 1 })],
      partner: mocks.partner,
      now: NOW,
    });
    expect(out.map((n) => n.icon)).toEqual(['drift', 'out', 'draft']);
  });
});

describe('useNotices', () => {
  it('derives the notices from the loaded data', () => {
    mocks.items.data = { items: [item({ id: 'q' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    const { result } = renderHook(() => useNotices());
    expect(result.current.map((n: Notice) => n.key)).toEqual(['low:q']);
  });

  it('is empty while loading', () => {
    const { result } = renderHook(() => useNotices());
    expect(result.current).toEqual([]);
  });
});

describe('NotificationsBell', () => {
  function renderBell() {
    return render(
      <MemoryRouter>
        <NotificationsBell />
      </MemoryRouter>,
    );
  }

  it('says nothing is new when there are no notices', () => {
    renderBell();
    expect(screen.getByRole('button', { name: 'התראות' })).toBeInTheDocument();
  });

  it('counts unseen notices on the bell and lists them when opened', async () => {
    mocks.items.data = { items: [item({ id: 'a' }), item({ id: 'b', name_he: 'שני', stat: { available: '2', available_display: '2' } })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    const bell = screen.getByRole('button', { name: /התראות · 2 פריטים דורשים תשומת לב/ });
    expect(bell).toHaveTextContent('2');
    await userEvent.click(bell);
    const panel = await screen.findByRole('dialog', { name: 'התראות' });
    expect(panel).toHaveTextContent('2 התראות');
    expect(screen.getByRole('list', { name: 'רשימת התראות' })).toBeInTheDocument();
    // Opening marks them seen, so the bell resets at once.
    await waitFor(() => expect(screen.getByRole('button', { name: 'התראות' })).toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem('pplus.notifications.seen.v1')!)).toEqual(['out:a'.replace('out:', 'low:'), 'low:b']);
  });

  it('a single notice reads in the singular and an empty list says all is handled', async () => {
    mocks.items.data = { items: [item({ id: 'only' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ }));
    expect(await screen.findByText('התראה אחת')).toBeInTheDocument();
  });

  it('shows the all-clear message when there is nothing to show', async () => {
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: 'התראות' }));
    expect(await screen.findByText(/הכול מטופל/)).toBeInTheDocument();
  });

  it('a notice already seen is no longer counted', () => {
    mocks.items.data = { items: [item({ id: 'seen' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    localStorage.setItem('pplus.notifications.seen.v1', JSON.stringify(['low:seen']));
    renderBell();
    expect(screen.getByRole('button', { name: 'התראות' })).toBeInTheDocument();
  });

  it('a stored seen list that is malformed is treated as empty', () => {
    mocks.items.data = { items: [item({ id: 'm' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    localStorage.setItem('pplus.notifications.seen.v1', '{broken');
    renderBell();
    expect(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ })).toBeInTheDocument();
  });

  it('caps the bell badge at 99+', () => {
    mocks.items.data = { items: Array.from({ length: 120 }, (_, i) => item({ id: `n${i}` })) };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    expect(screen.getByRole('button', { name: /120 פריטים דורשים תשומת לב/ })).toHaveTextContent('99+');
  });

  it('tells apart a notice that is new while the panel is open', async () => {
    mocks.items.data = { items: [item({ id: 'nw' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ }));
    const panel = await screen.findByRole('dialog', { name: 'התראות' });
    expect(panel.querySelector('[aria-label="חדש"]')).not.toBeNull();
  });

  it('a notice with an action shows it as a link', async () => {
    mocks.items.data = { items: [item({ id: 'act' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ }));
    const link = await screen.findByRole('link', { name: 'צור קבלה' });
    expect(link).toHaveAttribute('href', '/receipts/new?items=act');
  });

  it('offers one receipt for every low item once two or more are low', async () => {
    mocks.items.data = { items: [item({ id: 'a' }), item({ id: 'b', stat: { available: '2', available_display: '2' } })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ }));
    const link = await screen.findByRole('link', { name: 'צור קבלה אחת ל־2 המוצרים החסרים' });
    expect(link).toHaveAttribute('href', '/receipts/new?items=a,b');
  });

  it('a single low item has no bulk receipt button', async () => {
    mocks.items.data = { items: [item({ id: 'one' })] };
    mocks.docs.data = { pages: [{ items: [] }] };
    mocks.checks.data = [];
    renderBell();
    await userEvent.click(screen.getByRole('button', { name: /פריטים דורשים תשומת לב/ }));
    await screen.findByRole('link', { name: 'צור קבלה' });
    expect(screen.queryByRole('link', { name: /צור קבלה אחת/ })).toBeNull();
  });
});

describe('lowItemIds', () => {
  it('takes the low and out-of-stock notices only, in order', () => {
    const n = (key: string): Notice => ({ key, tone: 'signal', icon: 'low', title: '', detail: '', to: '' });
    expect(lowItemIds([n('drift:1'), n('low:a'), n('draft:d'), n('low:b')])).toEqual(['a', 'b']);
  });
});
