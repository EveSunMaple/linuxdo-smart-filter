import { extractSignals } from './classify';
import { type CategoryMap, categoryNameOf } from './page';
import type { Lexicons, Topic } from './types';

const KEY = 'ldf_interest_v1';
const VERSION = 1;
const READY_EVENTS = 3;
const MAX_WEIGHT = 8;
const MAX_KEYS = 300;
const MAX_RATED = 500;
const DECAY_PER_DAY = 0.98;

export type InterestMode = 'off' | 'highlight' | 'sort';
export type InterestEvent = 'open' | 'dwell' | 'like' | 'bookmark' | 'interested' | 'not-interested';

export interface InterestProfile {
  version: number;
  mode: InterestMode;
  categories: Record<string, number>;
  tags: Record<string, number>;
  rated: Record<string, 1 | -1>;
  events: number;
  updatedAt: number;
}

export interface InterestPart {
  label: string;
  value: number;
}

export interface InterestScore {
  score: number;
  parts: InterestPart[];
}

export interface InterestShare {
  categories: Record<string, number>;
  tags: Record<string, number>;
}

export interface Affinity {
  label: string;
  value: number;
  kind: 'category' | 'tag';
}

let cached: InterestProfile | null = null;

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

function writeRaw(p: InterestProfile): void {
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

function clampWeight(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, v));
}

function pruneWeights(weights: Record<string, number>, max = MAX_KEYS): Record<string, number> {
  const entries = Object.entries(weights).filter(([, v]) => Number.isFinite(v) && Math.abs(v) >= 0.05);
  if (entries.length <= max) {
    return Object.fromEntries(entries.map(([k, v]) => [k, Math.round(clampWeight(v) * 1000) / 1000]));
  }
  entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return Object.fromEntries(entries.slice(0, max).map(([k, v]) => [k, Math.round(clampWeight(v) * 1000) / 1000]));
}

function normalizeWeights(x: unknown): Record<string, number> {
  if (!x || typeof x !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (!k || typeof v !== 'number' || !Number.isFinite(v)) continue;
    out[k] = clampWeight(v);
  }
  return pruneWeights(out);
}

function normalizeRated(x: unknown): Record<string, 1 | -1> {
  if (!x || typeof x !== 'object') return {};
  const out: Record<string, 1 | -1> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (v === 1 || v === -1) out[k] = v;
  }
  const entries = Object.entries(out);
  if (entries.length <= MAX_RATED) return out;
  return Object.fromEntries(entries.slice(entries.length - MAX_RATED));
}

function normalizeMode(x: unknown): InterestMode {
  return x === 'off' || x === 'sort' || x === 'highlight' ? x : 'highlight';
}

function normalizeProfile(raw: unknown): InterestProfile {
  const r = (raw ?? {}) as Partial<InterestProfile>;
  return {
    version: VERSION,
    mode: normalizeMode(r.mode),
    categories: normalizeWeights(r.categories),
    tags: normalizeWeights(r.tags),
    rated: normalizeRated(r.rated),
    events: typeof r.events === 'number' && Number.isFinite(r.events) && r.events > 0 ? Math.floor(r.events) : 0,
    updatedAt:
      typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : Date.now(),
  };
}

export function createDefaultInterest(): InterestProfile {
  return {
    version: VERSION,
    mode: 'highlight',
    categories: {},
    tags: {},
    rated: {},
    events: 0,
    updatedAt: Date.now(),
  };
}

export function loadInterestProfile(): InterestProfile {
  if (cached) return cached;
  cached = normalizeProfile(readRaw());
  return cached;
}

export function saveInterestProfile(profile: InterestProfile): void {
  cached = normalizeProfile(profile);
  writeRaw(cached);
}

export function resetInterestLearning(): void {
  const p = loadInterestProfile();
  p.categories = {};
  p.tags = {};
  p.rated = {};
  p.events = 0;
  p.updatedAt = Date.now();
  saveInterestProfile(p);
}

export function setInterestMode(mode: InterestMode): void {
  const p = loadInterestProfile();
  p.mode = normalizeMode(mode);
  p.updatedAt = Date.now();
  saveInterestProfile(p);
}

