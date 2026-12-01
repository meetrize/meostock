import type { AddToWatchlistOptions, AlertRule, WatchlistGroup } from '@/types';
import {
  WATCHLIST_STORAGE_KEYS,
  addAlertRule,
  addToWatchlist,
  batchAddToWatchlist,
  batchRemoveFromWatchlist,
  createWatchlistGroup,
  deleteAlertRule,
  deleteWatchlistGroup,
  fillWatchlistAddedPrice,
  getAlertRules,
  getWatchlistGroups,
  markAlertRulesTriggered,
  moveWatchlistCode,
  moveWatchlistCodesToGroup,
  removeFromWatchlist,
  renameWatchlistGroup,
  updateWatchlistItemReason,
} from './storage';

export interface WatchlistState {
  groups: WatchlistGroup[];
  alerts: AlertRule[];
}

let state: WatchlistState | null = null;
const listeners = new Set<() => void>();

function readState(): WatchlistState {
  return { groups: getWatchlistGroups(), alerts: getAlertRules() };
}

function reload(): void {
  state = readState();
  listeners.forEach((listener) => listener());
}

function handleStorage(event: StorageEvent): void {
  if (event.key === null || WATCHLIST_STORAGE_KEYS.includes(event.key)) {
    reload();
  }
}

function mutate<T>(action: () => T): T {
  const result = action();
  reload();
  return result;
}

export const watchlistStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1) {
      state = readState();
      window.addEventListener('storage', handleStorage);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        window.removeEventListener('storage', handleStorage);
      }
    };
  },
  getSnapshot(): WatchlistState {
    state ??= readState();
    return state;
  },
};

export function selectAllCodes(snapshot: WatchlistState): string[] {
  return Array.from(new Set(snapshot.groups.flatMap((group) => group.codes)));
}

export const watchlistActions = {
  /** 外部写入 localStorage（如云端拉取）后强制重读 */
  reloadFromStorage: () => reload(),
  add: (
    code: string,
    options?: AddToWatchlistOptions & { groupId?: string }
  ) => mutate(() => addToWatchlist(code, options?.groupId ?? 'default', options)),
  remove: (code: string, groupId?: string) => mutate(() => removeFromWatchlist(code, groupId)),
  batchAdd: (
    codes: string[],
    options?: AddToWatchlistOptions & {
      groupId?: string;
      prices?: Record<string, number | null | undefined>;
    }
  ) =>
    mutate(() =>
      batchAddToWatchlist(codes, options?.groupId ?? 'default', options)
    ),
  batchRemove: (codes: string[], groupId: string) =>
    mutate(() => batchRemoveFromWatchlist(codes, groupId)),
  move: (groupId: string, code: string, beforeCode: string | null) =>
    mutate(() => moveWatchlistCode(groupId, code, beforeCode)),
  moveToGroup: (codes: string[], fromGroupId: string, toGroupId: string) =>
    mutate(() => moveWatchlistCodesToGroup(codes, fromGroupId, toGroupId)),
  updateReason: (code: string, reason: string, groupId?: string) =>
    mutate(() => updateWatchlistItemReason(code, reason, groupId)),
  fillAddedPrice: (
    updates: Array<{ code: string; price: number }>,
    groupId?: string
  ) => mutate(() => fillWatchlistAddedPrice(updates, groupId)),
  createGroup: (name: string) => mutate(() => createWatchlistGroup(name)),
  deleteGroup: (groupId: string) => mutate(() => deleteWatchlistGroup(groupId)),
  renameGroup: (groupId: string, name: string) => mutate(() => renameWatchlistGroup(groupId, name)),
  addAlert: (rule: Omit<AlertRule, 'id' | 'createdAt'>) => mutate(() => addAlertRule(rule)),
  deleteAlert: (ruleId: string) => mutate(() => deleteAlertRule(ruleId)),
  markAlertsTriggered: (ruleIds: string[], triggeredAt: number) =>
    mutate(() => markAlertRulesTriggered(ruleIds, triggeredAt)),
};
