import { describe, expect, it } from 'vitest';
import { mergeWatchlistGroups } from './watchlistMerge';

describe('mergeWatchlistGroups', () => {
  it('keeps locally added codes when remote is older', () => {
    const local = [
      {
        id: 'default',
        name: '默认',
        codes: ['sh600519', 'sz603608'],
        itemMeta: {
          sz603608: { addedAt: 2000, reason: '刚加', addedPrice: 10 },
        },
        createdAt: 1,
        updatedAt: 2000,
      },
    ];
    const remote = [
      {
        id: 'default',
        name: '默认',
        codes: ['sh600519'],
        itemMeta: {
          sh600519: { addedAt: 1000, reason: '旧', addedPrice: 20 },
        },
        createdAt: 1,
        updatedAt: 1000,
      },
    ];
    const merged = mergeWatchlistGroups(local, remote);
    expect(merged).toHaveLength(1);
    expect(merged[0].codes).toEqual(['sh600519', 'sz603608']);
    expect(merged[0].itemMeta?.sz603608?.reason).toBe('刚加');
  });

  it('keeps remote-only codes as well (union)', () => {
    const local = [
      {
        id: 'default',
        name: '默认',
        codes: ['sh600519'],
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const remote = [
      {
        id: 'default',
        name: '默认',
        codes: ['sz000001'],
        createdAt: 1,
        updatedAt: 2,
      },
    ];
    const merged = mergeWatchlistGroups(local, remote);
    expect(merged[0].codes).toEqual(['sz000001', 'sh600519']);
  });
});
