import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  FilterChip,
  IconButton,
  Input,
  Kbd,
  OverflowMenu,
  PageHeader,
  SectionTitle,
  Select,
  SpecDimension,
  Skeleton,
  Stamp,
  Textarea,
  useFieldId,
} from './ui';

function setMedia(phone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === '(max-width: 767px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => setMedia(false));
afterEach(() => vi.restoreAllMocks());

describe('Button', () => {
  it('renders a secondary medium button by default and forwards clicks', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>שמור</Button>);
    const btn = screen.getByRole('button', { name: 'שמור' });
    expect(btn).toHaveClass('bg-paper');
    expect(btn).toHaveClass('h-10');
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('applies the variant and size classes', () => {
    render(
      <>
        <Button variant="primary" size="s">א</Button>
        <Button variant="danger" size="l">ב</Button>
        <Button variant="quiet">ג</Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'א' })).toHaveClass('bg-bag', 'h-8');
    expect(screen.getByRole('button', { name: 'ב' })).toHaveClass('text-danger', 'h-12');
    expect(screen.getByRole('button', { name: 'ג' })).toHaveClass('text-ink-2');
  });

  it('a disabled button cannot be clicked', async () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>x</Button>);
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('while loading it is disabled and busy, keeps its name, and shows a spinner', () => {
    const { container } = render(<Button loading>שומר</Button>);
    const btn = screen.getByRole('button', { name: 'שומר' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelector('.animate-spin')).not.toBeNull();
    expect(btn.querySelector('span')).toHaveClass('opacity-0');
  });

  it('renders an icon before the label', () => {
    render(<Button icon={<svg data-testid="ico" />}>הוסף</Button>);
    const label = screen.getByRole('button', { name: 'הוסף' });
    expect(within(label).getByTestId('ico')).toBeInTheDocument();
  });

  it('merges a custom class and forwards refs', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref} className="custom-x">x</Button>);
    expect(screen.getByRole('button')).toHaveClass('custom-x');
    expect(ref.current).toBe(screen.getByRole('button'));
  });
});

describe('IconButton', () => {
  it('is labelled by its aria-label and title', async () => {
    const onClick = vi.fn();
    render(<IconButton label="סגור" onClick={onClick}><span>x</span></IconButton>);
    const btn = screen.getByRole('button', { name: 'סגור' });
    expect(btn).toHaveAttribute('title', 'סגור');
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalled();
  });
  it('small size and custom class apply', () => {
    render(<IconButton label="קטן" size="s" className="extra">x</IconButton>);
    expect(screen.getByRole('button', { name: 'קטן' })).toHaveClass('size-8', 'extra');
  });
  it('forwards refs', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<IconButton ref={ref} label="r">x</IconButton>);
    expect(ref.current?.tagName).toBe('BUTTON');
  });
});

describe('Chip and Stamp', () => {
  it('a chip shows its text and an optional icon, in its tone', () => {
    render(<Chip tone="danger" icon={<span data-testid="i" />}>נמוך</Chip>);
    const chip = screen.getByText('נמוך');
    expect(chip).toHaveClass('bg-danger-tint');
    expect(screen.getByTestId('i')).toBeInTheDocument();
  });
  it('defaults to the neutral tone and each tone maps to its colour', () => {
    const { rerender } = render(<Chip>a</Chip>);
    expect(screen.getByText('a')).toHaveClass('bg-mist');
    rerender(<Chip tone="posted">b</Chip>);
    expect(screen.getByText('b')).toHaveClass('text-ink');
    rerender(<Chip tone="approved">c</Chip>);
    expect(screen.getByText('c')).toHaveClass('text-bag');
    rerender(<Chip tone="signal">d</Chip>);
    expect(screen.getByText('d')).toHaveClass('text-signal');
    rerender(<Chip tone="bag">e</Chip>);
    expect(screen.getByText('e')).toHaveClass('text-bag');
    rerender(<Chip tone="draft">f</Chip>);
    expect(screen.getByText('f')).toHaveClass('text-ink-2');
  });
  it('a stamp is the brand badge', () => {
    render(<Stamp>חדש</Stamp>);
    expect(screen.getByText('חדש')).toHaveClass('border-bag');
  });
});

