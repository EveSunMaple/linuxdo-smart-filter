import type { CompiledState } from './engine';
import { createDecideCtx, decide, pageHasActiveRule } from './engine';
import { interestRuntimeActive, interestSortActive, loadInterestProfile, scoreTopic } from './interest';
import { buildCategoryMap, type CategoryMap, isFilterablePage, pageContext } from './page';
import { clearSeenJustNow, forgetSeen, type SeenState, seenFoldActive, seenRuntimeActive, seenStateFor } from './seen';
import { getDomTopic, topicRows } from './topic-dom';
import type { Config, FilteredEntry, PageInfo, Topic } from './types';
import { clearRowMarks, decorateRow } from './ui/interest-row';

const BUCKET_MAX = 1000;
const TOPIC_CACHE_MAX = 4000;

export interface Host {
  getConfig(): Config;
  getState(): CompiledState;
  getCatMap(): CategoryMap | null;
  setCatMap(map: CategoryMap): void;
  onCatMapReady(): void;
  onBucketChange(): void;
  onPageChange(): void;
  log(...args: unknown[]): void;
}

interface Bucket {
  map: Map<number, FilteredEntry>;
  order: number[];
}

const buckets = new Map<string, Bucket>();
const pageHighlights = new Map<string, Map<number, string>>();
/** 拦截到的主题数据（含预载里的准确回复数），供 DOM 兜底判定复用。 */
const topicCache = new Map<number, Topic>();
/** 当前列表里被刷过、且未命中过滤 / 保护高亮的主题，供抽屉展示。 */
export interface SeenPageEntry {
  topic: Topic;
  state: SeenState;
}
const seenPage = new Map<string, Map<number, SeenPageEntry>>();
let seenSig = '';
let currentPage: PageInfo = pageContext(location.href);
let host: Host | null = null;
let nativeFetch: typeof fetch | null = null;
let preloadDone = false;
let preloadObserver: MutationObserver | null = null;
let domRaf = 0;

function bucketFor(key: string): Bucket {
  let b = buckets.get(key);
  if (!b) {
    b = { map: new Map(), order: [] };
    buckets.set(key, b);
  }
  return b;
}

function rememberTopic(topic: Topic): void {
  if (!topic || typeof topic.id !== 'number' || !Number.isFinite(topic.id)) return;
  topicCache.delete(topic.id);
  topicCache.set(topic.id, topic);
  if (topicCache.size > TOPIC_CACHE_MAX) {
    const first = topicCache.keys().next().value;
    if (typeof first === 'number') topicCache.delete(first);
  }
}

function topicForRow(row: HTMLElement, id: number): Topic | null {
  return topicCache.get(id) ?? getDomTopic(row);
}

function addToBucket(key: string, entry: FilteredEntry): boolean {
  const b = bucketFor(key);
  if (b.map.has(entry.topic.id)) return false;
  b.map.set(entry.topic.id, entry);
  b.order.push(entry.topic.id);
  while (b.order.length > BUCKET_MAX) {
    const old = b.order.shift()!;
    b.map.delete(old);
  }
  return true;
}

export function currentFilteredEntries(): FilteredEntry[] {
  const b = buckets.get(currentPage.key);
  if (!b) return [];
  const out: FilteredEntry[] = [];
  for (const id of b.order) {
    const e = b.map.get(id);
    if (e) out.push(e);
  }
  return out;
}

export function filteredCount(): number {
  return buckets.get(currentPage.key)?.map.size ?? 0;
}

export function currentSeenEntries(): SeenPageEntry[] {
  const m = seenPage.get(currentPage.key);
  return m ? Array.from(m.values()) : [];
}

export function foldedSeenCount(): number {
  return currentSeenEntries().filter((e) => e.state.fold).length;
}

/** 抽屉里的「恢复显示」：移除刷过记录并让行重新出现。 */
export function forgetSeenTopic(id: number): void {
  forgetSeen(id);
  seenPage.get(currentPage.key)?.delete(id);
  seenSig = '';
  window.dispatchEvent(new Event('ldf:seen'));
  scheduleDomPass();
}

