import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BidiText } from './bidi';

describe('BidiText', () => {
  it('leaves plain Hebrew text as is', () => {
    const { container } = render(<BidiText text="שקית אשפה" />);
    expect(container.textContent).toBe('שקית אשפה');
    expect(container.querySelector('[dir="ltr"]')).toBeNull();
  });

  it('isolates each dimension in an LTR island and normalises the sign to ×', () => {
    const { container } = render(<BidiText text="שקית 75x90 ס״מ" />);
    const island = container.querySelector('[dir="ltr"]');
    expect(island).toHaveTextContent('75×90');
    expect(island).toHaveClass('tnum');
    expect(container.textContent).toBe('שקית 75×90 ס״מ');
  });

  it('accepts the star and capital X separators and decimals', () => {
    const { container } = render(<BidiText text="מידה 75.5 X 90*12" />);
    const islands = container.querySelectorAll('[dir="ltr"]');
    expect(islands[0]).toHaveTextContent('75.5×90');
    expect(islands).toHaveLength(1);
  });

  it('isolates Latin codes such as LDPE so punctuation does not flip', () => {
    const { container } = render(<BidiText text="חומר LDPE, עובי 28" />);
    expect(container.querySelector('[dir="ltr"]')).toHaveTextContent('LDPE');
  });

  it('an empty string renders nothing', () => {
    const { container } = render(<BidiText text="" />);
    expect(container.textContent).toBe('');
  });
});