describe('FilterChip', () => {
  it('reports its pressed state and toggles on click', async () => {
    const onClick = vi.fn();
    render(<FilterChip active={false} onClick={onClick} count={4}>מלאי נמוך</FilterChip>);
    const chip = screen.getByRole('button', { name: /מלאי נמוך/ });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(within(chip).getByText('4')).toBeInTheDocument();
    await userEvent.click(chip);
    expect(onClick).toHaveBeenCalled();
  });
  it('active chips are inked and pressed', () => {
    render(<FilterChip active>הכל</FilterChip>);
    const chip = screen.getByRole('button', { name: 'הכל' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(chip).toHaveClass('bg-ink');
  });
  it('omits the count when none is given', () => {
    render(<FilterChip active={false}>x</FilterChip>);
    expect(screen.getByRole('button', { name: 'x' }).querySelector('.tnum')).toBeNull();
  });
  it('a zero count is still shown', () => {
    render(<FilterChip active={false} count={0}>y</FilterChip>);
    expect(screen.getByText('0')).toBeInTheDocument();
  });
});

describe('SpecDimension', () => {
  it('shows width times height in an LTR island with the unit outside', () => {
    const { container } = render(<SpecDimension w="75" h="90" />);
    expect(container.querySelector('[dir="ltr"]')).toHaveTextContent('75×90');
    expect(container).toHaveTextContent('ס״מ');
  });
  it('shows a single dimension without height, and a custom unit', () => {
    const { container } = render(<SpecDimension w={50} h={null} unit='מיקרון' />);
    expect(container.querySelector('[dir="ltr"]')).toHaveTextContent(/^50$/);
    expect(container).toHaveTextContent('מיקרון');
  });
  it('treats an empty string height as absent', () => {
    const { container } = render(<SpecDimension w="5" h="" />);
    expect(container.querySelector('[dir="ltr"]')).toHaveTextContent(/^5$/);
  });
});

describe('Field', () => {
  it('labels its control and shows a hint', () => {
    render(
      <Field label="שם" htmlFor="name-1" hint="השם שיוצג">
        <input id="name-1" />
      </Field>,
    );
    expect(screen.getByLabelText('שם')).toBeInTheDocument();
    expect(screen.getByText('השם שיוצג')).toBeInTheDocument();
  });
  it('marks a required field with an asterisk', () => {
    render(
      <Field label="כמות" required>
        <input />
      </Field>,
    );
    expect(screen.getByText('*')).toBeInTheDocument();
  });
  it('an error replaces the hint and is an alert linked to the control', () => {
    render(
      <Field label="מחיר" htmlFor="p-1" hint="הזן מספר" error="מחיר לא תקין">
        <input id="p-1" />
      </Field>,
    );
    const err = screen.getByRole('alert');
    expect(err).toHaveTextContent('מחיר לא תקין');
    expect(err).toHaveAttribute('id', 'p-1-err');
    expect(screen.queryByText('הזן מספר')).toBeNull();
  });
  it('an error without an id has no id attribute', () => {
    render(
      <Field label="x" error="שגיאה">
        <input />
      </Field>,
    );
    expect(screen.getByRole('alert')).not.toHaveAttribute('id');
  });
  it('shows nothing extra when there is no hint or error', () => {
    const { container } = render(
      <Field label="x" className="extra">
        <input />
      </Field>,
    );
    expect(container.querySelectorAll('p')).toHaveLength(0);
    expect(container.firstChild).toHaveClass('extra');
  });
});

describe('Input', () => {
  it('is a text field by default, accepts typing and forwards refs', async () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="q" />);
    await userEvent.type(screen.getByLabelText('q'), 'abc');
    expect(screen.getByLabelText('q')).toHaveValue('abc');
    expect(ref.current).toBe(screen.getByLabelText('q'));
  });
  it('numeric fields are LTR with a decimal keyboard', () => {
    render(<Input aria-label="n" numeric />);
    const input = screen.getByLabelText('n');
    expect(input).toHaveAttribute('inputmode', 'decimal');
    expect(input).toHaveAttribute('dir', 'ltr');
    expect(input).toHaveClass('tnum', 'text-end');
  });
  it('an invalid field is marked for assistive tech and styled as an error', () => {
    render(<Input aria-label="bad" invalid />);
    expect(screen.getByLabelText('bad')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('bad')).toHaveClass('border-danger');
  });
  it('a suffix sits inside the field and does not block the input', () => {
    render(<Input aria-label="len" suffix="ס״מ" />);
    expect(screen.getByText('ס״מ')).toBeInTheDocument();
    expect(screen.getByLabelText('len')).toHaveClass('pe-16');
  });
  it('a numeric suffix is padded on the other side', () => {
    render(<Input aria-label="w" numeric suffix="ק״ג" />);
    expect(screen.getByLabelText('w')).toHaveClass('pl-16');
  });
  it('a custom class is kept', () => {
    render(<Input aria-label="c" className="zz" />);
    expect(screen.getByLabelText('c')).toHaveClass('zz');
  });
});

