import { describe, expect, it } from 'vitest';
import { CAPABILITY } from '@/lib/labels';
import { capabilityGroups } from './capability-groups';

describe('capabilityGroups', () => {
  it('covers every capability exactly once', () => {
    const all = capabilityGroups().flatMap((g) => g.caps);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(Object.keys(CAPABILITY).length);
  });
});
