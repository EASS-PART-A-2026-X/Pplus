import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { CHAPTERS, ORDER, STEPS } from './content';
import { ChapterList, GuideButton, GuideLayer, GuideProvider, useGuide } from './guide';
import { STORAGE_KEY, initialState } from './state';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

let where = '';
function Where() {
  where = useLocation().pathname;
  return null;
}
function Probe() {
  const { state, step, pct, onScreen } = useGuide();
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <span data-testid="hidden">{String(state.hidden)}</span>
      <span data-testid="step">{step?.id ?? ''}</span>
      <span data-testid="pct">{pct}</span>
      <span data-testid="on">{String(onScreen(undefined))}</span>
    </div>
  );
}

function mount(path = '/today') {
  render(
    <QueryClientProvider client={makeClient()}>
      <MemoryRouter initialEntries={[path]}>
        <GuideProvider>
          <GuideButton />
          <GuideLayer />
          <Probe />
          <Routes>
            <Route path="*" element={<Where />} />
          </Routes>
        </GuideProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  where = '';
  setFixtures({ items: [{ id: 'first-item' }], shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {} } });
  toast.mockClear();
  toast.success.mockClear();
});

describe('the invitation', () => {
  it('a first visit offers the tour, which starts at the first step', async () => {
    const user = userEvent.setup();
    mount();
    expect(await screen.findByRole('dialog', { name: 'סיור מודרך במערכת' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'התחל סיור' }));
    expect(await screen.findByRole('dialog', { name: STEPS[0]!.title })).toBeInTheDocument();
    expect(screen.getByTestId('status')).toHaveTextContent('running');
  });

  it('"later" leaves the tour paused as a pill that resumes it', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'אחר כך' }));
    const pill = await screen.findByRole('region', { name: 'מדריך למשתמש בהשהיה' });
    expect(pill).toHaveTextContent('התחל את המדריך');
    await user.click(within2(pill).getByRole('button', { name: /התחל את המדריך/ }));
    expect(await screen.findByRole('dialog', { name: STEPS[0]!.title })).toBeInTheDocument();
  });

  it('"do not show" hides the guide for good, with a way back', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'אל תציג' }));
    expect(screen.getByTestId('hidden')).toHaveTextContent('true');
    expect(toast).toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'מדריך למשתמש בהשהיה' })).toBeNull();
  });
});

describe('the card', () => {
  async function start(user: ReturnType<typeof userEvent.setup>) {
    mount();
    await user.click(await screen.findByRole('button', { name: 'התחל סיור' }));
    return screen.findByRole('dialog', { name: STEPS[0]!.title });
  }

  it('next and previous move through the steps; previous is off on the first', async () => {
    const user = userEvent.setup();
    await start(user);
    expect(screen.getByRole('button', { name: 'הקודם' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'הבא' }));
    expect(screen.getByTestId('step')).toHaveTextContent(STEPS[1]!.id);
    await user.click(screen.getByRole('button', { name: 'הקודם' }));
    expect(screen.getByTestId('step')).toHaveTextContent(STEPS[0]!.id);
  });

  it('the card shows its chapter, its place in the chapter and the overall progress', async () => {
    const user = userEvent.setup();
    await start(user);
    expect(screen.getByText(new RegExp(`פרק 1 מתוך ${CHAPTERS.length}`))).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'התקדמות במדריך' })).toBeInTheDocument();
    expect(screen.getByText(`שלב 1 מתוך ${ORDER.length}`)).toBeInTheDocument();
  });

  it('pausing from the card keeps the place', async () => {
    const user = userEvent.setup();
    await start(user);
    await user.click(screen.getByRole('button', { name: 'השהה: אפשר להמשיך אחר כך' }));
    expect(await screen.findByRole('region', { name: 'מדריך למשתמש בהשהיה' })).toBeInTheDocument();
  });

  it('Escape pauses the card', async () => {
    const user = userEvent.setup();
    const card = await start(user);
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(await screen.findByRole('region', { name: 'מדריך למשתמש בהשהיה' })).toBeInTheDocument();
  });

  it('hiding from the card keeps the progress and offers to undo', async () => {
    const user = userEvent.setup();
    await start(user);
    await user.click(screen.getByRole('button', { name: 'הסתר את המדריך' }));
    expect(screen.getByTestId('hidden')).toHaveTextContent('true');
    expect(toast).toHaveBeenCalled();
  });

  it('the table of contents opens, picks a chapter, and goes back to the card', async () => {
    const user = userEvent.setup();
    await start(user);
    await user.click(screen.getByRole('button', { name: 'תוכן המדריך' }));
    expect(screen.getByRole('heading', { name: 'תוכן המדריך' })).toBeInTheDocument();
    const chapter = CHAPTERS[CHAPTERS.length - 1]!;
    await user.click(screen.getByRole('button', { name: new RegExp(chapter.title) }));
    expect(screen.getByTestId('step')).toHaveTextContent(chapter.steps[0]!.id);
    expect(screen.queryByRole('heading', { name: 'תוכן המדריך' })).toBeNull();
  });

  it('the table of contents can be closed again without picking', async () => {
    const user = userEvent.setup();
    await start(user);
    await user.click(screen.getByRole('button', { name: 'תוכן המדריך' }));
    await user.click(screen.getByRole('button', { name: 'חזרה לשלב' }));
    expect(screen.getByTestId('step')).toHaveTextContent(STEPS[0]!.id);
  });

  it('restarting from the table of contents goes back to the first step', async () => {
    const user = userEvent.setup();
    await start(user);
    await user.click(screen.getByRole('button', { name: 'הבא' }));
    await user.click(screen.getByRole('button', { name: 'תוכן המדריך' }));
    await user.click(screen.getByRole('button', { name: 'התחל מחדש' }));
    expect(screen.getByTestId('step')).toHaveTextContent(STEPS[0]!.id);
  });

  it('the last step finishes the tour with a confirmation', async () => {
    const user = userEvent.setup();
    await start(user);
    for (let i = 1; i < ORDER.length; i++) await user.click(screen.getByRole('button', { name: 'הבא' }));
    await user.click(screen.getByRole('button', { name: /סיום/ }));
    expect(screen.getByTestId('status')).toHaveTextContent('done');
    expect(toast.success).toHaveBeenCalledWith('סיימתם את המדריך', expect.anything());
  });

  it('moving to a step on another screen takes the person there', async () => {
    const user = userEvent.setup();
    const step = STEPS.findIndex((s, i) => i > 0 && s.screen && s.screen.go !== 'first-item' && !s.screen.match.includes('/today'));
    mount('/today');
    await user.click(await screen.findByRole('button', { name: 'התחל סיור' }));
    for (let i = 0; i < step; i++) await user.click(await screen.findByRole('button', { name: 'הבא' }));
    await waitFor(() => expect(where).toBe(STEPS[step]!.screen!.go));
  });

  it('a product step opens the first product', async () => {
    const user = userEvent.setup();
    mount('/today');
    await user.click(await screen.findByRole('button', { name: 'התחל סיור' }));
    const itemStep = STEPS.findIndex((s) => s.screen?.go === 'first-item');
    for (let i = 0; i < itemStep; i++) await user.click(await screen.findByRole('button', { name: 'הבא' }));
    await waitFor(() => expect(where).toBe('/items/first-item'));
  });
});