function commitSeenPage(key: string, next: Map<number, SeenPageEntry>): void {
  const sig =
    `${key}|` +
    Array.from(next.values())
      .map((e) => `${e.topic.id}:${e.state.kind}:${e.state.newReplies}:${e.state.fold}`)
      .join(',');
  const isCurrent = key === currentPage.key;
  if (isCurrent && sig === seenSig) return;
  if (!seenPage.has(key) && seenPage.size >= 50) {
    const first = seenPage.keys().next().value;
    if (typeof first === 'string') seenPage.delete(first);
  }
  seenPage.set(key, next);
  if (!isCurrent) return;
  seenSig = sig;
  window.dispatchEvent(new Event('ldf:seen'));
}

export function getCurrentPage(): PageInfo {
  return currentPage;
}

function needsPayload(pg: PageInfo, cfg: Config): boolean {
  if (!host || !isFilterablePage(pg)) return false;
  return pageHasActiveRule(host.getState(), pg) || interestSortActive(cfg) || seenFoldActive(cfg);
}

export function syncCurrentPage(): void {
  const next = pageContext(location.href);
  // 只有真正换页时才重置“本页刚刷过”的临时保护；同页刷新不清。
  if (next.key !== currentPage.key) clearSeenJustNow();
  currentPage = next;
}

export function processTopicList(
  pg: PageInfo,
  obj: unknown,
): { kept: number; filtered: number; highlights: number } | null {
  if (!host) return null;
  const rec = obj as { topic_list?: { topics?: unknown[] } };
  const tl = rec.topic_list;
  if (!tl || !Array.isArray(tl.topics)) return null;
  const state = host.getState();
  const cfg = host.getConfig();
  const preview = cfg.filterMode === 'preview';
  const ctx = createDecideCtx(cfg.lexicons, cfg.exemptions);

  const highlights: Array<{ topic: Topic; color: string; rank: number }> = [];
  const body: Topic[] = [];
  const previewFiltered: Topic[] = [];
  let filtered = 0;

  for (const raw of tl.topics) {
    const topic = raw as Topic;
    if (!topic || typeof topic.id !== 'number') {
      body.push(topic);
      continue;
    }
    rememberTopic(topic);
    const d = decide(topic, state, pg, ctx);
    if (d.kind === 'filter') {
      addToBucket(pg.key, { topic, ruleName: d.rule.name, reason: d.reason });
      filtered++;
      // 预览模式保留主题，交由 DOM 层淡化标记；开启降噪后才真正移除。
      if (preview) previewFiltered.push(topic);
      if (cfg.debug) host.log('过滤', topic.title, '=>', d.rule.name, d.reason);
    } else if (d.kind === 'highlight') {
      highlights.push({ topic, color: d.color, rank: d.ruleIndex });
      if (cfg.debug) host.log('高亮', topic.title, '=>', d.rule.name, d.reason);
    } else {
      body.push(topic);
    }
  }

  if (interestSortActive(cfg) && body.length > 1) {
    const profile = loadInterestProfile();
    const map = host.getCatMap();
    const ranked = body
      .map((topic) => ({ topic, score: scoreTopic(topic, cfg.lexicons, profile, map).score }))
      .sort((a, b) => b.score - a.score);
    body.splice(0, body.length, ...ranked.map((x) => x.topic));
  }

  // 刷过的主题不删除，只排到正文最后；展开时仍在原列表里。
  const folded: Topic[] = [];
  if (seenFoldActive(cfg) && body.length) {
    const keep: Topic[] = [];
    for (const topic of body) {
      if (seenStateFor(topic).fold) folded.push(topic);
      else keep.push(topic);
    }
    body.splice(0, body.length, ...keep);
  }

  // 预载 / 接口数据比 DOM 更早、更全：先登记本批可见主题，DOM 行还没渲染
  // （例如 Horizon 主题）时，顶栏按钮和抽屉也能立即用。DOM 扫描结果随后会覆盖它。
  if (seenRuntimeActive(cfg)) {
    const prev = seenPage.get(pg.key);
    const next = prev ? new Map(prev) : new Map<number, SeenPageEntry>();
    for (const topic of [...body, ...folded]) {
      if (!topic || typeof topic.id !== 'number') continue;
      const st = seenStateFor(topic);
      if (st.kind !== 'new') next.set(topic.id, { topic, state: st });
    }
    commitSeenPage(pg.key, next);
  }

  highlights.sort((a, b) => a.rank - b.rank);
  if (highlights.length) {
    let hlMap = pageHighlights.get(pg.key);
    if (!hlMap) {
      hlMap = new Map();
      pageHighlights.set(pg.key, hlMap);
    }
    for (const h of highlights) hlMap.set(h.topic.id, h.color);
  }

  // 产品决定：保护高亮帖置顶展示，避免优质内容被噪声淹没（见 tests/samples.ts 断言）。
  // 预览中的命中主题放到最后，避免推荐排序把“即将隐藏”的帖子顶上来；
  // 刷过折叠的主题排在预览主题之前，展开后仍在列表末尾。
  tl.topics = [...highlights.map((h) => h.topic), ...body, ...folded, ...previewFiltered];

  if (filtered > 0) {
    host.onBucketChange();
    if (pg.key === currentPage.key) scheduleDomPass();
  }
  return { kept: body.length, filtered, highlights: highlights.length };
}

