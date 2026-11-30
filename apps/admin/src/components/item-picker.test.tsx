import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '@/api/client';

const mocks = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@/api/hooks', () => ({ useAllItems: () => ({ data: mocks.items }) }));

import { ItemPicker } from './item-picker';

const item = (over: Record<string, unknown>) =>
  ({
    id: 'i',
    name_he: 'שקית',
    sku: 'BAG-1',
    barcode: null,
    is_active: true,
    display_uom_code: 'carton',
    stat: { available: '10', available_display: '10' },
    reorder_point: '5',
    ...over,
  }) as unknown as Item;

/** Options render the name through BidiText, so match on the row's full text, not one text node. */
const optionWith = (text: string) => screen.getByRole('option', { name: (name) => name.includes(text) });

beforeEach(() => {
  mocks.items = [
    item({ id: 'a', name_he: 'שקית אשפה 75×90', sku: 'BAG-75x90', barcode: '7290000011111' }),
    item({ id: 'b', name_he: 'כוס חד פעמי', sku: 'CUP-1', stat: { available: '0', available_display: '0' } }),
    item({ id: 'c', name_he: 'שקית ידיות 50×60', sku: 'BAG-50', stat: { available: '2', available_display: '2' } }),
    item({ id: 'd', name_he: 'ישן', sku: 'OLD-1', is_active: false }),
  ];
});

describe('ItemPicker', () => {
  it('shows a placeholder until an item is chosen', () => {
    render(<ItemPicker value={null} onChange={() => {}} />);
    const trigger = screen.getByRole('button', { name: 'בחר מוצר' });
    expect(trigger.querySelector('[data-placeholder]')).toHaveAttribute('data-placeholder', 'בחר מוצר או סרוק ברקוד');
  });

  it('names the chosen item in the trigger, with its dimensions in the LTR form', () => {
    render(<ItemPicker value="a" onChange={() => {}} label="פריט" id="pick" />);
    const trigger = screen.getByRole('button', { name: 'פריט: שקית אשפה 75×90' });
    expect(trigger).toHaveAttribute('id', 'pick');
    expect(trigger.querySelector('[dir="ltr"]')).toHaveTextContent('75×90');
  });

  it('an invalid picker gets the error border', () => {
    render(<ItemPicker value={null} onChange={() => {}} invalid />);
    expect(screen.getByRole('button')).toHaveClass('border-danger');
  });

  it('opens a list of active items only, each with its stock', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options.map((o) => o.textContent)).not.toContain(expect.stringContaining('ישן'));
    expect(optionWith('שקית אשפה 75×90')).toHaveTextContent('זמין 10');
    expect(optionWith('כוס חד פעמי')).toHaveTextContent('זמין 0');
    expect(screen.queryByText('ישן')).toBeNull();
  });

  it('filters by name, SKU and dimensions with any sign', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    const input = await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/);
    await user.type(input, '50X60');
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(optionWith('שקית ידיות 50×60')).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, 'CUP-1');
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    expect(optionWith('כוס חד פעמי')).toBeInTheDocument();
  });

  it('shows an empty-result message for no match', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט/), 'zzz-nope');
    expect(await screen.findByText(/אין מוצר כזה/)).toBeInTheDocument();
  });

  it('choosing an item reports it and closes the list', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ItemPicker value={null} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    await user.click(optionWith('כוס חד פעמי'));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('an item already on the document is marked, but not the current choice', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value="c" exclude={['a', 'c']} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'מוצר: שקית ידיות 50×60' }));
    await screen.findAllByRole('option');
    expect(optionWith('שקית אשפה 75×90')).toHaveTextContent('כבר במסמך');
    expect(optionWith('שקית ידיות 50×60')).not.toHaveTextContent('כבר במסמך');
  });

  it('a scanned barcode of eight to fourteen digits picks the exact item on Enter', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ItemPicker value={null} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    const input = await screen.findByPlaceholderText(/שם, מק״ט/);
    await user.type(input, '7290000011111{Enter}');
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('an unknown barcode does not pick anything on Enter', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ItemPicker value={null} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    const input = await screen.findByPlaceholderText(/שם, מק״ט/);
    await user.type(input, '1234567890123{Enter}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('colours the stock figure by level: out red, low amber, plenty neutral', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    await screen.findAllByRole('option');
    const figure = (text: string) => within(optionWith(text)).getByText(/^זמין/);
    expect(figure('כוס חד פעמי')).toHaveClass('text-danger');
    expect(figure('שקית ידיות 50×60')).toHaveClass('text-signal');
    expect(figure('שקית אשפה 75×90')).toHaveClass('text-ink-2');
  });

  it('the search box is marked so the page-wide scanner leaves it alone', async () => {
    const user = userEvent.setup();
    render(<ItemPicker value={null} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'בחר מוצר' }));
    expect(await screen.findByPlaceholderText(/שם, מק״ט/)).toHaveAttribute('data-scanner', 'own');
  });
});
