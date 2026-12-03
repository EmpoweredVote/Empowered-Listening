import { describe, it, expect } from 'vitest';
import { LD_SEGMENTS } from './segments';

describe('LD_SEGMENTS prep ownership', () => {
  it('prep belongs to whoever drives the coming segment', () => {
    expect(LD_SEGMENTS.map(s => s.prepOwnerRole)).toEqual([
      null, 'negative', 'negative', 'affirmative', 'affirmative', 'negative', 'affirmative',
    ]);
  });

  it('each side gets three prep windows', () => {
    const owners = LD_SEGMENTS.map(s => s.prepOwnerRole);
    expect(owners.filter(r => r === 'affirmative')).toHaveLength(3);
    expect(owners.filter(r => r === 'negative')).toHaveLength(3);
  });
});