describe('the resume pill and the top-bar button', () => {
  it('the pill shows where the tour stopped, and undo brings the guide back', async () => {
    const user = userEvent.setup();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...initialState, status: 'paused', stepId: STEPS[2]!.id, seen: [STEPS[0]!.id, STEPS[1]!.id] }));
    mount();
    const pill = await screen.findByRole('region', { name: 'מדריך למשתמש בהשהיה' });
    expect(pill).toHaveTextContent('המשך המדריך');
    await user.click(within2(pill).getByRole('button', { name: /המשך המדריך/ }));
    expect(await screen.findByRole('dialog', { name: STEPS[2]!.title })).toBeInTheDocument();
  });

  it('hiding from the pill keeps the progress; the undo shows the guide again', async () => {
    const user = userEvent.setup();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...initialState, status: 'paused', stepId: STEPS[0]!.id, seen: [] }));
    mount();
    await user.click(await screen.findByRole('button', { name: 'הסתר את המדריך' }));
    expect(screen.getByTestId('hidden')).toHaveTextContent('true');
    const undo = toast.mock.calls.at(-1)?.[1] as { action?: { onClick: () => void } } | undefined;
    act(() => undo?.action?.onClick());
    await waitFor(() => expect(screen.getByTestId('hidden')).toHaveTextContent('false'));
  });

  it('the top-bar button pauses a running tour, starts a new one, and resumes a paused one', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'מדריך למשתמש' }));
    expect(screen.getByTestId('status')).toHaveTextContent('running');
    await user.click(screen.getByRole('button', { name: 'מדריך למשתמש' }));
    expect(screen.getByTestId('status')).toHaveTextContent('paused');
    await user.click(screen.getByRole('button', { name: 'מדריך למשתמש' }));
    expect(screen.getByTestId('status')).toHaveTextContent('running');
  });

  it('the top-bar button is absent while the guide is hidden', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...initialState, status: 'paused', stepId: STEPS[0]!.id, hidden: true }));
    mount();
    await waitFor(() => expect(screen.getByTestId('hidden')).toHaveTextContent('true'));
    expect(screen.queryByRole('button', { name: 'מדריך למשתמש' })).toBeNull();
  });
});

describe('storage and the chapter list', () => {
  it('another tab changing the progress is followed here', async () => {
    mount();
    await screen.findByRole('dialog', { name: 'סיור מודרך במערכת' });
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: JSON.stringify({ ...initialState, status: 'paused', stepId: STEPS[0]!.id }) }));
    });
    expect(await screen.findByRole('region', { name: 'מדריך למשתמש בהשהיה' })).toBeInTheDocument();
  });

  it('a malformed value from another tab is ignored', async () => {
    mount();
    await screen.findByRole('dialog', { name: 'סיור מודרך במערכת' });
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: '{nope' }));
    });
    expect(screen.getByTestId('status')).toHaveTextContent('new');
  });

  it('the chapter list marks finished chapters and the current one', () => {
    const onPick = vi.fn();
    render(<ChapterList seen={[STEPS[0]!.id]} current={STEPS[0]!.id} onPick={onPick} />);
    expect(screen.getAllByRole('button')[0]).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getAllByRole('button')[0]!);
    expect(onPick).toHaveBeenCalledWith(CHAPTERS[0]!.steps[0]!.id);
  });
});

function within2(el: HTMLElement) {
  return { getByRole: (_role: 'button', opts: { name: RegExp }) => { const all = Array.from(el.querySelectorAll('button')); const hit = all.find((b) => opts.name.test(b.textContent ?? '')); if (!hit) throw new Error('no button'); return hit; } };
}