function looksLikeTopicList(text: string): boolean {
  return text.indexOf('"topic_list"') !== -1 && text.indexOf('"topics"') !== -1;
}

function scheduleDomPass(): void {
  if (domRaf) return;
  domRaf = requestAnimationFrame(() => {
    domRaf = 0;
    domPass();
  });
}

interface DomDecided {
  kind: 'keep' | 'filter' | 'highlight';
  color?: string;
}

const domDecided = new Map<string, Map<number, DomDecided>>();

function decidedFor(key: string): Map<number, DomDecided> {
  let m = domDecided.get(key);
  if (!m) {
    m = new Map();
    domDecided.set(key, m);
  }
  return m;
}

function hideRow(row: HTMLElement): void {
  if (row.dataset.ldfHidden) return;
  row.dataset.ldfHidden = '1';
  row.style.display = 'none';
}

function markPreviewRow(row: HTMLElement, reason: string): void {
  if (row.classList.contains('ldf-would-filter')) return;
  row.classList.add('ldf-would-filter');
  row.dataset.ldfWouldFilter = '1';
  row.title = reason ? `预览：开启降噪后将被过滤 · ${reason}` : '预览：开启降噪后将被过滤';
}

function paintRow(row: HTMLElement, color: string): void {
  if (!row.classList.contains('ldf-highlight')) row.classList.add('ldf-highlight');
  row.style.setProperty('--ldf-hl', color);
}

