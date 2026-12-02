/**
 * 侧栏主菜单顺序：本地持久化；登录后经 prefSync（ui.*）同步云端
 */

import { noteLocalWrite } from './prefSync';

export const NAV_ORDER_KEY = 'ui.sidebar.navOrder';

function readRaw(): string[] | null {
  try {
    const raw = localStorage.getItem(NAV_ORDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.map((p) => String(p || '').trim()).filter(Boolean);
  } catch {
    return null;
  }
}

/** 用默认顺序补齐新增项，并去掉已下线的 path */
export function resolveNavOrder(defaultPaths: string[], saved?: string[] | null): string[] {
  const known = new Set(defaultPaths);
  const ordered: string[] = [];
  const seen = new Set<string>();
  const source = saved ?? readRaw() ?? [];
  for (const path of source) {
    if (!known.has(path) || seen.has(path)) continue;
    ordered.push(path);
    seen.add(path);
  }
  for (const path of defaultPaths) {
    if (seen.has(path)) continue;
    ordered.push(path);
    seen.add(path);
  }
  return ordered;
}

export function loadNavOrder(defaultPaths: string[]): string[] {
  return resolveNavOrder(defaultPaths);
}

export function saveNavOrder(paths: string[]): void {
  try {
    localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(paths));
    noteLocalWrite(NAV_ORDER_KEY, paths);
  } catch {
    /* ignore */
  }
}

export function reorderNavPaths(paths: string[], fromPath: string, toPath: string): string[] {
  if (fromPath === toPath) return paths;
  const from = paths.indexOf(fromPath);
  const to = paths.indexOf(toPath);
  if (from < 0 || to < 0) return paths;
  const next = [...paths];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
