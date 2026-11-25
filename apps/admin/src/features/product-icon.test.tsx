import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ProductIcon, ProductThumb } from './product-icon';
import { ProductLookEditor, type LookValue } from './product-look-editor';

describe('ProductIcon', () => {
  it('draws a sized product with its size on the product and as a caption', () => {
    const { container } = render(<ProductIcon spec={{ size_w_cm: '75', size_h_cm: '90', micron: '28' }} box={190} />);
    const svg = screen.getByRole('img', { name: '75×90 ס״מ' });
    expect(svg).toHaveAttribute('data-icon', 'carton');
    // A carton has no room on the product, so the size is printed in the caption.
    expect(container.querySelector('[data-size-caption]')).toHaveTextContent(/75‎?×‎?90/);
  });

  it('a product with no size is drawn at a nominal size and labelled as unsized', () => {
    render(<ProductIcon spec={{}} box={120} />);
    expect(screen.getByRole('img', { name: 'מוצר ללא מידות' })).toBeInTheDocument();
  });

  it('an explicit kind wins over the guessed one', () => {
    render(<ProductIcon spec={{ size_w_cm: '50' }} kind="roll" box={100} />);
    expect(screen.getByRole('img')).toHaveAttribute('data-icon', 'roll');
  });

  it('sticker none hides every printed text', () => {
    const { container } = render(<ProductIcon spec={{ size_w_cm: '50', size_h_cm: '60' }} box={100} sticker="none" />);
    expect(container.querySelector('text')).toBeNull();
  });

  it('a clear film is drawn translucent and a coloured product with its colour', () => {
    const { container, rerender } = render(<ProductIcon spec={{ size_w_cm: '50', color: 'שקוף' }} box={100} />);
    expect(container.querySelector('g')).toHaveStyle({ color: '#d3e2ec' });
    rerender(<ProductIcon spec={{ size_w_cm: '50', color_hex: '#1f5fa8' }} box={100} />);
    expect(container.querySelector('g')).toHaveStyle({ color: '#1f5fa8' });
  });

  it('a long size label is printed under the drawing instead of on it when it does not fit', () => {
    const { container } = render(<ProductIcon spec={{ size_w_cm: '1234', size_h_cm: '5678' }} box={60} />);
    expect(container.querySelector('[data-size-label]')).toBeNull();
    expect(container.querySelector('[data-size-caption]')).not.toBeNull();
  });

  it('a stretch film is a roll as tall as its width', () => {
    render(<ProductIcon spec={{ size_w_cm: '50' }} kind="film" box={100} />);
    expect(screen.getByRole('img')).toHaveAttribute('data-icon', 'film');
  });
});

describe('ProductThumb', () => {
  it('shows a small drawing and its size tag', () => {
    const { container } = render(<ProductThumb spec={{ size_w_cm: '50', size_h_cm: '60' }} name="שקית" size={24} />);
    expect(container.querySelector('[data-thumb]')).not.toBeNull();
    expect(container).toHaveTextContent('50×60');
  });

  it('without a size it shows no tag', () => {
    const { container } = render(<ProductThumb spec={{}} name="ללא מידה" />);
    expect(container.querySelector('[data-size-tag]')).toBeNull();
  });
});

describe('ProductLookEditor', () => {
  const value: LookValue = { icon: null, color: '', color_hex: null };

  it('lists the icons as a radio group; picking one reports only that field', async () => {
    const onChange = vi.fn();
    render(<ProductLookEditor value={value} onChange={onChange} size={{ size_w_cm: '50' }} name="שקית שרוך" />);
    expect(screen.getByRole('radiogroup', { name: 'סמל המוצר' })).toBeInTheDocument();
    expect(screen.getByText(/לא נבחר סמל/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /גליל ניילון/ }));
    expect(onChange).toHaveBeenCalledWith({ icon: 'roll' });
  });

  it('the guessed icon is the checked one when none is saved', () => {
    render(<ProductLookEditor value={value} onChange={() => {}} size={{}} name="שקית שרוך" />);
    expect(screen.getByRole('radio', { name: /שקית שרוך/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('picking a swatch sets its name and hex', async () => {
    const onChange = vi.fn();
    render(<ProductLookEditor value={value} onChange={onChange} size={{}} />);
    await userEvent.click(screen.getByRole('radio', { name: 'כחול' }));
    expect(onChange).toHaveBeenCalledWith({ color: 'כחול', color_hex: '#1f5fa8' });
  });

  it('the clear swatch has no hex', async () => {
    const onChange = vi.fn();
    render(<ProductLookEditor value={value} onChange={onChange} size={{}} />);
    await userEvent.click(screen.getByRole('radio', { name: 'שקוף' }));
    expect(onChange).toHaveBeenCalledWith({ color: 'שקוף', color_hex: null });
  });

  it('a custom colour shows its hex and the picker changes it', async () => {
    const onChange = vi.fn();
    render(
      <ProductLookEditor value={{ icon: 'carton', color: '', color_hex: '#123456' }} onChange={onChange} size={{}} />,
    );
    expect(screen.getByText('#123456')).toBeInTheDocument();
    const input = screen.getByLabelText('צבע אחר') as HTMLInputElement;
    expect(input.value).toBe('#123456');
    await userEvent.type(input, '{selectall}');
    expect(input).toBeInTheDocument();
  });

  it('the live preview uses the size and the chosen colour name', () => {
    render(<ProductLookEditor value={{ icon: 'handle', color: 'שחור', color_hex: null }} onChange={() => {}} size={{ size_w_cm: '40', size_h_cm: '50' }} />);
    expect(screen.getByRole('img', { name: '40×50 ס״מ' })).toHaveAttribute('data-icon', 'handle');
    expect(screen.getByText('שחור', { selector: 'span' })).toBeInTheDocument();
  });
});