function domPass(): void {
  if (!host) return;
  const cfg = host.getConfig();
  if (!cfg.masterEnabled) return;
  const preview = cfg.filterMode === 'preview';
  const state = host.getState();
  const hasRules = pageHasActiveRule(state, currentPage);
  const interestOn = interestRuntimeActive(cfg);
  const seenOn = seenRuntimeActive(cfg);
  const hasRowMarks = Boolean(document.querySelector('.ldf-interest-wrap, .ldf-seen-chip, .ldf-folded'));
  if (!hasRules && !interestOn && !seenOn && !hasRowMarks) return;
  if (!isFilterablePage(currentPage)) return;
  const bucket = buckets.get(currentPage.key);
  const hlMap = pageHighlights.get(currentPage.key);
  const decided = decidedFor(currentPage.key);
  const ctx = createDecideCtx(cfg.lexicons, cfg.exemptions);
  const map = host.getCatMap();
  let bucketChanged = false;
  const nextSeen = new Map<number, SeenPageEntry>();

  const decorate = (row: HTMLElement, topic: Topic | null, allowFold = true): void => {
    if (!topic) {
      clearRowMarks(row);
      return;
    }
    decorateRow(row, topic, cfg, map, { allowFold });
  };

  const trackSeen = (topic: Topic | null): void => {
    if (!seenOn || !topic) return;
    const st = seenStateFor(topic);
    if (st.kind !== 'new') nextSeen.set(topic.id, { topic, state: st });
  };

  const rows = topicRows();
  for (const row of rows) {
    const id = parseInt(row.getAttribute('data-topic-id') || '', 10);
    if (!Number.isFinite(id)) continue;
    if (bucket?.map.has(id)) {
      const entry = bucket.map.get(id)!;
      if (preview) {
        markPreviewRow(row, `${entry.ruleName}${entry.reason ? ` · ${entry.reason}` : ''}`);
        decorate(row, entry.topic);
      } else {
        hideRow(row);
        clearRowMarks(row);
      }
      continue;
    }
    if (hlMap?.has(id)) {
      paintRow(row, hlMap.get(id)!);
      decorate(row, topicForRow(row, id), false);
      continue;
    }
    const known = decided.get(id);
    if (known) {
      if (known.kind === 'filter') {
        if (preview) {
          markPreviewRow(row, '');
          decorate(row, topicForRow(row, id));
        } else {
          hideRow(row);
          clearRowMarks(row);
        }
      } else if (known.kind === 'highlight') {
        paintRow(row, known.color || '#1ca551');
        decorate(row, topicForRow(row, id), false);
      } else {
        const topic = topicForRow(row, id);
        decorate(row, topic);
        trackSeen(topic);
      }
      continue;
    }

    const topic = topicForRow(row, id);
    if (!topic) {
      clearRowMarks(row);
      continue;
    }
    if (!hasRules) {
      decorate(row, topic);
      trackSeen(topic);
      continue;
    }
    const d = decide(topic, state, currentPage, ctx);
    if (d.kind === 'filter') {
      decided.set(id, { kind: 'filter' });
      addToBucket(currentPage.key, { topic, ruleName: d.rule.name, reason: d.reason });
      bucketChanged = true;
      if (preview) {
        markPreviewRow(row, `${d.rule.name}${d.reason ? ` · ${d.reason}` : ''}`);
        decorate(row, topic);
      } else {
        hideRow(row);
        clearRowMarks(row);
      }
      if (cfg.debug) host?.log('DOM兜底过滤', topic.title, '=>', d.rule.name, d.reason);
    } else if (d.kind === 'highlight') {
      decided.set(id, { kind: 'highlight', color: d.color });
      let m = pageHighlights.get(currentPage.key);
      if (!m) {
        m = new Map();
        pageHighlights.set(currentPage.key, m);
      }
      m.set(id, d.color);
      paintRow(row, d.color);
      decorate(row, topic, false);
    } else {
      decided.set(id, { kind: 'keep' });
      decorate(row, topic);
      trackSeen(topic);
    }
  }

  // 一行都没找到时不覆盖：接口层登记的列表在非标准主题（如 Horizon）里仍然可用。
  if (!seenOn) commitSeenPage(currentPage.key, new Map());
  else if (rows.length > 0) commitSeenPage(currentPage.key, nextSeen);
  if (bucketChanged) host.onBucketChange();
}

function applyCategoryMap(map: CategoryMap): void {
  if (!host) return;
  host.setCatMap(map);
  host.onCatMapReady();
  // 映射就绪前被判为 keep 的行需要重新判定，否则带板块条件的规则会一直失效。
  domDecided.clear();
  scheduleDomPass();
}

