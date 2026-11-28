import type { Lexicons, Signals, Topic } from './types';

const ASCII_WORD = /^[a-z0-9.+#-]+$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const wordReCache = new Map<string, RegExp | null>();

function wordBoundaryRe(word: string): RegExp | null {
  let re = wordReCache.get(word);
  if (re === undefined) {
    re = ASCII_WORD.test(word) ? new RegExp(`(^|[^a-z0-9])${escapeRe(word)}($|[^a-z0-9])`) : null;
    wordReCache.set(word, re);
  }
  return re;
}

function matchesWord(titleLower: string, wordLower: string): boolean {
  const re = wordBoundaryRe(wordLower);
  return re ? re.test(titleLower) : titleLower.includes(wordLower);
}

function collect(titleLower: string, wordsLower: string[]): string[] {
  const hits: string[] = [];
  for (const w of wordsLower) {
    if (w && matchesWord(titleLower, w)) hits.push(w);
  }
  return hits;
}

interface LoweredLexicons {
  ask: string[];
  buzz: string[];
  shield: string[];
}

const loweredCache = new WeakMap<Lexicons, LoweredLexicons>();

function lowerLexicons(lex: Lexicons): LoweredLexicons {
  let lowered = loweredCache.get(lex);
  if (!lowered) {
    const lower = (words: string[]): string[] => words.filter(Boolean).map((w) => w.toLowerCase());
    lowered = { ask: lower(lex.ask), buzz: lower(lex.buzz), shield: lower(lex.shield) };
    loweredCache.set(lex, lowered);
  }
  return lowered;
}

export function extractSignals(topic: Topic, lex: Lexicons): Signals {
  const title = String(topic.title || '').trim();
  const lower = title.toLowerCase();
  const words = lowerLexicons(lex);
  const askHits = collect(lower, words.ask);
  if (/[?？]\s*$/.test(title) || /[吗嘛呢]\s*[?？]?$/.test(title)) askHits.push('问句结尾');
  const tagsLower = new Set<string>();
  if (Array.isArray(topic.tags)) {
    for (const t of topic.tags) {
      if (t?.name) tagsLower.add(t.name.toLowerCase());
    }
  }
  return {
    title,
    titleLen: [...title].length,
    askHits,
    buzzHits: collect(lower, words.buzz),
    shieldHits: collect(lower, words.shield),
    tagsLower,
  };
}

export function hasTag(topic: Topic, names: string[]): string | null {
  if (!Array.isArray(names) || names.length === 0 || !Array.isArray(topic.tags)) return null;
  const set = new Set(names.map((s) => s.toLowerCase()));
  for (const t of topic.tags) {
    if (t?.name && set.has(t.name.toLowerCase())) return t.name;
  }
  return null;
}