export function interestReady(profile: InterestProfile = loadInterestProfile()): boolean {
  return profile.events >= READY_EVENTS;
}

/** 关闭总开关或兴趣模式后，不再拦截/装饰列表。 */
export function interestRuntimeActive(cfg?: { masterEnabled: boolean }): boolean {
  if (cfg && !cfg.masterEnabled) return false;
  return loadInterestProfile().mode !== 'off';
}

export function interestSortActive(cfg?: { masterEnabled: boolean }): boolean {
  const p = loadInterestProfile();
  return (!cfg || cfg.masterEnabled) && p.mode === 'sort' && interestReady(p);
}

function applyDecay(p: InterestProfile, now: number): void {
  const days = (now - p.updatedAt) / 86_400_000;
  if (!Number.isFinite(days) || days < 1) return;
  const factor = DECAY_PER_DAY ** Math.min(days, 365);
  const decay = (weights: Record<string, number>): Record<string, number> =>
    pruneWeights(Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, v * factor])));
  p.categories = decay(p.categories);
  p.tags = decay(p.tags);
  p.updatedAt = now;
}

function bump(weights: Record<string, number>, key: string, amount: number): void {
  if (!key || !Number.isFinite(amount) || Math.abs(amount) < 0.001) return;
  const next = clampWeight((weights[key] || 0) + amount);
  if (Math.abs(next) < 0.05) delete weights[key];
  else weights[key] = next;
}

function topicTags(topic: Topic): string[] {
  if (!Array.isArray(topic.tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of topic.tags) {
    const name = String(tag?.name || '')
      .trim()
      .toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 6) break;
  }
  return out;
}

function learnFromTopic(p: InterestProfile, topic: Topic, weight: number): void {
  if (Number.isFinite(topic.category_id) && topic.category_id > 0) {
    bump(p.categories, String(topic.category_id), weight * 0.7);
  }
  const tags = topicTags(topic);
  if (!tags.length) return;
  // 标签越多，单个标签分到的权重越小，避免一条多标签主题把画像带偏。
  const share = (weight * 0.4) / Math.sqrt(tags.length);
  for (const tag of tags) bump(p.tags, tag, share);
}

const EVENT_WEIGHTS: Record<Exclude<InterestEvent, 'dwell' | 'interested' | 'not-interested'>, number> = {
  open: 0.3,
  like: 1.2,
  bookmark: 1.6,
};

export interface RecordOptions {
  /** 仅 dwell 使用；页面停留秒数，少于 5 秒不记录。 */
  seconds?: number;
}