function rewritePreload(script: HTMLScriptElement): void {
  if (!host || preloadDone) return;
  const text = script.textContent;
  if (!text || text.indexOf('"topic_list"') === -1) return;
  try {
    const outer = JSON.parse(text) as Record<string, unknown>;
    const siteRaw = outer.site;
    if (siteRaw) {
      const site = typeof siteRaw === 'string' ? JSON.parse(siteRaw) : siteRaw;
      const map = buildCategoryMap((site as { categories?: unknown })?.categories);
      if (map) applyCategoryMap(map);
    }
    const pg = pageContext(location.href);
    currentPage = pg;
    if (needsPayload(pg, host.getConfig())) {
      const tlRaw = outer.topic_list;
      const tl = typeof tlRaw === 'string' ? JSON.parse(tlRaw) : tlRaw;
      const r = processTopicList(pg, { topic_list: tl });
      if (r && typeof tlRaw === 'string') outer.topic_list = JSON.stringify(tl);
      if (r) host.log('预载改写', pg.key, r);
    }
    script.textContent = JSON.stringify(outer);
    preloadDone = true;
    preloadObserver?.disconnect();
    preloadObserver = null;
  } catch (e) {
    host.log('预载改写失败', e);
  }
}

function hookPreload(): void {
  const existing = document.querySelector('script#data-preloaded');
  if (existing) rewritePreload(existing as HTMLScriptElement);
  if (preloadDone) return;
  preloadObserver = new MutationObserver((mutations) => {
    if (preloadDone) {
      preloadObserver?.disconnect();
      preloadObserver = null;
      return;
    }
    for (const m of mutations) {
      for (const node of Array.from(m.addedNodes)) {
        if (!(node instanceof Element)) continue;
        if (node.matches('script#data-preloaded')) rewritePreload(node as HTMLScriptElement);
        else {
          const s = node.querySelector('script#data-preloaded');
          if (s) rewritePreload(s as HTMLScriptElement);
        }
      }
    }
  });
  preloadObserver.observe(document.documentElement || document, { childList: true, subtree: true });
}

function copyResponseMeta(target: Response, source: Response): void {
  try {
    Object.defineProperty(target, 'url', { value: source.url, configurable: true });
    Object.defineProperty(target, 'redirected', { value: source.redirected, configurable: true });
    Object.defineProperty(target, 'type', { value: source.type, configurable: true });
  } catch {
    /* 个别环境不允许重定义只读属性，保底继续使用重建后的响应 */
  }
}

function hookFetch(): void {
  if (typeof nativeFetch !== 'function') return;
  const native = nativeFetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const pg = pageContext(url);
    if (!host || !needsPayload(pg, host.getConfig())) {
      return native.apply(this, [input, init] as Parameters<typeof fetch>);
    }
    return native.apply(this, [input, init] as Parameters<typeof fetch>).then((resp) => {
      const ct = resp.headers.get('content-type') || '';
      if (ct.indexOf('json') === -1) return resp;
      return resp
        .clone()
        .text()
        .then((text) => {
          if (!looksLikeTopicList(text)) return resp;
          try {
            const obj = JSON.parse(text);
            const r = processTopicList(pg, obj);
            if (!r) return resp;
            // Response.url 只读无法复制；重建响应时去掉与原始实体长度/编码相关的头，并补回元数据。
            const headers = new Headers(resp.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            const rebuilt = new Response(JSON.stringify(obj), {
              status: resp.status,
              statusText: resp.statusText,
              headers,
            });
            copyResponseMeta(rebuilt, resp);
            return rebuilt;
          } catch (e) {
            host?.log('fetch 过滤失败', e);
            return resp;
          }
        });
    });
  };
}

interface LdfXhr extends XMLHttpRequest {
  __ldfUrl?: string;
  __ldfCache?: string;
  __ldfPg?: PageInfo | null;
  __ldfResp?: unknown;
  __ldfHooked?: boolean;
}