describe('Select', () => {
  it('renders options and reports the chosen value', async () => {
    const onChange = vi.fn();
    render(
      <Select aria-label="קטגוריה" defaultValue="a" onChange={onChange}>
        <option value="a">א</option>
        <option value="b">ב</option>
      </Select>,
    );
    await userEvent.selectOptions(screen.getByLabelText('קטגוריה'), 'b');
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByLabelText('קטגוריה')).toHaveValue('b');
  });
  it('flags an invalid select and forwards refs', () => {
    const ref = createRef<HTMLSelectElement>();
    render(
      <Select ref={ref} aria-label="s" invalid className="wrap">
        <option>x</option>
      </Select>,
    );
    expect(screen.getByLabelText('s')).toHaveAttribute('aria-invalid', 'true');
    expect(ref.current).toBe(screen.getByLabelText('s'));
  });
});

describe('Textarea', () => {
  it('accepts text and forwards refs', async () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(<Textarea ref={ref} aria-label="notes" />);
    await userEvent.type(screen.getByLabelText('notes'), 'שורה');
    expect(screen.getByLabelText('notes')).toHaveValue('שורה');
    expect(ref.current?.tagName).toBe('TEXTAREA');
  });
});

describe('useFieldId', () => {
  it('returns an id with the prefix and no colons, stable across renders', () => {
    function Probe() {
      const [id] = useState(() => 'x');
      const fid = useFieldId('pre');
      return (
        <div>
          <span data-testid="id">{fid}</span>
          <span data-testid="stable">{id}</span>
        </div>
      );
    }
    const { rerender } = render(<Probe />);
    const first = screen.getByTestId('id').textContent!;
    expect(first.startsWith('pre-')).toBe(true);
    expect(first).not.toContain(':');
    rerender(<Probe />);
    expect(screen.getByTestId('id').textContent).toBe(first);
  });
});

