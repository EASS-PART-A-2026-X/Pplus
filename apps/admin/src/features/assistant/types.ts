import type { Schemas } from '../../api/client';

export type PendingAction = Schemas['PendingActionOut'];
export type ConversationSummary = Schemas['ConversationOut'];
export type ConversationDetail = Schemas['ConversationDetailOut'];
export type ChatMessage = Schemas['ChatMessageOut'];
export type PageContext = Schemas['PageContext'];

export type Feedback = Schemas['FeedbackOut'];
export type FeedbackRating = Feedback['rating'];

export type Decision = Schemas['DecisionIn'];
export type DecisionsIn = Schemas['DecisionsIn'];

/** One tool call shown while a turn runs. */
export type Step = { tool: string; label_he: string; status: 'running' | 'ok' | 'failed' };