export function recordInterest(topic: Topic, event: InterestEvent, opts: RecordOptions = {}): boolean {
  const p = loadInterestProfile();
  if (p.mode === 'off') return false;
  if (!topic || typeof topic.id !== 'number' || !Number.isFinite(topic.id)) return false;

  let weight = 0;
  if (event === 'dwell') {
    const seconds = Math.max(0, Number(opts.seconds) || 0);
    if (seconds < 5) return false;
    weight = 0.2 + Math.min(1, seconds / 30) * 0.8;
  } else if (event === 'interested' || event === 'not-interested') {
    const value = event === 'interested' ? 1 : -1;
    if (p.rated[String(topic.id)]) return false;
    p.rated[String(topic.id)] = value;
    p.rated = normalizeRated(p.rated);
    weight = value * 2.2;
  } else {
    weight = EVENT_WEIGHTS[event];
  }
  if (!weight) return false;

  const now = Date.now();
  applyDecay(p, now);
  learnFromTopic(p, topic, weight);
  p.events += 1;
  p.updatedAt = now;
  saveInterestProfile(p);
  return true;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function scoreTopic(
  topic: Topic,
  lex: Lexicons,
  profile: InterestProfile = loadInterestProfile(),
  map: CategoryMap | null = null,
): InterestScore {
  const parts: InterestPart[] = [];
  const rating = profile.rated[String(topic.id)];
  if (rating) {
    parts.push({ label: rating > 0 ? '你标记过感兴趣' : '你标记过少看', value: rating * 3 });
  }

  if (topic.category_id > 0) {
    const weight = profile.categories[String(topic.category_id)] || 0;
    if (Math.abs(weight) >= 0.05) {
      parts.push({
        label: `${weight > 0 ? '你常看' : '你较少看'}「${categoryNameOf(map, topic.category_id)}」`,
        value: weight,
      });
    }
  }

  const tagWeights = topicTags(topic)
    .map((tag) => ({ tag, weight: profile.tags[tag] || 0 }))
    .filter((x) => Math.abs(x.weight) >= 0.05)
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 3);
  for (const { tag, weight } of tagWeights) {
    parts.push({ label: `${weight > 0 ? '你常看' : '你较少看'}「${tag}」`, value: weight * 0.8 });
  }

  const sig = extractSignals(topic, lex);
  if (sig.shieldHits.length) {
    parts.push({
      label: `优质信号 ×${sig.shieldHits.length}`,
      value: Math.min(2.1, sig.shieldHits.length * 0.7),
    });
  }
  if (sig.askHits.length) {
    parts.push({
      label: `求助信号 ×${sig.askHits.length}`,
      value: -Math.min(1.6, sig.askHits.length * 0.4),
    });
  }
  if (sig.buzzHits.length) {
    parts.push({
      label: `账号/消费词 ×${sig.buzzHits.length}`,
      value: -Math.min(1.2, sig.buzzHits.length * 0.3),
    });
  }

  const posts = Math.max(0, Number(topic.posts_count) || 0);
  const views = Math.max(0, Number(topic.views) || 0);
  const heat = Math.min(1.5, Math.log1p(posts) * 0.2 + Math.log1p(views) * 0.05);
  if (heat >= 0.15) {
    parts.push({ label: `热度（${posts} 回复 / ${views} 浏览）`, value: heat });
  }

  const score = Math.max(
    -10,
    Math.min(
      10,
      parts.reduce((sum, part) => sum + part.value, 0),
    ),
  );
  const top = parts
    .filter((part) => Math.abs(part.value) >= 0.05)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, 5);
  return { score: round1(score), parts: top };
}

export function formatInterestReason(score: InterestScore): string {
  const head = `兴趣 ${score.score >= 0 ? '+' : ''}${score.score.toFixed(1)}`;
  if (!score.parts.length) return `${head} · 暂无足够信号`;
  return `${head} · ${score.parts
    .map((part) => `${part.label} ${part.value >= 0 ? '+' : ''}${part.value.toFixed(1)}`)
    .join(' · ')}`;
}

export function exportInterestShare(profile: InterestProfile = loadInterestProfile()): InterestShare {
  return { categories: { ...profile.categories }, tags: { ...profile.tags } };
}

export function mergeInterestShare(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const share = raw as Partial<InterestShare>;
  const categories = normalizeWeights(share.categories);
  const tags = normalizeWeights(share.tags);
  if (!Object.keys(categories).length && !Object.keys(tags).length) return false;
  const p = loadInterestProfile();
  for (const [key, value] of Object.entries(categories)) bump(p.categories, key, value);
  for (const [key, value] of Object.entries(tags)) bump(p.tags, key, value);
  // 导入画像没有本地行为记录，也要立即达到生效门槛。
  p.events = Math.max(p.events, READY_EVENTS);
  p.updatedAt = Date.now();
  saveInterestProfile(p);
  return true;
}

export function topAffinities(
  profile: InterestProfile = loadInterestProfile(),
  map: CategoryMap | null = null,
): { positive: Affinity[]; negative: Affinity[] } {
  const all: Affinity[] = [];
  for (const [key, value] of Object.entries(profile.categories)) {
    if (Math.abs(value) < 0.05) continue;
    const id = parseInt(key, 10);
    all.push({ label: categoryNameOf(map, Number.isFinite(id) ? id : 0), value, kind: 'category' });
  }
  for (const [key, value] of Object.entries(profile.tags)) {
    if (Math.abs(value) < 0.05) continue;
    all.push({ label: key, value, kind: 'tag' });
  }
  const positive = all
    .filter((x) => x.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);
  const negative = all
    .filter((x) => x.value < 0)
    .sort((a, b) => a.value - b.value)
    .slice(0, 8);
  return { positive, negative };
}
