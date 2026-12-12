import type { Schemas } from '../../api/client';

// TODO(Task 14): `turn` comes with the generated type once PendingActionOut carries it (R36).
export type PendingAction = Schemas['PendingActionOut'] & { turn?: number };
export type ConversationSummary = Schemas['ConversationOut'];
export type ConversationDetail = Schemas['ConversationDetailOut'];
export type ChatMessage = Schemas['ChatMessageOut'];
export type PageContext = Schemas['PageContext'];

// TODO(Task 14): switch to generated types once POST .../conversations/{id}/actions is in the OpenAPI snapshot.
export type Decision = { tool_call_id: string; approved: boolean };
// TODO(Task 14): switch to generated types
export type DecisionsIn = { turn: number; decisions: Decision[] };

/** One tool call shown while a turn runs. */
export type Step = { tool: string; label_he: string; status: 'running' | 'ok' | 'failed' };
