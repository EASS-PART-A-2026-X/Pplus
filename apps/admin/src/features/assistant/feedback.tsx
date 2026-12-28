import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton, Input } from '@/components/ui';
import { cx } from '@/lib/cx';
import {
  FEEDBACK_ADD_COMMENT,
  FEEDBACK_COMMENT,
  FEEDBACK_EDIT_COMMENT,
  FEEDBACK_FAILED,
  FEEDBACK_SAVED,
  FEEDBACK_GROUP,
  FEEDBACK_SAVE,
  THUMB_DOWN,
  THUMB_UP,
} from './copy';
import { useFeedback } from './hooks';
import type { ChatMessage, FeedbackRating } from './types';

const MAX_COMMENT = 500;

/**
 * Thumbs up/down under one assistant answer. A thumb saves at once; pressing the chosen one again takes the rating
 * back. Once rated, a short comment can be added. Everything is a real button: Tab, Enter and Space work.
 */
export function FeedbackBar({ conversationId, message }: { conversationId: string; message: ChatMessage }) {
  const { rate, clear } = useFeedback(conversationId);
  const messageId = message.id;
  const stored = message.feedback ?? null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(stored?.comment ?? '');
  if (!messageId) return null;

  const pending = rate.isPending || clear.isPending;
  const shown: FeedbackRating | undefined = rate.isPending ? rate.variables.rating : clear.isPending ? undefined : stored?.rating;
  const failed = rate.isError || clear.isError;

  const press = (rating: FeedbackRating) => {
    if (pending) return;
    if (shown === rating) {
      setEditing(false);
      clear.mutate(messageId);
    } else {
      rate.mutate({ messageId, rating, comment: stored?.comment ?? null });
    }
  };
  const save = () => {
    if (!shown || pending) return;
    rate.mutate({ messageId, rating: shown, comment: draft.trim() || null }, { onSuccess: () => setEditing(false) });
  };

  const thumb = (rating: FeedbackRating, label: string, Icon: typeof ThumbsUp) => (
    <IconButton
      label={label}
      size="s"
      aria-pressed={shown === rating}
      aria-disabled={pending || undefined}
      className={cx(shown === rating && 'bg-mist text-ink ring-1 ring-ink')}
      onClick={() => press(rating)}
    >
      <Icon className="size-4" aria-hidden />
    </IconButton>
  );

  return (
    <div className="mt-1 flex max-w-[88%] flex-col items-start gap-1.5" data-feedback={shown ?? 'none'}>
      <div role="group" aria-label={FEEDBACK_GROUP} className="flex items-center gap-0.5">
        {thumb('up', THUMB_UP, ThumbsUp)}
        {thumb('down', THUMB_DOWN, ThumbsDown)}
        {shown && !editing && (
          <Button size="s" variant="quiet" onClick={() => setEditing(true)}>
            {stored?.comment ? FEEDBACK_EDIT_COMMENT : FEEDBACK_ADD_COMMENT}
          </Button>
        )}
      </div>
      {shown && editing && (
        <form
          className="flex w-full items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Input
            aria-label={FEEDBACK_COMMENT}
            value={draft}
            maxLength={MAX_COMMENT}
            placeholder={FEEDBACK_COMMENT}
            className="min-w-0 flex-1"
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" size="s" disabled={pending}>
            {FEEDBACK_SAVE}
          </Button>
        </form>
      )}
      <p role="status" className="sr-only">
        {rate.isSuccess && !pending ? FEEDBACK_SAVED : ''}
      </p>
      {failed && (
        <p role="alert" className="text-[12.5px] text-danger">
          {FEEDBACK_FAILED}
        </p>
      )}
    </div>
  );
}
