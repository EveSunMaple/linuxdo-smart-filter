import { loadInterestProfile } from './interest';
import type { Topic } from './types';

const KEY = 'ldf_seen_v1';
const VERSION = 1;
const DEFAULT_IMPRESSION_SECONDS = 6;
const MIN_IMPRESSION_SECONDS = 1;
const MAX_IMPRESSION_SECONDS = 60;
const MAX_TOPICS = 2000;

export type SeenMode = 'off' | 'badge' | 'fold';
export type SeenEventKind = 'impression' | 'open' | 'dwell' | 'like' | 'bookmark';

export interface SeenEntry {
  /** 上次刷过时的回复数快照（posts_count）。 */
  p?: number;
  /** 上次刷过时间（毫秒时间戳）。 */
  t?: number;
  /** 打开次数。 */
  o?: number;
  /** 停留记录次数。 */
  w?: number;
  /** 互动位：1 点赞，2 收藏。 */
  k?: number;
}

export interface SeenProfile {
  version: number;
  mode: SeenMode;
  impressionSeconds: number;
  topics: Record<string, SeenEntry>;
  updatedAt: number;
}

export interface SeenState {
  kind: 'new' | 'seen' | 'updated';
  newReplies: number;
  followed: boolean;
  fold: boolean;
  rating: -1 | 0 | 1;
}

export interface SeenRuntimeConfig {
  masterEnabled: boolean;
  filterMode?: 'active' | 'preview';
}

let cached: SeenProfile | null = null;
/** 当前页面刚记录的主题暂不折叠，避免正在看的行突然消失。 */
const recent = new Set<number>();

