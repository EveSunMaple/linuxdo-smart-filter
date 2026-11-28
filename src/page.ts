import type { PageInfo } from './types';

const HOME_ROUTES = ['latest', 'new', 'unseen', 'hot', 'top', 'read'];
const SITE_ORIGIN = 'https://linux.do';
const HOME_ROUTE_RE = new RegExp(`^/(${HOME_ROUTES.join('|')})(\\.json)?(/.*)?$`, 'i');

export interface CategoryRecord {
  id: number;
  name: string;
  slug: string;
  parentId: number | null;
}

export interface CategoryMap {
  byId: Map<number, CategoryRecord>;
  byName: Map<string, CategoryRecord[]>;
  childrenOf: Map<number, number[]>;
}

function periodOf(search: string): string | undefined {
  return (/[?&]period=([a-z]+)/i.exec(search) || [])[1]?.toLowerCase();
}

function keyFor(base: string, routeOrFilter: string, search: string): string {
  const period = routeOrFilter === 'top' ? periodOf(search) : undefined;
  return period ? `${base}:${period}` : base;
}

export function pageContext(href: string): PageInfo {
  try {
    const url = new URL(href, `${SITE_ORIGIN}/`);
    // 拦截层只处理本站请求；跨域 URL 即使路径形如 /latest.json 也不改写。
    if (url.origin !== SITE_ORIGIN) return { kind: 'other', key: 'other' };
    const catParam = /[?&]category=(\d+)/i.exec(url.search);
    if (catParam) {
      const id = parseInt(catParam[1], 10);
      const f = ((/[?&]order=([a-z]+)/i.exec(url.search) || [])[1] || 'latest').toLowerCase();
      const pg: PageInfo = { kind: 'category', categoryId: id, filter: f, key: '' };
      pg.key = keyFor(`cat:${id}:${f}`, f, url.search);
      return pg;
    }
    if (url.pathname === '/' || url.pathname === '') {
      const pg: PageInfo = { kind: 'home', route: 'latest', key: '' };
      pg.key = keyFor('home:latest', 'latest', url.search);
      return pg;
    }
    const hm = HOME_ROUTE_RE.exec(url.pathname);
    if (hm) {
      const route = hm[1].toLowerCase();
      const pg: PageInfo = { kind: 'home', route, key: '' };
      pg.key = keyFor(`home:${route}`, route, url.search);
      return pg;
    }
    const cm = /^\/c\/[^/]+(?:\/[^/]+)?\/(\d+)(?:\/l\/([a-z]+))?/i.exec(url.pathname);
    if (cm) {
      const id = parseInt(cm[1], 10);
      const f = (cm[2] || 'latest').toLowerCase();
      const pg: PageInfo = { kind: 'category', categoryId: id, filter: f, key: '' };
      pg.key = keyFor(`cat:${id}:${f}`, f, url.search);
      return pg;
    }
    return { kind: 'other', key: 'other' };
  } catch {
    return { kind: 'other', key: 'other' };
  }
}

export function isFilterablePage(pg: PageInfo): boolean {
  return pg.kind === 'home' || pg.kind === 'category';
}

export function buildCategoryMap(categories: unknown): CategoryMap | null {
  if (!Array.isArray(categories)) return null;
  const byId = new Map<number, CategoryRecord>();
  const byName = new Map<string, CategoryRecord[]>();
  const childrenOf = new Map<number, number[]>();
  for (const c of categories as Array<Record<string, unknown>>) {
    if (!c || typeof c.id !== 'number' || typeof c.name !== 'string') continue;
    const rec: CategoryRecord = {
      id: c.id,
      name: c.name,
      slug: typeof c.slug === 'string' ? c.slug : '',
      parentId: typeof c.parent_category_id === 'number' ? c.parent_category_id : null,
    };
    byId.set(rec.id, rec);
    if (!byName.has(rec.name)) byName.set(rec.name, []);
    byName.get(rec.name)?.push(rec);
  }
  for (const rec of byId.values()) {
    if (rec.parentId == null) continue;
    if (!childrenOf.has(rec.parentId)) childrenOf.set(rec.parentId, []);
    childrenOf.get(rec.parentId)?.push(rec.id);
  }
  if (!byId.size) return null;
  return { byId, byName, childrenOf };
}

/** 把板块 id 展开为「自身 + 所有后代」，避免无限递归。 */
export function expandCategoryIds(ids: number[], map: CategoryMap | null): Set<number> {
  const out = new Set<number>();
  if (!map) {
    for (const id of ids) out.add(id);
    return out;
  }
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const child of map.childrenOf.get(id) || []) stack.push(child);
  }
  return out;
}

export function resolveCategoryNames(
  names: string[],
  map: CategoryMap | null,
): { ids: Set<number>; missing: string[] } {
  const ids = new Set<number>();
  const missing: string[] = [];
  if (!map) return { ids, missing: [...names] };
  for (const name of names) {
    const cands = map.byName.get(name);
    if (!cands?.length) {
      missing.push(name);
      continue;
    }
    const root = cands.find((c) => c.parentId === null) || cands[0];
    for (const id of expandCategoryIds([root.id], map)) ids.add(id);
  }
  return { ids, missing };
}

export function categoryNameOf(map: CategoryMap | null, id: number): string {
  const rec = map?.byId.get(id);
  return rec ? rec.name : `#${id}`;
}

export function categoryHref(map: CategoryMap | null, id: number): string {
  const rec = map?.byId.get(id);
  if (!rec) return '#';
  const parts = [rec.slug || 'category'];
  let cur = rec;
  const seen = new Set<number>([rec.id]);
  while (cur.parentId != null && !seen.has(cur.parentId)) {
    const parent = map?.byId.get(cur.parentId);
    if (!parent) break;
    seen.add(parent.id);
    parts.unshift(parent.slug || 'category');
    cur = parent;
  }
  return `/c/${parts.join('/')}/${rec.id}`;
}
