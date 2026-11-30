import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InlineField, numberError, useInlineEditing } from './inline-edit';

function Harness(props: Partial<React.ComponentProps<typeof InlineField>> & { onSave?: (v: string) => Promise<boolean> }) {
  const { onSave = async () => true, ...rest } = props;
  const [editing, setEditing] = useStateBool(false);
  return (
    <InlineField
      id="fld-name"
      label="שם"
      text="כוס"
      value="כוס"
      editing={editing}
      onEditingChange={setEditing}
      onSave={onSave}
      {...rest}
    />
  );
}

import { useState } from 'react';
function useStateBool(init: boolean) {
  return useState(init);
}

describe('numberError', () => {
  it('empty is an error only when required', () => {
    expect(numberError('')).toBeNull();
    expect(numberError('  ', { required: true })).toBe('הזן ערך');
  });
  it('rejects anything but a plain decimal', () => {
    expect(numberError('12.5')).toBeNull();
    expect(numberError('-3')).toBe('הזן מספר');
    expect(numberError('1,5')).toBe('הזן מספר');
    expect(numberError('abc')).toBe('הזן מספר');
  });
  it('integer and positive constraints', () => {
    expect(numberError('2.5', { integer: true })).toBe('הזן מספר שלם');
    expect(numberError('0', { positive: true })).toBe('הזן מספר גדול מ-0');
    expect(numberError('3', { integer: true, positive: true })).toBeNull();
  });
});

describe('useInlineEditing', () => {
  it('one field is open at a time, and a field can be opened from outside', () => {
    const { result, rerender } = renderHook(({ req }) => useInlineEditing(req), {
      initialProps: { req: null as null | { field: string; n: number } },
    });
    expect(result.current.editing).toBeNull();
    act(() => result.current.props('a').onEditingChange(true));
    expect(result.current.editing).toBe('a');
    act(() => result.current.props('b').onEditingChange(true));
    expect(result.current.editing).toBe('b');
    act(() => result.current.props('a').onEditingChange(false));
    expect(result.current.editing).toBe('b');
    act(() => result.current.props('b').onEditingChange(false));
    expect(result.current.editing).toBeNull();
    rerender({ req: { field: 'c', n: 1 } });
    expect(result.current.editing).toBe('c');
  });
});

describe('InlineField', () => {
  it('shows the value as a button with an accessible name, and opens on click', async () => {
    render(<Harness />);
    const view = screen.getByRole('button', { name: 'שם: כוס. ערוך' });
    expect(view).toHaveTextContent('כוס');
    await userEvent.click(view);
    expect(screen.getByRole('textbox')).toHaveValue('כוס');
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('an empty value shows a dash and says it is empty', () => {
    render(<Harness text="" value="" />);
    expect(screen.getByRole('button', { name: 'שם: ריק. ערוך' })).toHaveTextContent('—');
  });

  it('a rich display replaces the plain text', () => {
    render(<Harness display={<b>מודגש</b>} />);
    expect(screen.getByText('מודגש')).toBeInTheDocument();
  });

  it('a caption is the visible label while the field is open', async () => {
    render(<Harness caption="מידה ✕" />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    expect(screen.getByText('מידה ✕')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'שם' })).toBeInTheDocument();
  });

  it('Enter saves a changed value and closes the field', async () => {
    const onSave = vi.fn(async () => true);
    render(<Harness onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'ספל{Enter}');
    expect(onSave).toHaveBeenCalledWith('ספל');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('an unchanged value just closes without saving', async () => {
    const onSave = vi.fn(async () => true);
    render(<Harness onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.type(screen.getByRole('textbox'), '{Enter}');
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('Escape cancels and changes nothing', async () => {
    const onSave = vi.fn(async () => true);
    render(<Harness onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.type(screen.getByRole('textbox'), 'x{Escape}');
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('a validation error blocks the save and is announced', async () => {
    const onSave = vi.fn(async () => true);
    render(<Harness onSave={onSave} validate={(v) => (v.length < 2 ? 'קצר מדי' : null)} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'a{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('קצר מדי');
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
  });

  it('a failed save keeps the field open', async () => {
    render(<Harness onSave={async () => false} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'ספל{Enter}');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(screen.getByRole('textbox')).toHaveValue('ספל');
  });

  it('a thrown save error is treated as a failed save', async () => {
    render(<Harness onSave={() => Promise.reject(new Error('down'))} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'ספל{Enter}');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
  });

  it('leaving the field (blur) saves a change', async () => {
    const onSave = vi.fn(async () => true);
    render(
      <>
        <Harness onSave={onSave} />
        <button>מחוץ</button>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), 'ספל');
    await userEvent.click(screen.getByRole('button', { name: 'מחוץ' }));
    expect(onSave).toHaveBeenCalledWith('ספל');
  });

  it('numeric fields are LTR and show a suffix and the keyboard hint', async () => {
    render(<Harness numeric value="5" text="5" suffix="יח׳" hint="מספר" />);
    await userEvent.click(screen.getByRole('button', { name: /שם: 5/ }));
    expect(screen.getByRole('textbox')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('יח׳')).toBeInTheDocument();
    expect(screen.getByText(/מספר · Enter שומר/)).toBeInTheDocument();
  });

  it('a select option list saves on choice', async () => {
    const onSave = vi.fn(async () => true);
    render(
      <Harness
        options={[
          { value: 'a', label: 'אחד' },
          { value: 'b', label: 'שניים' },
        ]}
        value="a"
        text="אחד"
        onSave={onSave}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /שם: אחד/ }));
    await userEvent.selectOptions(screen.getByRole('combobox'), 'b');
    expect(onSave).toHaveBeenCalledWith('b');
  });

  it('a select cancels on Escape without saving', async () => {
    const onSave = vi.fn(async () => true);
    render(
      <Harness options={[{ value: 'a', label: 'אחד' }]} value="a" text="אחד" onSave={onSave} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /שם: אחד/ }));
    await userEvent.keyboard('{Escape}');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('live drafts are reported on each keystroke and cleared on close', async () => {
    const onDraft = vi.fn();
    render(<Harness onDraft={onDraft} />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    await userEvent.type(screen.getByRole('textbox'), 'x');
    expect(onDraft).toHaveBeenLastCalledWith('כוסx');
    await userEvent.keyboard('{Escape}');
    expect(onDraft).toHaveBeenLastCalledWith(null);
  });

  it('a long edit with a hint and no error shows the save reminder', async () => {
    render(<Harness hint="ב-ליטרים" />);
    await userEvent.click(screen.getByRole('button', { name: /שם: כוס/ }));
    expect(screen.getByText(/ב-ליטרים · Enter שומר/)).toBeInTheDocument();
  });
});
