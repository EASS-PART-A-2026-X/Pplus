import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CategoryList, ColumnPicker, FilterSheetButton, PreviewDrawer, ResizeHandle, SaveViewButton, SavedViews } from './items-list-parts';
import { defaultColumns, type SavedView } from '@/lib/items-view';

const cats = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name_he: `קטגוריה ${i}`, slug: `s${i}` })) as never;

describe('ColumnPicker', () => {
  it('shows each optional column and reports a change to one of them', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<ColumnPicker value={defaultColumns()} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: /עמודות/ }));
    const panel = await screen.findByRole('dialog', { hidden: true }).catch(() => null);
    void panel;
    const box = await screen.findByRole('checkbox', { name: 'במלאי' });
    await user.click(box);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ on_hand: true }));
  });
});

describe('SaveViewButton', () => {
  it('suggests a name, saves the view under the typed name and closes', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<SaveViewButton suggest="מלאי נמוך" onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /שמור תצוגה/ }));
    const input = await screen.findByLabelText('שם התצוגה');
    expect(input).toHaveValue('מלאי נמוך');
    await user.clear(input);
    await user.type(input, 'בדיקה');
    await user.click(screen.getByRole('button', { name: 'שמור' }));
    expect(onSave).toHaveBeenCalledWith('בדיקה');
  });

  it('an empty name cannot be saved', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<SaveViewButton suggest="" onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /שמור תצוגה/ }));
    expect(await screen.findByRole('button', { name: 'שמור' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('שם התצוגה').closest('form')!);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cancel closes without saving', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<SaveViewButton suggest="x" onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: /שמור תצוגה/ }));
    await user.click(await screen.findByRole('button', { name: 'ביטול' }));
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('SavedViews', () => {
  const views: SavedView[] = [
    { id: 'a', name: 'מלאי נמוך', params: { stock: 'low' } },
    { id: 'b', name: 'באתר', params: { web: '1' } },
  ];

  it('renders nothing without views', () => {
    const { container } = render(<SavedViews views={[]} activeId={null} onApply={() => {}} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('applies a view, marks the active one, and removes a view', async () => {
    const onApply = vi.fn();
    const onRemove = vi.fn();
    const user = userEvent.setup();
    render(<SavedViews views={views} activeId="a" onApply={onApply} onRemove={onRemove} />);
    expect(screen.getByRole('button', { name: 'מלאי נמוך' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'באתר' }));
    expect(onApply).toHaveBeenCalledWith(views[1]);
    await user.click(screen.getByRole('button', { name: 'מחק תצוגה: מלאי נמוך' }));
    expect(onRemove).toHaveBeenCalledWith(views[0]);
  });
});

describe('CategoryList', () => {
  it('lists all categories first, then each, with its count', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<CategoryList categories={cats(2)} value="" onChange={onChange} counts={new Map([['c1', 7]])} />);
    expect(screen.getByRole('radio', { name: /כל הקטגוריות/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: /קטגוריה 1/ }));
    expect(onChange).toHaveBeenCalledWith('c1');
    await user.click(screen.getByRole('radio', { name: /כל הקטגוריות/ }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('a long list is searchable, and a search with no hit says so', async () => {
    const user = userEvent.setup();
    render(<CategoryList categories={cats(8)} value="c2" onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: /קטגוריה 2/ })).toHaveAttribute('aria-checked', 'true');
    await user.type(screen.getByRole('textbox', { name: 'חיפוש קטגוריה' }), 'קטגוריה 5');
    expect(screen.getByRole('radio', { name: /קטגוריה 5/ })).toBeInTheDocument();
    await user.clear(screen.getByRole('textbox', { name: 'חיפוש קטגוריה' }));
    await user.type(screen.getByRole('textbox', { name: 'חיפוש קטגוריה' }), 'אין כזה');
    expect(screen.getByText('אין קטגוריה בשם הזה.')).toBeInTheDocument();
  });

  it('a short list has no search box', () => {
    render(<CategoryList categories={cats(3)} value="" onChange={() => {}} />);
    expect(screen.queryByRole('textbox', { name: 'חיפוש קטגוריה' })).toBeNull();
  });
});

describe('FilterSheetButton', () => {
  it('names the number of active filters and opens a sheet that closes itself', async () => {
    const user = userEvent.setup();
    render(<FilterSheetButton active={2}>{(close) => <button onClick={close}>סגור מכאן</button>}</FilterSheetButton>);
    await user.click(screen.getByRole('button', { name: 'סינון (2 פעיל)' }));
    await user.click(await screen.findByRole('button', { name: 'סגור מכאן' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'סגור מכאן' })).toBeNull());
  });

  it('without active filters it is just "סינון"', () => {
    render(<FilterSheetButton active={0}>{() => null}</FilterSheetButton>);
    expect(screen.getByRole('button', { name: 'סינון' })).toBeInTheDocument();
  });
});

describe('PreviewDrawer', () => {
  it('shows its content while open and reports closing', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <PreviewDrawer open onClose={onClose}>
        <p>תוכן התצוגה</p>
      </PreviewDrawer>,
    );
    expect(screen.getByText('תוכן התצוגה')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('is absent while closed', () => {
    render(
      <PreviewDrawer open={false} onClose={() => {}}>
        <p>מוסתר</p>
      </PreviewDrawer>,
    );
    expect(screen.queryByText('מוסתר')).toBeNull();
  });
});

describe('ResizeHandle', () => {
  it('in a left-to-right page the right arrow widens the pane; the left arrow narrows it', () => {
    document.documentElement.dir = 'ltr';
    const onChange = vi.fn();
    render(<ResizeHandle width={400} onChange={onChange} />);
    const handle = screen.getByRole('separator', { name: 'רוחב התצוגה המקדימה' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(416);
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(352);
    fireEvent.keyDown(handle, { key: 'a' });
    expect(onChange).toHaveBeenCalledTimes(2);
    document.documentElement.dir = '';
  });

  it('in a right-to-left page the left arrow widens the pane', () => {
    document.documentElement.dir = 'rtl';
    const onChange = vi.fn();
    render(<ResizeHandle width={400} onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith(416);
    document.documentElement.dir = '';
  });

  it('a drag resizes the pane within its limits; double click restores the default', () => {
    document.documentElement.dir = 'rtl';
    const onChange = vi.fn();
    render(<ResizeHandle width={400} onChange={onChange} />);
    const handle = screen.getByRole('separator');
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 130 });
    expect(onChange).toHaveBeenLastCalledWith(430);
    fireEvent.pointerUp(handle);
    fireEvent.pointerMove(handle, { clientX: 500 });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(handle);
    expect(onChange).toHaveBeenLastCalledWith(400);
    document.documentElement.dir = '';
  });

  it('a cancelled drag stops following the pointer', () => {
    const onChange = vi.fn();
    render(<ResizeHandle width={400} onChange={onChange} />);
    const handle = screen.getByRole('separator');
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
    fireEvent.pointerCancel(handle);
    fireEvent.pointerMove(handle, { clientX: 200 });
    expect(onChange).not.toHaveBeenCalled();
  });
});

void within;
