import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
// Every screen is available (no capability turned off); the gate itself is tested with the routes.
vi.mock('@/lib/capability-gate', () => ({ usePathEnabled: () => () => true }));

import { GO, KeyCombo, keysFor, NEW, ShortcutsDialog, useGlobalShortcuts } from './shortcuts';

function key(k: string, code: string, init: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true, cancelable: true, ...init }));
}

describe('shortcut registry', () => {
  it('G-sequences go to each screen once, with unique keys', () => {
    const keys = GO.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(GO.every((s) => s.prefix === 'g')).toBe(true);
    expect(GO.find((s) => s.key === 't')!.to).toBe('/today');
  });

  it('N-sequences create things', () => {
    expect(NEW.every((s) => s.prefix === 'n')).toBe(true);
    expect(NEW.map((s) => s.to)).toContain('/items/new');
  });

  it('keysFor returns the chord text for a sequence route, else undefined', () => {
    expect(keysFor('/items')).toEqual(['G', 'I']);
    expect(keysFor('/receipts/new')).toEqual(['N', 'R']);
    expect(keysFor('/nowhere')).toBeUndefined();
  });
});

describe('KeyCombo', () => {
  it('renders a sequence with the "then" word between chords', () => {
    const { container } = render(<KeyCombo keys={[['G'], ['I']]} />);
    expect(container).toHaveTextContent('ואז');
    expect(container.querySelectorAll('kbd')).toHaveLength(2);
  });

  it('a compact combo omits the "then" word', () => {
    const { container } = render(<KeyCombo keys={[['G'], ['I']]} compact />);
    expect(container).not.toHaveTextContent('ואז');
  });

  it('a chord is kept left to right in an LTR island', () => {
    const { container } = render(<KeyCombo keys={[['Ctrl', 'K']]} />);
    expect(container.querySelector('[dir="ltr"]')).not.toBeNull();
    expect(container.querySelectorAll('kbd')[0]).toHaveTextContent('Ctrl');
  });
});

describe('ShortcutsDialog', () => {
  it('lists every shortcut group when open', () => {
    render(<ShortcutsDialog open onOpenChange={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'קיצורי מקלדת' })).toBeInTheDocument();
    for (const g of ['כללי', 'מעבר למסך', 'יצירה', 'ברשימות']) {
      expect(screen.getByRole('region', { name: g })).toBeInTheDocument();
    }
    expect(screen.getByText('מוצרים')).toBeInTheDocument();
  });

  it('is closed when not open', () => {
    render(<ShortcutsDialog open={false} onOpenChange={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closing from the dialog reports the change', async () => {
    const onOpenChange = vi.fn();
    render(<ShortcutsDialog open onOpenChange={onOpenChange} />);
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('useGlobalShortcuts', () => {
  let openPalette = vi.fn<() => void>();
  let openHelp = vi.fn<() => void>();
  let toggleAssistant = vi.fn<() => void>();

  function Harness() {
    useGlobalShortcuts({ openPalette, openHelp, toggleAssistant });
    const loc = useLocation();
    return <div data-testid="path">{loc.pathname}</div>;
  }

  function mount() {
    return render(
      <MemoryRouter initialEntries={['/start']}>
        <Harness />
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    openPalette = vi.fn<() => void>();
    openHelp = vi.fn<() => void>();
    toggleAssistant = vi.fn<() => void>();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('Ctrl+K opens the palette, and Meta+K also does', () => {
    mount();
    key('k', 'KeyK', { ctrlKey: true });
    expect(openPalette).toHaveBeenCalledTimes(1);
    key('k', 'KeyK', { metaKey: true });
    expect(openPalette).toHaveBeenCalledTimes(2);
  });

  it('Alt+J toggles the assistant (also while typing, and the browser default is prevented); Ctrl+J and Ctrl+Alt+J do not', () => {
    mount();
    const ev = new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    expect(toggleAssistant).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
    const input = document.body.appendChild(document.createElement('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true, cancelable: true }));
    expect(toggleAssistant).toHaveBeenCalledTimes(2);
    key('j', 'KeyJ', { ctrlKey: true });
    key('j', 'KeyJ', { ctrlKey: true, altKey: true });
    key('j', 'KeyJ', { altKey: true, metaKey: true });
    key('j', 'KeyJ');
    expect(toggleAssistant).toHaveBeenCalledTimes(2);
  });

  it('Ctrl+Alt+K is not the palette', () => {
    mount();
    key('k', 'KeyK', { ctrlKey: true, altKey: true });
    expect(openPalette).not.toHaveBeenCalled();
  });

  it('? opens the shortcut sheet once the event is not handled elsewhere', () => {
    mount();
    key('?', 'Slash', { shiftKey: true });
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(openHelp).toHaveBeenCalledTimes(1);
  });

  it('? is left alone when a screen already handled it', () => {
    mount();
    window.addEventListener('keydown', (e) => e.preventDefault(), { once: true, capture: true });
    key('?', 'Slash', { shiftKey: true });
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(openHelp).not.toHaveBeenCalled();
  });

  it('G then a letter navigates within 1.2 seconds', () => {
    mount();
    key('g', 'KeyG');
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/items');
  });

  it('a sequence that is too slow does not navigate', () => {
    mount();
    key('g', 'KeyG');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
  });

  it('N then a letter starts creation, and an unknown second key does nothing', () => {
    mount();
    key('n', 'KeyN');
    key('x', 'KeyX');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
    key('n', 'KeyN');
    key('s', 'KeyS');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/shipments/new');
  });

  it('keys typed into a field are ignored', () => {
    mount();
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, bubbles: true }));
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(openHelp).not.toHaveBeenCalled();
    input.remove();
  });

  it('modifier combinations other than Ctrl+K are ignored', () => {
    mount();
    key('g', 'KeyG', { ctrlKey: true });
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
  });

  it('"/" focuses and selects the page filter when there is one', () => {
    mount();
    const filter = document.createElement('input');
    filter.setAttribute('data-page-filter', '');
    document.body.append(filter);
    const select = vi.spyOn(filter, 'select');
    key('/', 'Slash');
    expect(filter).toHaveFocus();
    expect(select).toHaveBeenCalled();
    filter.remove();
  });

  it('"/" does nothing when the page has no filter', () => {
    mount();
    key('/', 'Slash');
    expect(openHelp).not.toHaveBeenCalled();
  });

  it('a repeat key or a shifted letter does not start a sequence', () => {
    mount();
    key('g', 'KeyG', { repeat: true });
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
    key('G', 'KeyG', { shiftKey: true });
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
  });

  it('a sequence prefix followed by a non-letter key cancels it', () => {
    mount();
    key('g', 'KeyG');
    key('1', 'Digit1');
    key('i', 'KeyI');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
  });

  it('removes its listener on unmount', () => {
    const { unmount } = mount();
    unmount();
    key('k', 'KeyK', { ctrlKey: true });
    expect(openPalette).not.toHaveBeenCalled();
  });

  it('exposes nothing but keyboard behaviour (hook renders without DOM output)', () => {
    const { result } = renderHook(() => useGlobalShortcuts({ openPalette, openHelp }), {
      wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter>,
    });
    expect(result.current).toBeUndefined();
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true });
    expect(openPalette).toHaveBeenCalled();
  });
});
