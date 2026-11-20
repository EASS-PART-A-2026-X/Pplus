/*
 * The user guide's progress: pure state and transitions, plus per-device persistence.
 * Kept free of React so the rules (pause keeps the place, hide keeps the progress) are unit-tested
 * in e2e/unit/guide.spec.ts.
 */

/**
 * `new`     — never started; a first-visit invitation is offered (unless hidden).
 * `running` — the guide card is open on `stepId`.
 * `paused`  — closed, place kept; a "continue" pill offers to pick up at `stepId`.
 * `done`    — finished; reopened from the top bar or Settings → מדריך.
 */
export type GuideStatus = 'new' | 'running' | 'paused' | 'done';

export type GuideState = {
  v: 1;
  status: GuideStatus;
  /** Hidden: no invitation, no pill, no top-bar button. Progress is kept; Settings shows it again. */
  hidden: boolean;
  stepId: string | null;
  /** Step ids the person has seen, for per-chapter ticks. */
  seen: string[];
};

export type GuideAction =
  | { type: 'start'; stepId?: string }
  | { type: 'goto'; stepId: string }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'finish' }
  | { type: 'hide' }
  | { type: 'show' }
  | { type: 'reset' }
  | { type: 'load'; state: GuideState };

export const STORAGE_KEY = 'pplus.guide.v1';

export const initialState: GuideState = { v: 1, status: 'new', hidden: false, stepId: null, seen: [] };

function visit(s: GuideState, stepId: string): GuideState {
  return { ...s, status: 'running', stepId, seen: s.seen.includes(stepId) ? s.seen : [...s.seen, stepId] };
}

/** `order` is every step id in reading order; transitions never leave the guide on an unknown step. */
export function reduce(order: readonly string[], s: GuideState, a: GuideAction): GuideState {
  const first = order[0] ?? null;
  const at = s.stepId ? order.indexOf(s.stepId) : -1;
  switch (a.type) {
    case 'start': {
      const id = a.stepId && order.includes(a.stepId) ? a.stepId : first;
      return id ? visit({ ...s, hidden: false }, id) : s;
    }
    case 'goto':
      return order.includes(a.stepId) ? visit(s, a.stepId) : s;
    case 'next': {
      if (at < 0) return first ? visit(s, first) : s;
      const id = order[at + 1];
      return id ? visit(s, id) : { ...s, status: 'done' };
    }
    case 'prev': {
      const id = order[Math.max(0, at - 1)];
      return id ? visit(s, id) : s;
    }
    case 'pause':
      // Pausing an invitation means "later": keep it findable from the pill, at the first step.
      return { ...s, status: 'paused', stepId: s.stepId ?? first };
    case 'resume': {
      if (s.status === 'done' || at < 0) return first ? visit({ ...s, hidden: false }, first) : s;
      return visit({ ...s, hidden: false }, s.stepId!);
    }
    case 'finish':
      return { ...s, status: 'done' };
    case 'hide':
      // Hiding closes the card but keeps the place, so "show" + "continue" picks up where it stopped.
      return { ...s, hidden: true, status: s.status === 'running' ? 'paused' : s.status };
    case 'show':
      return { ...s, hidden: false };
    case 'reset':
      return { ...initialState, hidden: s.hidden };
    case 'load':
      return sanitize(order, a.state);
  }
}

/** Accepts anything from storage; returns a state whose step exists in `order`. */
export function sanitize(order: readonly string[], raw: unknown): GuideState {
  if (!raw || typeof raw !== 'object') return initialState;
  const r = raw as Partial<GuideState>;
  const statuses: GuideStatus[] = ['new', 'running', 'paused', 'done'];
  const status = statuses.includes(r.status as GuideStatus) ? (r.status as GuideStatus) : 'new';
  const known = typeof r.stepId === 'string' && order.includes(r.stepId);
  // A step removed in a later version of the guide: resume from the start rather than fail.
  const stepId = known ? (r.stepId as string) : status === 'new' ? null : (order[0] ?? null);
  const seen = Array.isArray(r.seen) ? r.seen.filter((x): x is string => typeof x === 'string' && order.includes(x)) : [];
  return { v: 1, status, hidden: r.hidden === true, stepId, seen };
}

export function readStored(order: readonly string[]): GuideState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? sanitize(order, JSON.parse(raw)) : initialState;
  } catch {
    return initialState;
  }
}

export function writeStored(s: GuideState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* per-device convenience only: the guide still works for this visit */
  }
}

/** 0–100, by steps seen. */
export function progress(order: readonly string[], s: GuideState) {
  if (!order.length) return 0;
  if (s.status === 'done') return 100;
  return Math.round((s.seen.length / order.length) * 100);
}
