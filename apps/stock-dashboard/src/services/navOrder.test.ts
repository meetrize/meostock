import { describe, expect, it } from 'vitest';
import { reorderNavPaths, resolveNavOrder } from './navOrder';

describe('navOrder', () => {
  it('keeps saved order and appends new defaults', () => {
    const defaults = ['/', '/quotes', '/watchlist', '/agent'];
    const saved = ['/watchlist', '/', '/quotes'];
    expect(resolveNavOrder(defaults, saved)).toEqual([
      '/watchlist',
      '/',
      '/quotes',
      '/agent',
    ]);
  });

  it('drops unknown saved paths', () => {
    const defaults = ['/', '/quotes'];
    expect(resolveNavOrder(defaults, ['/gone', '/quotes', '/'])).toEqual([
      '/quotes',
      '/',
    ]);
  });

  it('reorders by path', () => {
    expect(reorderNavPaths(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
  });
});