describe('States', () => {
  it('Skeleton is decorative', () => {
    const { container } = render(<Skeleton className="h-4" />);
    expect(container.firstChild).toHaveAttribute('aria-hidden');
    expect(container.firstChild).toHaveClass('skeleton', 'h-4');
  });

  it('EmptyState shows the text and an optional action', () => {
    const { rerender } = render(<EmptyState text="אין פריטים" />);
    expect(screen.getByText('אין פריטים')).toBeInTheDocument();
    rerender(<EmptyState text="אין פריטים" action={<Button>הוסף</Button>} />);
    expect(screen.getByRole('button', { name: 'הוסף' })).toBeInTheDocument();
  });

  it('ErrorState explains a network failure in Hebrew', () => {
    render(<ErrorState error={new TypeError('Failed to fetch')} />);
    expect(screen.getByRole('alert')).toHaveTextContent('אין חיבור לשרת');
  });

  it('ErrorState shows the error message for an Error and a generic line otherwise', () => {
    const { rerender } = render(<ErrorState error={new Error('שרת עמוס')} />);
    expect(screen.getByRole('alert')).toHaveTextContent('שרת עמוס');
    rerender(<ErrorState error={'what?'} />);
    expect(screen.getByRole('alert')).toHaveTextContent('הטעינה נכשלה.');
  });

  it('ErrorState offers a retry when given one', async () => {
    const onRetry = vi.fn();
    render(<ErrorState error={new Error('x')} onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'נסה שוב' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('ErrorState has no retry without a handler', () => {
    render(<ErrorState error={new Error('x')} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Kbd renders a keyboard key', () => {
    const { container } = render(<Kbd>Esc</Kbd>);
    expect(container.querySelector('kbd')).toHaveTextContent('Esc');
  });
});

describe('SectionTitle', () => {
  it('renders a heading with an aside', () => {
    render(<SectionTitle aside="3 פריטים">מלאי</SectionTitle>);
    expect(screen.getByRole('heading', { level: 2, name: 'מלאי' })).toBeInTheDocument();
    expect(screen.getByText('3 פריטים')).toBeInTheDocument();
  });
  it('works without an aside', () => {
    render(<SectionTitle>לבד</SectionTitle>);
    expect(screen.getByRole('heading', { name: 'לבד' })).toBeInTheDocument();
  });
});

describe('OverflowMenu', () => {
  it('renders nothing without items', () => {
    const { container } = render(<OverflowMenu items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opens and runs the chosen action; skips disabled and separators', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <OverflowMenu
        items={[
          { label: 'ערוך', onSelect: onEdit, shortcut: 'Ctrl E' },
          'separator',
          { label: 'מחק', onSelect: onDelete, danger: true },
          { label: 'השבת', onSelect: vi.fn(), disabled: true },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByRole('menuitem', { name: /ערוך/ })).toHaveTextContent('Ctrl E');
    expect(screen.getByRole('separator')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'מחק' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('a disabled item does not fire', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<OverflowMenu label="אפשרויות" items={[{ label: 'נעול', onSelect, disabled: true }]} />);
    await user.click(screen.getByRole('button', { name: 'אפשרויות' }));
    const item = await screen.findByRole('menuitem', { name: 'נעול' });
    await user.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows an icon on an item', async () => {
    const user = userEvent.setup();
    render(
      <OverflowMenu
        items={[{ label: 'הדפס', icon: <svg data-testid="printer" />, onSelect: vi.fn() }]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByTestId('printer')).toBeInTheDocument();
  });
});

describe('PageHeader', () => {
  function Where() {
    const loc = useLocation();
    return <div data-testid="where">{loc.pathname}</div>;
  }
  function renderHeader(props: Partial<Parameters<typeof PageHeader>[0]>, path = '/start') {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<PageHeader title="מסמכים" {...props} />} />
          <Route path="/new" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('shows the title and meta line', () => {
    renderHeader({ title: 'פריטים', meta: '12 פריטים' });
    expect(screen.getByRole('heading', { level: 1, name: 'פריטים' })).toBeInTheDocument();
    expect(screen.getByText('12 פריטים')).toBeInTheDocument();
  });

  it('a desktop primary action calls its handler', async () => {
    const onClick = vi.fn();
    renderHeader({ primary: { label: 'מסמך חדש', onClick } });
    await userEvent.click(screen.getByRole('button', { name: 'מסמך חדש' }));
    expect(onClick).toHaveBeenCalled();
  });

  it('a primary action with a route navigates there', async () => {
    render(
      <MemoryRouter initialEntries={['/start']}>
        <Routes>
          <Route path="/start" element={<PageHeader title="t" primary={{ label: 'לחדש', to: '/new' }} />} />
          <Route path="/new" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'לחדש' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/new');
  });

  it('a disabled or loading primary action is inert', async () => {
    const onClick = vi.fn();
    renderHeader({ primary: { label: 'שמור', onClick, loading: true } });
    expect(screen.getByRole('button', { name: 'שמור' })).toBeDisabled();
  });

  it('renders secondary, overflow and legacy actions on desktop', async () => {
    const onEdit = vi.fn();
    renderHeader({
      secondary: <span>תצוגה</span>,
      overflow: [{ label: 'ייצוא', onSelect: onEdit }],
      actions: <button>ישן</button>,
      back: <a href="/x">חזרה</a>,
      primary: { label: 'ראשי', icon: <svg /> },
    });
    expect(screen.getByText('תצוגה')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ישן' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'חזרה' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'פעולות נוספות' })).toBeInTheDocument();
  });

  it('on a phone the primary becomes a round floating button and the header keeps only the menu', async () => {
    setMedia(true);
    const onClick = vi.fn();
    renderHeader({
      secondary: <span>תצוגה</span>,
      overflow: [{ label: 'ייצוא', onSelect: vi.fn() }],
      primary: { label: 'חדש', onClick },
    });
    expect(screen.queryByText('תצוגה')).toBeNull();
    const fab = screen.getByRole('button', { name: 'חדש' });
    expect(fab).toHaveClass('rounded-full');
    await userEvent.click(fab);
    expect(onClick).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'פעולות נוספות' })).toBeInTheDocument();
  });

  it('on a phone a loading primary shows a spinner in the floating button', () => {
    setMedia(true);
    const { container } = renderHeader({ primary: { label: 'שומר', loading: true } });
    expect(container.querySelector('.animate-spin')).not.toBeNull();
  });

  it('on a phone without a primary or menu there is no floating button', () => {
    setMedia(true);
    renderHeader({ title: 'לבד' });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a primary with no handler or route does nothing on click', async () => {
    renderHeader({ primary: { label: 'ריק' } });
    await userEvent.click(screen.getByRole('button', { name: 'ריק' }));
    expect(screen.getByRole('heading', { name: 'מסמכים' })).toBeInTheDocument();
  });

  it('phone: the primary icon is used when given', () => {
    setMedia(true);
    renderHeader({ primary: { label: 'פלוס', icon: <svg data-testid="custom-ico" /> } });
    expect(screen.getByTestId('custom-ico')).toBeInTheDocument();
  });
});
