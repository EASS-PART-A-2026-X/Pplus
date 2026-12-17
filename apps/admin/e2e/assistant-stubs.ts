import type { Page, Route } from '@playwright/test';
import { ID } from './fixtures';
import type { MockApi } from './mock/server';

/**
 * Stubs the assistant's endpoints (the generic API mock does not know them). One conversation; the
 * first message answers with a progress step and one approval card, the decision applies it and
 * streams `done`. `actions` records every body POSTed to /actions, `messages` every one to /messages.
 */
export async function stubAssistant(page: Page, api: MockApi, opts: { cards?: number } = {}) {
  const cardsN = opts.cards ?? 1;
  const state = {
    created: false,
    messages: [] as { role: string; text: string; at: string }[],
    pending: [] as unknown[],
    actions: [] as { turn: number; decisions: { tool_call_id: string; approved: boolean }[] }[],
    sent: [] as { text: string; page?: { route: string; entity?: string; entity_id?: string } }[],
  };
  const conv = { id: 'conv-1', title: null, created_at: '2026-12-12T08:00:00Z' };
  const now = () => new Date().toISOString();
  const card = (i: number, status = 'pending') => ({
    id: `act-${i}`,
    tool_call_id: `call-${i}`,
    tool: 'adjust_stock',
    preview: {
      title_he: cardsN > 1 ? `התאמת מלאי ${i}` : 'התאמת מלאי: שקית אשפה 75×90 ס״מ',
      title_en: 'Adjust stock',
      lines: [{ label_he: 'מלאי בקרטונים', before: '30', after: '28' }],
      confirm_label_he: cardsN > 1 ? `אשר התאמה ${i}` : 'אשר התאמה',
    },
    invalidates: ['stock'],
    status,
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    turn: 1,
  });
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const sse = (route: Route, frames: [string, unknown][]) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''),
    });

  await page.route(
    (url) => url.pathname.startsWith('/api/v1/assistant/'),
    async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace('/api/v1/assistant', '');
      const m = req.method();
      if (path === '/conversations' && m === 'GET') return json(route, state.created ? [conv] : []);
      if (path === '/conversations' && m === 'POST') {
        state.created = true;
        return json(route, conv, 201);
      }
      if (path === '/conversations/conv-1' && m === 'GET')
        // Like the backend: only open cards (`pending`, `executing`) are listed; settled ones are gone.
        return json(route, {
          ...conv,
          messages: state.messages,
          pending: state.pending.filter((p) => ['pending', 'executing'].includes((p as { status: string }).status)),
          mode: 'real',
        });
      if (path === '/conversations/conv-1/messages' && m === 'POST') {
        const body = req.postDataJSON();
        state.sent.push(body);
        state.messages.push({ role: 'user', text: body.text, at: now() }, { role: 'assistant', text: 'הכנתי את ההתאמה, מחכה לאישור.', at: now() });
        state.pending = Array.from({ length: cardsN }, (_, i) => card(i + 1));
        return sse(route, [
          ['tool_start', { tool: 'search_items', label_he: 'מחפש את הפריט' }],
          ['tool_end', { tool: 'search_items', ok: true }],
          ['approval_required', { actions: state.pending }],
        ]);
      }
      if (path === '/conversations/conv-1/actions' && m === 'POST') {
        const body = req.postDataJSON();
        state.actions.push(body);
        const approved = body.decisions.some((d: { approved: boolean }) => d.approved);
        if (approved) api.db.items.find((i) => i.id === ID.bag7590)!.on_hand = 7000; // 28 cartons of 250
        state.pending = state.pending.map((p) => ({ ...(p as object), status: 'completed' }));
        state.messages.push({ role: 'assistant', text: 'בוצע.', at: now() });
        return sse(route, [['done', { text: 'בוצע.', invalidates: ['stock'] }]]);
      }
      return route.fulfill({ status: 501, body: `unstubbed ${m} ${path}` });
    },
  );
  return state;
}
