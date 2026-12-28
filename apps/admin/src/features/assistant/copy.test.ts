import { describe, expect, it } from 'vitest';
import { errorText, RETRYABLE } from './copy';

describe('assistant error copy', () => {
  it('has Hebrew text for the capacity and pin errors', () => {
    expect(errorText('assistant.busy')).toContain('עסוק');
    expect(errorText('assistant.model_mismatch')).toContain('מושבת');
  });

  it('lets the user retry a busy answer but not a model mismatch', () => {
    expect(RETRYABLE.has('assistant.busy')).toBe(true);
    expect(RETRYABLE.has('assistant.model_mismatch')).toBe(false);
  });
});
