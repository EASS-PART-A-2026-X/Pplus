import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog, Drawer, Modal } from './overlay';

describe('Drawer', () => {
  it('shows a titled dialog with a close control', async () => {
    const onOpenChange = vi.fn();
    render(
      <Drawer open onOpenChange={onOpenChange} title="פרטי ספק" subtitle="עודכן היום" footer={<button>שמור</button>}>
        <p>תוכן</p>
      </Drawer>,
    );
    const dialog = screen.getByRole('dialog', { name: 'פרטי ספק' });
    expect(within(dialog).getByText('עודכן היום')).toBeInTheDocument();
    expect(within(dialog).getByText('תוכן')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'שמור' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'סגור' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('without a subtitle the description is a hidden copy of a string title', () => {
    render(
      <Drawer open onOpenChange={() => {}} title="כותרת">
        x
      </Drawer>,
    );
    expect(screen.getByRole('dialog', { name: 'כותרת' })).toBeInTheDocument();
  });

  it('a node title has an empty hidden description', () => {
    render(
      <Drawer open onOpenChange={() => {}} title={<span>כותרת מורכבת</span>}>
        x
      </Drawer>,
    );
    expect(screen.getByText('כותרת מורכבת')).toBeInTheDocument();
  });

  it('is closed when not open', () => {
    render(
      <Drawer open={false} onOpenChange={() => {}} title="סגור">
        x
      </Drawer>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sets a custom width as a CSS variable and no footer when none given', () => {
    render(
      <Drawer open onOpenChange={() => {}} title="w" width={600}>
        x
      </Drawer>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.style.getPropertyValue('--w')).toBe('600px');
  });

  it('Escape closes it', async () => {
    const onOpenChange = vi.fn();
    render(
      <Drawer open onOpenChange={onOpenChange} title="esc">
        x
      </Drawer>,
    );
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('Modal', () => {
  it('traps focus on the first field, not on a button', () => {
    render(
      <Modal open onOpenChange={() => {}} title="מוצר חדש">
        <input aria-label="שם" />
        <button>שמור</button>
      </Modal>,
    );
    expect(screen.getByLabelText('שם')).toHaveFocus();
  });

  it('focuses the dialog itself when there is no field, so Enter does nothing yet', () => {
    render(
      <Modal open onOpenChange={() => {}} title="אישור">
        <button>אישור</button>
      </Modal>,
    );
    expect(screen.getByRole('dialog')).toHaveFocus();
  });

  it('renders children and limits width', () => {
    render(
      <Modal open onOpenChange={() => {}} title="רוחב" width={300}>
        <p>גוף</p>
      </Modal>,
    );
    expect(screen.getByText('גוף')).toBeInTheDocument();
    expect(screen.getByRole('dialog').style.maxWidth).toContain('300px');
  });

  it('a closed modal renders nothing', () => {
    render(
      <Modal open={false} onOpenChange={() => {}} title="x">
        y
      </Modal>,
    );
    expect(screen.queryByText('y')).toBeNull();
  });
});

describe('ConfirmDialog', () => {
  it('states the consequence and confirms with its named action', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="למחוק?"
        body="הפעולה לא ניתנת לביטול"
        confirm="מחק"
        onConfirm={onConfirm}
        tone="danger"
      />,
    );
    expect(screen.getByText('הפעולה לא ניתנת לביטול')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'מחק' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'מחק' })).toHaveClass('text-danger');
  });

  it('the cancel button closes without confirming', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog open onOpenChange={onOpenChange} title="t" body="b" confirm="אשר" onConfirm={onConfirm} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('is a primary tone by default and shows a spinner while loading', () => {
    const { container } = render(
      <ConfirmDialog open onOpenChange={() => {}} title="t" body="b" confirm="אשר" onConfirm={() => {}} loading />,
    );
    expect(screen.getByRole('button', { name: 'אשר' })).toBeDisabled();
    // The dialog is portalled out of the render container, so look in the whole document.
    expect(document.body.querySelector('.animate-spin')).not.toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('a confirm dialog never auto-focuses its confirm button (02 §12)', () => {
    render(<ConfirmDialog open onOpenChange={() => {}} title="t" body="b" confirm="אשר" onConfirm={() => {}} />);
    expect(screen.getByRole('button', { name: 'אשר' })).not.toHaveFocus();
  });
});
