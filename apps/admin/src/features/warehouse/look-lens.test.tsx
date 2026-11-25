import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LensMenu } from './lens-menu';
import { LookEditor } from './look-editor';
import { PALETTE } from './looks';
import type { Item } from './model';

const item = (over: Partial<Item> = {}): Item => ({ id: 'i1', sku: 'S', name: 'שקית', unit: 'carton', onHand: 10, low: false, pack: 'carton', ...over });

describe('LookEditor', () => {
  it('the colour swatches are a radio group; choosing one reports its colour', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<LookEditor item={item()} look={undefined} onChange={onChange} />);
    const group = screen.getByRole('radiogroup', { name: /צבע/ });
    expect(within(group).getAllByRole('radio')).toHaveLength(PALETTE.length);
    await user.click(within(group).getByRole('radio', { name: PALETTE[2]!.name }));
    expect(onChange).toHaveBeenCalledWith({ color: PALETTE[2]!.hex });
  });

  it('the checked colour is marked; a custom colour is shown on the picker', () => {
    render(<LookEditor item={item()} look={{ color: PALETTE[0]!.hex }} onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: PALETTE[0]!.name })).toHaveAttribute('aria-checked', 'true');
  });

  it('a colour outside the palette is shown as custom', () => {
    render(<LookEditor item={item()} look={{ color: '#123456' }} onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: PALETTE[0]!.name })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText('צבע אחר')).toHaveValue('#123456');
  });

  it('picking any colour with the custom picker reports its hex', () => {
    const onChange = vi.fn();
    render(<LookEditor item={item()} look={undefined} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('צבע אחר'), { target: { value: '#ABCDEF' } });
    expect(onChange).toHaveBeenCalledWith({ color: '#abcdef' });
  });

  it('the packaging choices report the change; the note says the default comes from the unit', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<LookEditor item={item()} look={undefined} onChange={onChange} />);
    expect(screen.getByText(/נקבע לפי יחידת המוצר/)).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /^שקים/ }));
    expect(onChange).toHaveBeenCalledWith({ pack: 'bag' });
    await user.click(screen.getByRole('radio', { name: /ניילון עטוף/ }));
    expect(onChange).toHaveBeenLastCalledWith({ pack: 'wrapped' });
  });

  it('a chosen packaging hides the default note, and "default" resets the whole look', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<LookEditor item={item({ pack: 'bag' })} look={{ pack: 'bag' }} onChange={onChange} />);
    expect(screen.queryByText(/נקבע לפי יחידת המוצר/)).toBeNull();
    expect(screen.getByRole('radio', { name: /^שקים/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: 'ברירת מחדל' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('the default button is off when nothing is customised', () => {
    render(<LookEditor item={item()} look={undefined} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'ברירת מחדל' })).toBeDisabled();
  });

  it('arrow keys move the choice inside a radio group, and Home and End jump to the ends', () => {
    const onChange = vi.fn();
    render(<LookEditor item={item()} look={undefined} onChange={onChange} />);
    const packs = screen.getAllByRole('radio').filter((r) => /קרטונים|שקים|ניילון/.test(r.textContent ?? ''));
    packs[0]!.focus();
    fireEvent.keyDown(packs[0]!, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith({ pack: 'bag' });
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith({ pack: 'wrapped' });
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith({ pack: 'carton' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith({ pack: 'wrapped' });
    fireEvent.keyDown(document.activeElement!, { key: 'x' });
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('keys in a group with no focused button are ignored', () => {
    const onChange = vi.fn();
    render(<LookEditor item={item()} look={undefined} onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('radiogroup', { name: /מה יש על המשטח/ }), { key: 'ArrowDown' });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('LensMenu', () => {
  const options = [
    { id: 'stock' as const, label: 'מלאי', key: 'S' },
    { id: 'zone' as const, label: 'אזור' },
  ];

  it('shows the current lens on the trigger and offers the rest when opened', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<LensMenu label="צביעה" value="stock" options={options} onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: 'צביעה: מלאי' });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitemradio', { name: /אזור/ }));
    expect(onChange).toHaveBeenCalledWith('zone');
  });

  it('a value that is not an option falls back to the first option', () => {
    render(<LensMenu label="צביעה" value={'gone' as never} options={options} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'צביעה: מלאי' })).toBeInTheDocument();
  });

  it('options with a shortcut show it', async () => {
    const user = userEvent.setup();
    render(<LensMenu label="צביעה" value="zone" options={options} onChange={() => {}} />);
    await user.click(screen.getByRole('button', { name: /צביעה/ }));
    expect(await screen.findByText('S')).toBeInTheDocument();
    expect(within(screen.getByRole('menu')).getAllByRole('menuitemradio')[0]).toHaveAttribute('aria-keyshortcuts', 'S');
  });
});