function hookXHR(): void {
  const XHR = window.XMLHttpRequest;
  const open = XHR.prototype.open;
  const send = XHR.prototype.send;
  const descText = Object.getOwnPropertyDescriptor(XHR.prototype, 'responseText');
  const descResp = Object.getOwnPropertyDescriptor(XHR.prototype, 'response');
  if (!descText) return;

  const install = (xhr: LdfXhr): void => {
    if (xhr.__ldfHooked) return;
    xhr.__ldfHooked = true;
    try {
      Object.defineProperty(xhr, 'responseText', {
        configurable: true,
        get(): string {
          const orig = descText.get?.call(xhr) as string;
          const pg = xhr.__ldfPg;
          if (!pg || xhr.readyState !== 4) return orig;
          if (xhr.__ldfCache !== undefined) return xhr.__ldfCache;
          if (!looksLikeTopicList(orig)) {
            xhr.__ldfCache = orig;
            return orig;
          }
          try {
            const obj = JSON.parse(orig);
            const r = processTopicList(pg, obj);
            xhr.__ldfCache = r ? JSON.stringify(obj) : orig;
          } catch (e) {
            host?.log('XHR 过滤失败', e);
            xhr.__ldfCache = orig;
          }
          return xhr.__ldfCache ?? orig;
        },
      });
      if (descResp) {
        Object.defineProperty(xhr, 'response', {
          configurable: true,
          get(): unknown {
            if (xhr.responseType === '' || xhr.responseType === 'text') return xhr.responseText;
            const raw = descResp.get?.call(xhr);
            const pg = xhr.__ldfPg;
            if (!pg || xhr.readyState !== 4 || xhr.responseType !== 'json' || !raw || typeof raw !== 'object') {
              return raw;
            }
            if (xhr.__ldfResp !== undefined) return xhr.__ldfResp;
            try {
              processTopicList(pg, raw);
            } catch (e) {
              host?.log('XHR JSON 过滤失败', e);
            }
            // processTopicList 原地裁剪 topics；缓存同一个对象，避免重复判定。
            xhr.__ldfResp = raw;
            return raw;
          },
        });
      }
    } catch (e) {
      host?.log('XHR responseText 劫持失败', e);
    }
  };

  XHR.prototype.open = function (this: LdfXhr, method: string, url: string | URL, ...rest: unknown[]) {
    this.__ldfUrl = String(url);
    delete this.__ldfCache;
    delete this.__ldfResp;
    this.__ldfPg = null;
    return (open as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
  };

  XHR.prototype.send = function (this: LdfXhr, ...args: unknown[]) {
    const pg = pageContext(this.__ldfUrl || '');
    this.__ldfPg = host && needsPayload(pg, host.getConfig()) ? pg : null;
    // 在原生 send 之前装好 getter：页面在 readystatechange(4) 里读取也能拿到过滤结果。
    if (this.__ldfPg) install(this);
    return (send as (...args: unknown[]) => void).apply(this, args);
  };
}

function hookDom(): void {
  const observer = new MutationObserver(() => scheduleDomPass());
  const start = (): void => observer.observe(document.body, { childList: true, subtree: true });
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}

function hookHistory(): void {
  const notifyPageChange = (): void => {
    syncCurrentPage();
    host?.onPageChange();
    scheduleDomPass();
  };
  const wrap = (fn: History['pushState']): History['pushState'] =>
    function (this: History, ...args: Parameters<History['pushState']>) {
      const r = fn.apply(this, args);
      notifyPageChange();
      return r;
    };
  history.pushState = wrap(history.pushState);
  history.replaceState = wrap(history.replaceState);
  window.addEventListener('popstate', notifyPageChange);
}

async function ensureCatMapFallback(h: Host): Promise<void> {
  if (h.getCatMap()) return;
  try {
    const resp = await (nativeFetch || fetch)('/site.json', { headers: { Accept: 'application/json' } });
    const site = (await resp.json()) as { categories?: unknown };
    const map = buildCategoryMap(site?.categories);
    if (map) {
      applyCategoryMap(map);
      h.log('已从 /site.json 载入板块映射');
    }
  } catch (e) {
    h.log('拉取 /site.json 失败', e);
  }
}

export async function installInterceptors(h: Host): Promise<void> {
  host = h;
  nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  hookFetch();
  hookXHR();
  hookPreload();
  hookDom();
  hookHistory();
  window.addEventListener('ldf:refresh', scheduleDomPass);
  syncCurrentPage();
  const boot = (): void => {
    if (!preloadDone) {
      const s = document.querySelector('script#data-preloaded');
      if (s) rewritePreload(s as HTMLScriptElement);
    }
    void ensureCatMapFallback(h);
    scheduleDomPass();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}