function readRaw(): unknown {
  try {
    if (typeof GM_getValue === 'function') return GM_getValue<unknown>(KEY, null);
  } catch {
    /* ignore */
  }
  try {
    const s = localStorage.getItem(KEY);
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

function writeRaw(p: SeenProfile): void {
  try {
    if (typeof GM_setValue === 'function') {
      GM_setValue(KEY, p);
      return;
    }
  } catch {
    /* ignore */
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

function clampSeconds(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_IMPRESSION_SECONDS;
  return Math.max(MIN_IMPRESSION_SECONDS, Math.min(MAX_IMPRESSION_SECONDS, Math.round(n)));
}

function normalizeMode(x: unknown): SeenMode {
  return x === 'off' || x === 'badge' || x === 'fold' ? x : 'fold';
}

function countOf(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(9999, Math.floor(v)) : 0;
}

function normalizeEntry(raw: unknown): SeenEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const e: SeenEntry = {};
  if (typeof r.p === 'number' && Number.isFinite(r.p) && r.p >= 0) e.p = Math.floor(r.p);
  if (typeof r.t === 'number' && Number.isFinite(r.t) && r.t > 0) e.t = r.t;
  const o = countOf(r.o);
  const w = countOf(r.w);
  const k = countOf(r.k);
  if (o) e.o = o;
  if (w) e.w = w;
  if (k) e.k = k;
  return e;
}

function pruneTopics(topics: Record<string, SeenEntry>): Record<string, SeenEntry> {
  const entries = Object.entries(topics).filter(([id]) => Number.isFinite(parseInt(id, 10)));
  if (entries.length <= MAX_TOPICS) return Object.fromEntries(entries);
  entries.sort((a, b) => (b[1].t || 0) - (a[1].t || 0));
  return Object.fromEntries(entries.slice(0, MAX_TOPICS));
}

function normalizeProfile(raw: unknown): SeenProfile {
  const r = (raw ?? {}) as Partial<SeenProfile>;
  const topics: Record<string, SeenEntry> = {};
  if (r.topics && typeof r.topics === 'object') {
    for (const [id, value] of Object.entries(r.topics)) {
      if (!Number.isFinite(parseInt(id, 10))) continue;
      const e = normalizeEntry(value);
      if (e) topics[id] = e;
    }
  }
  return {
    version: VERSION,
    mode: normalizeMode(r.mode),
    impressionSeconds: clampSeconds(r.impressionSeconds),
    topics: pruneTopics(topics),
    updatedAt:
      typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : Date.now(),
  };
}

export function createDefaultSeen(): SeenProfile {
  return {
    version: VERSION,
    mode: 'fold',
    impressionSeconds: DEFAULT_IMPRESSION_SECONDS,
    topics: {},
    updatedAt: Date.now(),
  };
}

export function loadSeenProfile(): SeenProfile {
  if (cached) return cached;
  cached = normalizeProfile(readRaw());
  return cached;
}

export function saveSeenProfile(profile: SeenProfile): void {
  cached = normalizeProfile(profile);
  writeRaw(cached);
}

export function setSeenMode(mode: SeenMode): void {
  const p = loadSeenProfile();
  p.mode = normalizeMode(mode);
  p.updatedAt = Date.now();
  recent.clear();
  saveSeenProfile(p);
}

export function setImpressionSeconds(seconds: number): void {
  const p = loadSeenProfile();
  p.impressionSeconds = clampSeconds(seconds);
  p.updatedAt = Date.now();
  saveSeenProfile(p);
}

export function impressionMs(): number {
  return loadSeenProfile().impressionSeconds * 1000;
}

export function resetSeenHistory(): void {
  const p = loadSeenProfile();
  p.topics = {};
  p.updatedAt = Date.now();
  recent.clear();
  saveSeenProfile(p);
}

/** 从刷过记录里移除单条主题，让它重新出现在列表里。 */
export function forgetSeen(id: number): boolean {
  const p = loadSeenProfile();
  const key = String(id);
  if (!(key in p.topics)) return false;
  delete p.topics[key];
  p.updatedAt = Date.now();
  recent.delete(id);
  saveSeenProfile(p);
  return true;
}

/** 关闭总开关或模式为 off 时不再记录/标记。 */
export function seenRuntimeActive(cfg?: SeenRuntimeConfig): boolean {
  if (cfg && !cfg.masterEnabled) return false;
  return loadSeenProfile().mode !== 'off';
}

/** 只有「列表折叠」且不在预览模式时才隐藏行。 */
export function seenFoldActive(cfg?: SeenRuntimeConfig): boolean {
  if (cfg && (!cfg.masterEnabled || cfg.filterMode === 'preview')) return false;
  return loadSeenProfile().mode === 'fold';
}

/** 主题在列表中被真正看到后调用，记录当时的回复数快照。 */
export function markSeen(topic: Topic, kind: SeenEventKind): boolean {
  const p = loadSeenProfile();
  if (p.mode === 'off') return false;
  if (!topic || typeof topic.id !== 'number' || !Number.isFinite(topic.id)) return false;

  const id = String(topic.id);
  const entry = p.topics[id] ? { ...p.topics[id] } : {};
  if (typeof topic.posts_count === 'number' && Number.isFinite(topic.posts_count) && topic.posts_count >= 0) {
    entry.p = Math.floor(topic.posts_count);
  }
  entry.t = Date.now();
  if (kind === 'open') entry.o = Math.min(9999, (entry.o || 0) + 1);
  else if (kind === 'dwell') entry.w = Math.min(9999, (entry.w || 0) + 1);
  else if (kind === 'like') entry.k = (entry.k || 0) | 1;
  else if (kind === 'bookmark') entry.k = (entry.k || 0) | 2;

  p.topics[id] = entry;
  p.topics = pruneTopics(p.topics);
  p.updatedAt = entry.t;
  saveSeenProfile(p);
  if (kind === 'impression') recent.add(topic.id);
  return true;
}

export function seenJustNow(id: number): boolean {
  return recent.has(id);
}

export function clearSeenJustNow(): void {
  recent.clear();
}

export function seenStateFor(
  topic: Topic,
  profile: SeenProfile = loadSeenProfile(),
  interest = loadInterestProfile(),
): SeenState {
  const rating = (interest.rated[String(topic.id)] || 0) as -1 | 0 | 1;
  const entry = profile.topics[String(topic.id)];
  if (!entry) {
    return { kind: 'new', newReplies: 0, followed: false, fold: false, rating };
  }
  const prev = entry.p;
  const cur = topic.posts_count;
  const newReplies =
    typeof prev === 'number' && typeof cur === 'number' && Number.isFinite(prev) && Number.isFinite(cur) && cur > prev
      ? Math.floor(cur - prev)
      : 0;
  const followed = rating === 1 || (entry.o || 0) >= 2 || (entry.k || 0) > 0;
  let baseFold: boolean;
  if (rating === -1) baseFold = true;
  else if (rating === 1) baseFold = false;
  else if (newReplies > 0) baseFold = !followed;
  else baseFold = true;
  return {
    kind: newReplies > 0 ? 'updated' : 'seen',
    newReplies,
    followed,
    fold: profile.mode === 'fold' && baseFold,
    rating,
  };
}

export function seenStats(profile: SeenProfile = loadSeenProfile()): { recorded: number; followed: number } {
  const interest = loadInterestProfile();
  let followed = 0;
  for (const [id, e] of Object.entries(profile.topics)) {
    if (interest.rated[id] === 1 || (e.o || 0) >= 2 || (e.k || 0) > 0) followed++;
  }
  return { recorded: Object.keys(profile.topics).length, followed };
}
