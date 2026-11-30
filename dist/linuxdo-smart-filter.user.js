// ==UserScript==
// @name         LinuxDo Smart Filter
// @name:zh-CN   LinuxDo 智能降噪过滤器
// @namespace    https://github.com/EveSunMaple
// @version      0.4.1
// @description  Filter low-value topics on linux.do by category/tags/title triage, with whitelist protection for quality posts
// @description:zh-CN  按板块/标签/标题内容分诊过滤 linux.do 低信息量主题，优质帖保护高亮，支持预设与自定义规则
// @author       EveSunMaple
// @license      Apache-2.0
// @match        https://linux.do/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @noframes
// @updateURL    https://raw.githubusercontent.com/EveSunMaple/linuxdo-smart-filter/main/dist/linuxdo-smart-filter.user.js
// @downloadURL  https://raw.githubusercontent.com/EveSunMaple/linuxdo-smart-filter/main/dist/linuxdo-smart-filter.user.js
// ==/UserScript==

"use strict";
(() => {
  // src/context.ts
  var current = null;
  function setApp(a) {
    current = a;
  }
  function app() {
    if (!current) throw new Error("app not initialized");
    return current;
  }

  // src/classify.ts
  var ASCII_WORD = /^[a-z0-9.+#-]+$/;
  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  var wordReCache = /* @__PURE__ */ new Map();
  function wordBoundaryRe(word) {
    let re = wordReCache.get(word);
    if (re === void 0) {
      re = ASCII_WORD.test(word) ? new RegExp(`(^|[^a-z0-9])${escapeRe(word)}($|[^a-z0-9])`) : null;
      wordReCache.set(word, re);
    }
    return re;
  }
  function matchesWord(titleLower, wordLower) {
    const re = wordBoundaryRe(wordLower);
    return re ? re.test(titleLower) : titleLower.includes(wordLower);
  }
  function collect(titleLower, wordsLower) {
    const hits = [];
    for (const w of wordsLower) {
      if (w && matchesWord(titleLower, w)) hits.push(w);
    }
    return hits;
  }
  var loweredCache = /* @__PURE__ */ new WeakMap();
  function lowerLexicons(lex) {
    let lowered = loweredCache.get(lex);
    if (!lowered) {
      const lower = (words) => words.filter(Boolean).map((w) => w.toLowerCase());
      lowered = { ask: lower(lex.ask), buzz: lower(lex.buzz), shield: lower(lex.shield) };
      loweredCache.set(lex, lowered);
    }
    return lowered;
  }
  function extractSignals(topic, lex) {
    const title = String(topic.title || "").trim();
    const lower = title.toLowerCase();
    const words = lowerLexicons(lex);
    const askHits = collect(lower, words.ask);
    if (/[?？]\s*$/.test(title) || /[吗嘛呢]\s*[?？]?$/.test(title)) askHits.push("问句结尾");
    const tagsLower = /* @__PURE__ */ new Set();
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
      tagsLower
    };
  }
  function hasTag(topic, names) {
    if (!Array.isArray(names) || names.length === 0 || !Array.isArray(topic.tags)) return null;
    const set = new Set(names.map((s) => s.toLowerCase()));
    for (const t of topic.tags) {
      if (t?.name && set.has(t.name.toLowerCase())) return t.name;
    }
    return null;
  }

  // src/page.ts
  var HOME_ROUTES = ["latest", "new", "unseen", "hot", "top", "read"];
  var SITE_ORIGIN = "https://linux.do";
  var HOME_ROUTE_RE = new RegExp(`^/(${HOME_ROUTES.join("|")})(\\.json)?(/.*)?$`, "i");
  function periodOf(search) {
    return (/[?&]period=([a-z]+)/i.exec(search) || [])[1]?.toLowerCase();
  }
  function keyFor(base, routeOrFilter, search) {
    const period = routeOrFilter === "top" ? periodOf(search) : void 0;
    return period ? `${base}:${period}` : base;
  }
  function pageContext(href) {
    try {
      const url = new URL(href, `${SITE_ORIGIN}/`);
      if (url.origin !== SITE_ORIGIN) return { kind: "other", key: "other" };
      const catParam = /[?&]category=(\d+)/i.exec(url.search);
      if (catParam) {
        const id = parseInt(catParam[1], 10);
        const f = ((/[?&]order=([a-z]+)/i.exec(url.search) || [])[1] || "latest").toLowerCase();
        const pg = { kind: "category", categoryId: id, filter: f, key: "" };
        pg.key = keyFor(`cat:${id}:${f}`, f, url.search);
        return pg;
      }
      if (url.pathname === "/" || url.pathname === "") {
        const pg = { kind: "home", route: "latest", key: "" };
        pg.key = keyFor("home:latest", "latest", url.search);
        return pg;
      }
      const hm = HOME_ROUTE_RE.exec(url.pathname);
      if (hm) {
        const route = hm[1].toLowerCase();
        const pg = { kind: "home", route, key: "" };
        pg.key = keyFor(`home:${route}`, route, url.search);
        return pg;
      }
      const cm = /^\/c\/[^/]+(?:\/[^/]+)?\/(\d+)(?:\/l\/([a-z]+))?/i.exec(url.pathname);
      if (cm) {
        const id = parseInt(cm[1], 10);
        const f = (cm[2] || "latest").toLowerCase();
        const pg = { kind: "category", categoryId: id, filter: f, key: "" };
        pg.key = keyFor(`cat:${id}:${f}`, f, url.search);
        return pg;
      }
      return { kind: "other", key: "other" };
    } catch {
      return { kind: "other", key: "other" };
    }
  }
  function isFilterablePage(pg) {
    return pg.kind === "home" || pg.kind === "category";
  }
  function buildCategoryMap(categories) {
    if (!Array.isArray(categories)) return null;
    const byId2 = /* @__PURE__ */ new Map();
    const byName = /* @__PURE__ */ new Map();
    const childrenOf = /* @__PURE__ */ new Map();
    for (const c of categories) {
      if (!c || typeof c.id !== "number" || typeof c.name !== "string") continue;
      const rec = {
        id: c.id,
        name: c.name,
        slug: typeof c.slug === "string" ? c.slug : "",
        parentId: typeof c.parent_category_id === "number" ? c.parent_category_id : null
      };
      byId2.set(rec.id, rec);
      if (!byName.has(rec.name)) byName.set(rec.name, []);
      byName.get(rec.name)?.push(rec);
    }
    for (const rec of byId2.values()) {
      if (rec.parentId == null) continue;
      if (!childrenOf.has(rec.parentId)) childrenOf.set(rec.parentId, []);
      childrenOf.get(rec.parentId)?.push(rec.id);
    }
    if (!byId2.size) return null;
    return { byId: byId2, byName, childrenOf };
  }
  function expandCategoryIds(ids, map) {
    const out = /* @__PURE__ */ new Set();
    if (!map) {
      for (const id of ids) out.add(id);
      return out;
    }
    const stack = [...ids];
    while (stack.length) {
      const id = stack.pop();
      if (out.has(id)) continue;
      out.add(id);
      for (const child of map.childrenOf.get(id) || []) stack.push(child);
    }
    return out;
  }
  function resolveCategoryNames(names, map) {
    const ids = /* @__PURE__ */ new Set();
    const missing = [];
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
  function categoryNameOf(map, id) {
    const rec = map?.byId.get(id);
    return rec ? rec.name : `#${id}`;
  }
  function categoryHref(map, id) {
    const rec = map?.byId.get(id);
    if (!rec) return "#";
    const parts = [rec.slug || "category"];
    let cur = rec;
    const seen = /* @__PURE__ */ new Set([rec.id]);
    while (cur.parentId != null && !seen.has(cur.parentId)) {
      const parent = map?.byId.get(cur.parentId);
      if (!parent) break;
      seen.add(parent.id);
      parts.unshift(parent.slug || "category");
      cur = parent;
    }
    return `/c/${parts.join("/")}/${rec.id}`;
  }

  // src/engine.ts
  function buildIndex(exemptions) {
    return {
      ids: new Set(exemptions.topicIds),
      keywords: exemptions.titleKeywords.filter(Boolean).map((k) => k.toLowerCase())
    };
  }
  function createDecideCtx(lex, exemptions) {
    return { lex, exemptions, index: buildIndex(exemptions) };
  }
  function hasAnyCondition(w) {
    if (!w) return false;
    return Boolean(
      w.categoryNames && w.categoryNames.length > 0 || w.tagsAny && w.tagsAny.length > 0 || w.tagsNone && w.tagsNone.length > 0 || w.minAsk != null || w.minBuzz != null || w.minShield != null || w.titleMaxLen != null || w.titleMinLen != null || w.titleRegexAny && w.titleRegexAny.length > 0
    );
  }
  function compileOne(rule, index, map) {
    const compiled2 = {
      rule,
      ruleIndex: index,
      categoryIds: null,
      scopeIds: null,
      regexes: [],
      tagsAnyLower: [],
      tagsNoneLower: []
    };
    const w = rule.when || {};
    if (!hasAnyCondition(w)) {
      compiled2.compileError = "规则没有任何匹配条件";
      return compiled2;
    }
    if (rule.mode === "filter" && rule.shieldable !== false && w.minShield != null && w.minShield >= 1) {
      compiled2.compileError = "软过滤规则的「优质词 ≥」条件永远不会命中，请改用保护高亮或硬过滤";
      return compiled2;
    }
    if (w.categoryNames?.length) {
      if (!map) {
        compiled2.compileError = "板块映射未就绪";
        return compiled2;
      }
      const { ids, missing } = resolveCategoryNames(w.categoryNames, map);
      if (missing.length) {
        compiled2.compileError = `找不到板块：${missing.join("、")}`;
        return compiled2;
      }
      compiled2.categoryIds = ids;
    }
    const scope = rule.scope;
    if (scope && scope.type === "category") {
      if (!map) {
        compiled2.compileError = "板块映射未就绪";
        return compiled2;
      }
      compiled2.scopeIds = expandCategoryIds(scope.categoryIds || [], map);
    }
    for (const src of w.titleRegexAny || []) {
      try {
        compiled2.regexes.push(new RegExp(src, "i"));
      } catch (_e) {
        compiled2.compileError = `正则无效：${src}`;
        return compiled2;
      }
    }
    compiled2.tagsAnyLower = (w.tagsAny || []).map((t) => t.toLowerCase());
    compiled2.tagsNoneLower = (w.tagsNone || []).map((t) => t.toLowerCase());
    return compiled2;
  }
  function compileRules(rules, map) {
    const compiled2 = [];
    const errors = /* @__PURE__ */ new Map();
    rules.forEach((rule, index) => {
      const c = compileOne(rule, index, map);
      compiled2.push(c);
      if (c.compileError) errors.set(rule.id, c.compileError);
    });
    return { rules: compiled2, errors };
  }
  function ruleAppliesToPage(c, pg) {
    const scope = c.rule.scope;
    if (!scope || scope.type === "global") return true;
    if (pg.kind === "other") return false;
    if (scope.type === "home") return pg.kind === "home";
    if (scope.type === "category") {
      if (scope.includeHome && pg.kind === "home") return true;
      if (pg.kind !== "category" || pg.categoryId == null) return false;
      return c.scopeIds ? c.scopeIds.has(pg.categoryId) : false;
    }
    return false;
  }
  var activeRuleCache = /* @__PURE__ */ new WeakMap();
  function pageHasActiveRule(state, pg) {
    let cache = activeRuleCache.get(state);
    if (!cache) {
      cache = /* @__PURE__ */ new Map();
      activeRuleCache.set(state, cache);
    }
    const hit = cache.get(pg.key);
    if (hit !== void 0) return hit;
    const active = state.rules.some((c) => c.rule.enabled && !c.compileError && ruleAppliesToPage(c, pg));
    cache.set(pg.key, active);
    return active;
  }
  function matchRule(c, topic, sig) {
    if (c.compileError) return false;
    const w = c.rule.when || {};
    if (c.categoryIds && !c.categoryIds.has(topic.category_id)) return false;
    if (c.tagsAnyLower.length && !c.tagsAnyLower.some((t) => sig.tagsLower.has(t))) return false;
    if (c.tagsNoneLower.length && c.tagsNoneLower.some((t) => sig.tagsLower.has(t))) return false;
    if (w.minAsk != null && sig.askHits.length < w.minAsk) return false;
    if (w.minBuzz != null && sig.buzzHits.length < w.minBuzz) return false;
    if (w.minShield != null && sig.shieldHits.length < w.minShield) return false;
    if (w.titleMaxLen != null && sig.titleLen > w.titleMaxLen) return false;
    if (w.titleMinLen != null && sig.titleLen < w.titleMinLen) return false;
    if (c.regexes.length) {
      if (!c.regexes.some((re) => re.test(sig.title))) return false;
    }
    return true;
  }
  function fmtHits(hits) {
    const shown2 = hits.slice(0, 4);
    return `×${hits.length}（${shown2.join("、")}${hits.length > shown2.length ? "…" : ""}）`;
  }
  function buildReason(c, topic, sig) {
    const parts = [];
    const w = c.rule.when || {};
    if (w.tagsAny?.length) {
      const tag = hasTag(topic, w.tagsAny);
      if (tag) parts.push(`标签「${tag}」`);
    }
    if (c.categoryIds) parts.push("板块命中");
    if (w.minAsk != null && sig.askHits.length) parts.push(`提问词 ${fmtHits(sig.askHits)}`);
    if (w.minBuzz != null && sig.buzzHits.length) parts.push(`主题词 ${fmtHits(sig.buzzHits)}`);
    if (w.minShield != null && sig.shieldHits.length) parts.push(`优质词 ${fmtHits(sig.shieldHits)}`);
    if (w.titleMaxLen != null || w.titleMinLen != null) parts.push(`标题长度 ${sig.titleLen}`);
    if (c.regexes.length) parts.push("标题正则");
    return parts.join(" + ") || "条件命中";
  }
  function decide(topic, state, pg, ctx) {
    const index = ctx.index ?? buildIndex(ctx.exemptions);
    if (index.ids.has(topic.id)) return { kind: "keep" };
    const sig = extractSignals(topic, ctx.lex);
    if (index.keywords.length) {
      const lower = sig.title.toLowerCase();
      if (index.keywords.some((k) => lower.includes(k))) return { kind: "keep" };
    }
    for (const c of state.rules) {
      if (c.rule.mode !== "filter" || c.rule.shieldable !== false || !c.rule.enabled || c.compileError) continue;
      if (!ruleAppliesToPage(c, pg)) continue;
      if (!matchRule(c, topic, sig)) continue;
      return {
        kind: "filter",
        rule: c.rule,
        ruleIndex: c.ruleIndex,
        reason: buildReason(c, topic, sig),
        signals: sig
      };
    }
    for (const c of state.rules) {
      if (c.rule.mode !== "highlight" || !c.rule.enabled || c.compileError) continue;
      if (!ruleAppliesToPage(c, pg)) continue;
      if (!matchRule(c, topic, sig)) continue;
      return {
        kind: "highlight",
        rule: c.rule,
        ruleIndex: c.ruleIndex,
        color: c.rule.color || "#1ca551",
        reason: buildReason(c, topic, sig),
        signals: sig
      };
    }
    for (const c of state.rules) {
      if (c.rule.mode !== "filter" || c.rule.shieldable === false || !c.rule.enabled || c.compileError) continue;
      if (!ruleAppliesToPage(c, pg)) continue;
      if (!matchRule(c, topic, sig)) continue;
      if (sig.shieldHits.length > 0) continue;
      return {
        kind: "filter",
        rule: c.rule,
        ruleIndex: c.ruleIndex,
        reason: buildReason(c, topic, sig),
        signals: sig
      };
    }
    return { kind: "keep" };
  }

  // src/interest.ts
  var KEY = "ldf_interest_v1";
  var VERSION = 1;
  var READY_EVENTS = 3;
  var MAX_WEIGHT = 8;
  var MAX_KEYS = 300;
  var MAX_RATED = 500;
  var DECAY_PER_DAY = 0.98;
  var cached = null;
  function readRaw() {
    try {
      if (typeof GM_getValue === "function") return GM_getValue(KEY, null);
    } catch {
    }
    try {
      const s = localStorage.getItem(KEY);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  }
  function writeRaw(p) {
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(KEY, p);
        return;
      }
    } catch {
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(p));
    } catch {
    }
  }
  function clampWeight(v) {
    if (!Number.isFinite(v)) return 0;
    return Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, v));
  }
  function pruneWeights(weights, max = MAX_KEYS) {
    const entries = Object.entries(weights).filter(([, v]) => Number.isFinite(v) && Math.abs(v) >= 0.05);
    if (entries.length <= max) {
      return Object.fromEntries(entries.map(([k, v]) => [k, Math.round(clampWeight(v) * 1e3) / 1e3]));
    }
    entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    return Object.fromEntries(entries.slice(0, max).map(([k, v]) => [k, Math.round(clampWeight(v) * 1e3) / 1e3]));
  }
  function normalizeWeights(x) {
    if (!x || typeof x !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(x)) {
      if (!k || typeof v !== "number" || !Number.isFinite(v)) continue;
      out[k] = clampWeight(v);
    }
    return pruneWeights(out);
  }
  function normalizeRated(x) {
    if (!x || typeof x !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(x)) {
      if (v === 1 || v === -1) out[k] = v;
    }
    const entries = Object.entries(out);
    if (entries.length <= MAX_RATED) return out;
    return Object.fromEntries(entries.slice(entries.length - MAX_RATED));
  }
  function normalizeMode(x) {
    return x === "off" || x === "sort" || x === "highlight" ? x : "highlight";
  }
  function normalizeProfile(raw) {
    const r = raw ?? {};
    return {
      version: VERSION,
      mode: normalizeMode(r.mode),
      categories: normalizeWeights(r.categories),
      tags: normalizeWeights(r.tags),
      rated: normalizeRated(r.rated),
      events: typeof r.events === "number" && Number.isFinite(r.events) && r.events > 0 ? Math.floor(r.events) : 0,
      updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : Date.now()
    };
  }
  function loadInterestProfile() {
    if (cached) return cached;
    cached = normalizeProfile(readRaw());
    return cached;
  }
  function saveInterestProfile(profile) {
    cached = normalizeProfile(profile);
    writeRaw(cached);
  }
  function resetInterestLearning() {
    const p = loadInterestProfile();
    p.categories = {};
    p.tags = {};
    p.rated = {};
    p.events = 0;
    p.updatedAt = Date.now();
    saveInterestProfile(p);
  }
  function setInterestMode(mode) {
    const p = loadInterestProfile();
    p.mode = normalizeMode(mode);
    p.updatedAt = Date.now();
    saveInterestProfile(p);
  }
  function interestReady(profile = loadInterestProfile()) {
    return profile.events >= READY_EVENTS;
  }
  function interestRuntimeActive(cfg) {
    if (cfg && !cfg.masterEnabled) return false;
    return loadInterestProfile().mode !== "off";
  }
  function interestSortActive(cfg) {
    const p = loadInterestProfile();
    return (!cfg || cfg.masterEnabled) && p.mode === "sort" && interestReady(p);
  }
  function applyDecay(p, now) {
    const days = (now - p.updatedAt) / 864e5;
    if (!Number.isFinite(days) || days < 1) return;
    const factor = DECAY_PER_DAY ** Math.min(days, 365);
    const decay = (weights) => pruneWeights(Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, v * factor])));
    p.categories = decay(p.categories);
    p.tags = decay(p.tags);
    p.updatedAt = now;
  }
  function bump(weights, key, amount) {
    if (!key || !Number.isFinite(amount) || Math.abs(amount) < 1e-3) return;
    const next = clampWeight((weights[key] || 0) + amount);
    if (Math.abs(next) < 0.05) delete weights[key];
    else weights[key] = next;
  }
  function topicTags(topic) {
    if (!Array.isArray(topic.tags)) return [];
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const tag of topic.tags) {
      const name = String(tag?.name || "").trim().toLowerCase();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
      if (out.length >= 6) break;
    }
    return out;
  }
  function learnFromTopic(p, topic, weight) {
    if (Number.isFinite(topic.category_id) && topic.category_id > 0) {
      bump(p.categories, String(topic.category_id), weight * 0.7);
    }
    const tags = topicTags(topic);
    if (!tags.length) return;
    const share = weight * 0.4 / Math.sqrt(tags.length);
    for (const tag of tags) bump(p.tags, tag, share);
  }
  var EVENT_WEIGHTS = {
    open: 0.3,
    like: 1.2,
    bookmark: 1.6
  };
  function recordInterest(topic, event, opts = {}) {
    const p = loadInterestProfile();
    if (p.mode === "off") return false;
    if (!topic || typeof topic.id !== "number" || !Number.isFinite(topic.id)) return false;
    let weight = 0;
    if (event === "dwell") {
      const seconds = Math.max(0, Number(opts.seconds) || 0);
      if (seconds < 5) return false;
      weight = 0.2 + Math.min(1, seconds / 30) * 0.8;
    } else if (event === "interested" || event === "not-interested") {
      const value = event === "interested" ? 1 : -1;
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
  function round1(n) {
    return Math.round(n * 10) / 10;
  }
  function scoreTopic(topic, lex, profile = loadInterestProfile(), map = null) {
    const parts = [];
    const rating = profile.rated[String(topic.id)];
    if (rating) {
      parts.push({ label: rating > 0 ? "你标记过感兴趣" : "你标记过少看", value: rating * 3 });
    }
    if (topic.category_id > 0) {
      const weight = profile.categories[String(topic.category_id)] || 0;
      if (Math.abs(weight) >= 0.05) {
        parts.push({
          label: `${weight > 0 ? "你常看" : "你较少看"}「${categoryNameOf(map, topic.category_id)}」`,
          value: weight
        });
      }
    }
    const tagWeights = topicTags(topic).map((tag) => ({ tag, weight: profile.tags[tag] || 0 })).filter((x) => Math.abs(x.weight) >= 0.05).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 3);
    for (const { tag, weight } of tagWeights) {
      parts.push({ label: `${weight > 0 ? "你常看" : "你较少看"}「${tag}」`, value: weight * 0.8 });
    }
    const sig = extractSignals(topic, lex);
    if (sig.shieldHits.length) {
      parts.push({
        label: `优质信号 ×${sig.shieldHits.length}`,
        value: Math.min(2.1, sig.shieldHits.length * 0.7)
      });
    }
    if (sig.askHits.length) {
      parts.push({
        label: `求助信号 ×${sig.askHits.length}`,
        value: -Math.min(1.6, sig.askHits.length * 0.4)
      });
    }
    if (sig.buzzHits.length) {
      parts.push({
        label: `账号/消费词 ×${sig.buzzHits.length}`,
        value: -Math.min(1.2, sig.buzzHits.length * 0.3)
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
        parts.reduce((sum, part) => sum + part.value, 0)
      )
    );
    const top = parts.filter((part) => Math.abs(part.value) >= 0.05).sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 5);
    return { score: round1(score), parts: top };
  }
  function formatInterestReason(score) {
    const head = `兴趣 ${score.score >= 0 ? "+" : ""}${score.score.toFixed(1)}`;
    if (!score.parts.length) return `${head} · 暂无足够信号`;
    return `${head} · ${score.parts.map((part) => `${part.label} ${part.value >= 0 ? "+" : ""}${part.value.toFixed(1)}`).join(" · ")}`;
  }
  function exportInterestShare(profile = loadInterestProfile()) {
    return { categories: { ...profile.categories }, tags: { ...profile.tags } };
  }
  function mergeInterestShare(raw) {
    if (!raw || typeof raw !== "object") return false;
    const share = raw;
    const categories = normalizeWeights(share.categories);
    const tags = normalizeWeights(share.tags);
    if (!Object.keys(categories).length && !Object.keys(tags).length) return false;
    const p = loadInterestProfile();
    for (const [key, value] of Object.entries(categories)) bump(p.categories, key, value);
    for (const [key, value] of Object.entries(tags)) bump(p.tags, key, value);
    p.events = Math.max(p.events, READY_EVENTS);
    p.updatedAt = Date.now();
    saveInterestProfile(p);
    return true;
  }
  function topAffinities(profile = loadInterestProfile(), map = null) {
    const all = [];
    for (const [key, value] of Object.entries(profile.categories)) {
      if (Math.abs(value) < 0.05) continue;
      const id = parseInt(key, 10);
      all.push({ label: categoryNameOf(map, Number.isFinite(id) ? id : 0), value, kind: "category" });
    }
    for (const [key, value] of Object.entries(profile.tags)) {
      if (Math.abs(value) < 0.05) continue;
      all.push({ label: key, value, kind: "tag" });
    }
    const positive = all.filter((x) => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 8);
    const negative = all.filter((x) => x.value < 0).sort((a, b) => a.value - b.value).slice(0, 8);
    return { positive, negative };
  }

  // src/seen.ts
  var KEY2 = "ldf_seen_v1";
  var VERSION2 = 1;
  var DEFAULT_IMPRESSION_SECONDS = 6;
  var MIN_IMPRESSION_SECONDS = 1;
  var MAX_IMPRESSION_SECONDS = 60;
  var MAX_TOPICS = 2e3;
  var cached2 = null;
  var recent = /* @__PURE__ */ new Set();
  function readRaw2() {
    try {
      if (typeof GM_getValue === "function") return GM_getValue(KEY2, null);
    } catch {
    }
    try {
      const s = localStorage.getItem(KEY2);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  }
  function writeRaw2(p) {
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(KEY2, p);
        return;
      }
    } catch {
    }
    try {
      localStorage.setItem(KEY2, JSON.stringify(p));
    } catch {
    }
  }
  function clampSeconds(v) {
    const n = typeof v === "number" && Number.isFinite(v) ? v : DEFAULT_IMPRESSION_SECONDS;
    return Math.max(MIN_IMPRESSION_SECONDS, Math.min(MAX_IMPRESSION_SECONDS, Math.round(n)));
  }
  function normalizeMode2(x) {
    return x === "off" || x === "badge" || x === "fold" ? x : "fold";
  }
  function countOf(v) {
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(9999, Math.floor(v)) : 0;
  }
  function normalizeEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw;
    const e = {};
    if (typeof r.p === "number" && Number.isFinite(r.p) && r.p >= 0) e.p = Math.floor(r.p);
    if (typeof r.t === "number" && Number.isFinite(r.t) && r.t > 0) e.t = r.t;
    const o = countOf(r.o);
    const w = countOf(r.w);
    const k = countOf(r.k);
    if (o) e.o = o;
    if (w) e.w = w;
    if (k) e.k = k;
    return e;
  }
  function pruneTopics(topics) {
    const entries = Object.entries(topics).filter(([id]) => Number.isFinite(parseInt(id, 10)));
    if (entries.length <= MAX_TOPICS) return Object.fromEntries(entries);
    entries.sort((a, b) => (b[1].t || 0) - (a[1].t || 0));
    return Object.fromEntries(entries.slice(0, MAX_TOPICS));
  }
  function normalizeProfile2(raw) {
    const r = raw ?? {};
    const topics = {};
    if (r.topics && typeof r.topics === "object") {
      for (const [id, value] of Object.entries(r.topics)) {
        if (!Number.isFinite(parseInt(id, 10))) continue;
        const e = normalizeEntry(value);
        if (e) topics[id] = e;
      }
    }
    return {
      version: VERSION2,
      mode: normalizeMode2(r.mode),
      impressionSeconds: clampSeconds(r.impressionSeconds),
      topics: pruneTopics(topics),
      updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? r.updatedAt : Date.now()
    };
  }
  function loadSeenProfile() {
    if (cached2) return cached2;
    cached2 = normalizeProfile2(readRaw2());
    return cached2;
  }
  function saveSeenProfile(profile) {
    cached2 = normalizeProfile2(profile);
    writeRaw2(cached2);
  }
  function setSeenMode(mode) {
    const p = loadSeenProfile();
    p.mode = normalizeMode2(mode);
    p.updatedAt = Date.now();
    recent.clear();
    saveSeenProfile(p);
  }
  function setImpressionSeconds(seconds) {
    const p = loadSeenProfile();
    p.impressionSeconds = clampSeconds(seconds);
    p.updatedAt = Date.now();
    saveSeenProfile(p);
  }
  function impressionMs() {
    return loadSeenProfile().impressionSeconds * 1e3;
  }
  function resetSeenHistory() {
    const p = loadSeenProfile();
    p.topics = {};
    p.updatedAt = Date.now();
    recent.clear();
    saveSeenProfile(p);
  }
  function forgetSeen(id) {
    const p = loadSeenProfile();
    const key = String(id);
    if (!(key in p.topics)) return false;
    delete p.topics[key];
    p.updatedAt = Date.now();
    recent.delete(id);
    saveSeenProfile(p);
    return true;
  }
  function seenRuntimeActive(cfg) {
    if (cfg && !cfg.masterEnabled) return false;
    return loadSeenProfile().mode !== "off";
  }
  function seenFoldActive(cfg) {
    if (cfg && (!cfg.masterEnabled || cfg.filterMode === "preview")) return false;
    return loadSeenProfile().mode === "fold";
  }
  function markSeen(topic, kind) {
    const p = loadSeenProfile();
    if (p.mode === "off") return false;
    if (!topic || typeof topic.id !== "number" || !Number.isFinite(topic.id)) return false;
    const id = String(topic.id);
    const entry = p.topics[id] ? { ...p.topics[id] } : {};
    if (typeof topic.posts_count === "number" && Number.isFinite(topic.posts_count) && topic.posts_count >= 0) {
      entry.p = Math.floor(topic.posts_count);
    }
    entry.t = Date.now();
    if (kind === "open") entry.o = Math.min(9999, (entry.o || 0) + 1);
    else if (kind === "dwell") entry.w = Math.min(9999, (entry.w || 0) + 1);
    else if (kind === "like") entry.k = (entry.k || 0) | 1;
    else if (kind === "bookmark") entry.k = (entry.k || 0) | 2;
    p.topics[id] = entry;
    p.topics = pruneTopics(p.topics);
    p.updatedAt = entry.t;
    saveSeenProfile(p);
    if (kind === "impression") recent.add(topic.id);
    return true;
  }
  function seenJustNow(id) {
    return recent.has(id);
  }
  function clearSeenJustNow() {
    recent.clear();
  }
  function seenStateFor(topic, profile = loadSeenProfile(), interest = loadInterestProfile()) {
    const rating = interest.rated[String(topic.id)] || 0;
    const entry = profile.topics[String(topic.id)];
    if (!entry) {
      return { kind: "new", newReplies: 0, followed: false, fold: false, rating };
    }
    const prev = entry.p;
    const cur = topic.posts_count;
    const newReplies = typeof prev === "number" && typeof cur === "number" && Number.isFinite(prev) && Number.isFinite(cur) && cur > prev ? Math.floor(cur - prev) : 0;
    const followed = rating === 1 || (entry.o || 0) >= 2 || (entry.k || 0) > 0;
    let baseFold;
    if (rating === -1) baseFold = true;
    else if (rating === 1) baseFold = false;
    else if (newReplies > 0) baseFold = !followed;
    else baseFold = true;
    return {
      kind: newReplies > 0 ? "updated" : "seen",
      newReplies,
      followed,
      fold: profile.mode === "fold" && baseFold,
      rating
    };
  }
  function seenStats(profile = loadSeenProfile()) {
    const interest = loadInterestProfile();
    let followed = 0;
    for (const [id, e] of Object.entries(profile.topics)) {
      if (interest.rated[id] === 1 || (e.o || 0) >= 2 || (e.k || 0) > 0) followed++;
    }
    return { recorded: Object.keys(profile.topics).length, followed };
  }

  // src/topic-dom.ts
  function intOf(el) {
    if (!el) return void 0;
    const n = parseInt((el.textContent || "").replace(/[^\d]/g, ""), 10);
    return Number.isFinite(n) ? n : void 0;
  }
  function normalizeTags(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (typeof item === "string") {
        const name = item.trim();
        if (name && !out.some((t) => t.name === name)) out.push({ name });
        continue;
      }
      if (item && typeof item === "object") {
        const rec = item;
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        if (name && !out.some((t) => t.name === name)) {
          out.push({ name, slug: typeof rec.slug === "string" ? rec.slug : void 0 });
        }
      }
    }
    return out;
  }
  function topicIdFromHref(href) {
    const m = /(?:^|\/)t\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/.exec(href);
    if (!m) return null;
    const id = parseInt(m[1], 10);
    return Number.isFinite(id) ? id : null;
  }
  function topicRows() {
    const out = [];
    document.querySelectorAll("[data-topic-id]").forEach((el) => {
      if (el.matches("a, button, input, textarea, select")) return;
      if (el.parentElement?.closest("[data-topic-id]")) return;
      if (!el.querySelector('a.raw-topic-link, a.title, .topic-list-item-title, a[href*="/t/"]')) return;
      out.push(el);
    });
    return out;
  }
  function getDomTopic(row) {
    const id = parseInt(row.getAttribute("data-topic-id") || "", 10);
    if (!Number.isFinite(id)) return null;
    const titleEl = row.querySelector("a.raw-topic-link, a.title, .topic-list-item-title");
    const title = (titleEl?.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) return null;
    const catAttr = row.getAttribute("data-category-id");
    const categoryId = catAttr ? parseInt(catAttr, 10) : 0;
    const tags = [];
    row.querySelectorAll("a.discourse-tag").forEach((a) => {
      const name = a.getAttribute("data-tag-name") || (a.textContent || "").trim();
      if (name && !tags.some((t) => t.name === name)) tags.push({ name });
    });
    const replies = intOf(row.querySelector(".posts .number, .posts-map .number"));
    const views = intOf(row.querySelector(".views .number"));
    return {
      id,
      title,
      category_id: Number.isFinite(categoryId) ? categoryId : 0,
      tags,
      posts_count: replies != null ? replies + 1 : void 0,
      views
    };
  }
  function getTopicFromDocument() {
    const urlId = topicIdFromHref(location.pathname);
    let raw = null;
    try {
      const script = document.querySelector("script#data-preloaded");
      if (script?.textContent) {
        const outer = JSON.parse(script.textContent);
        const topicRaw = outer.topic;
        raw = typeof topicRaw === "string" ? JSON.parse(topicRaw) : topicRaw;
      }
    } catch {
      raw = null;
    }
    const rec = raw && typeof raw === "object" ? raw : {};
    const parsedId = typeof rec.id === "number" ? rec.id : urlId;
    if (!parsedId || !Number.isFinite(parsedId)) return null;
    let title = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!title) {
      title = (document.querySelector("#topic-title h1, .topic-title h1, h1")?.textContent || "").replace(/\s+/g, " ").trim();
    }
    if (!title) {
      title = (document.title || "").replace(/\s*[-|–]\s*linux\.do.*$/i, "").trim();
    }
    if (!title) return null;
    const categoryId = typeof rec.category_id === "number" ? rec.category_id : 0;
    let tags = normalizeTags(rec.tags);
    if (!tags.length) {
      tags = Array.from(document.querySelectorAll("a.discourse-tag")).map((a) => ({
        name: (a.getAttribute("data-tag-name") || a.textContent || "").trim()
      })).filter((t) => t.name);
    }
    const posts = typeof rec.posts_count === "number" ? rec.posts_count : void 0;
    const views = typeof rec.views === "number" ? rec.views : void 0;
    return { id: parsedId, title, category_id: categoryId, tags, posts_count: posts, views };
  }

  // src/ui/interest-row.ts
  function clearRowMarks(row) {
    row.querySelector(".ldf-interest-wrap")?.remove();
    row.classList.remove("ldf-folded");
    delete row.dataset.ldfRowKey;
    delete row.dataset.ldfSeenUpdated;
  }
  function makeButton(value, label, cls, rating, topicId) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ldf-interest-btn ${cls}`;
    btn.dataset.ldfInterest = String(value);
    btn.dataset.ldfTopicId = String(topicId);
    btn.textContent = label;
    btn.title = value > 0 ? "多推荐这类主题（只保存在本地）" : "少推荐这类主题（只保存在本地）";
    if (rating !== 0) {
      btn.disabled = true;
      if (rating === value) btn.classList.add("ldf-on");
    }
    return btn;
  }
  function makeSeenChip(state) {
    const chip = document.createElement("span");
    chip.className = `ldf-seen-chip${state.kind === "updated" ? " ldf-seen-new" : ""}`;
    if (state.kind === "updated") {
      chip.textContent = state.followed ? `${state.newReplies} 条新回复` : `刷过 · ${state.newReplies} 条新回复`;
      chip.title = state.followed ? `你关注过这条主题，自上次刷过后新增 ${state.newReplies} 条回复` : `已刷过，之后新增 ${state.newReplies} 条回复；已收进「已刷过」，可在列表顶部展开`;
    } else {
      chip.textContent = "刷过";
      chip.title = "你已经在列表里刷到过这条主题；折叠只是收起，不会删除";
    }
    return chip;
  }
  function decorateRow(row, topic, cfg, map = null, opts = {}) {
    const interestOn = interestRuntimeActive(cfg);
    const seenOn = seenRuntimeActive(cfg);
    if (!interestOn && !seenOn) {
      clearRowMarks(row);
      return;
    }
    const interest = loadInterestProfile();
    const seenProfile = loadSeenProfile();
    const rating = interest.rated[String(topic.id)] || 0;
    const seenState = seenOn ? seenStateFor(topic, seenProfile, interest) : null;
    const fold = Boolean(seenState?.fold && seenFoldActive(cfg) && opts.allowFold !== false && !seenJustNow(topic.id));
    const key = [
      interestOn ? `${interest.mode}:${interest.events}:${rating}` : "i0",
      seenState ? `s${seenProfile.mode}:${seenState.kind}:${seenState.newReplies}:${seenState.followed}:${fold}` : "s0"
    ].join("|");
    if (row.dataset.ldfRowKey === key && row.querySelector(".ldf-interest-wrap")) {
      row.classList.toggle("ldf-folded", fold);
      return;
    }
    const titleEl = row.querySelector("a.raw-topic-link, a.title, .topic-list-item-title");
    const anchor = titleEl?.closest("a") ?? titleEl;
    if (!anchor?.parentElement) {
      clearRowMarks(row);
      return;
    }
    row.querySelector(".ldf-interest-wrap")?.remove();
    const wrap = document.createElement("span");
    wrap.className = "ldf-interest-wrap";
    if (interestOn) {
      const scored = scoreTopic(topic, cfg.lexicons, interest, map);
      if (interestReady(interest) && Math.abs(scored.score) >= 2.5) {
        const badge = document.createElement("span");
        badge.className = `ldf-interest-badge${scored.score < 0 ? " ldf-interest-cold" : ""}`;
        badge.textContent = scored.score < 0 ? "少看" : "为你推荐";
        badge.title = formatInterestReason(scored);
        wrap.appendChild(badge);
      }
    }
    if (seenState && seenState.kind !== "new") wrap.appendChild(makeSeenChip(seenState));
    if (interestOn) {
      const actions = document.createElement("span");
      actions.className = "ldf-interest-actions";
      actions.appendChild(makeButton(1, "感兴趣", "like", rating, topic.id));
      actions.appendChild(makeButton(-1, "少看", "dislike", rating, topic.id));
      wrap.appendChild(actions);
    }
    if (!wrap.childNodes.length) {
      clearRowMarks(row);
      return;
    }
    anchor.insertAdjacentElement("afterend", wrap);
    row.dataset.ldfRowKey = key;
    row.classList.toggle("ldf-folded", fold);
    if (seenState?.kind === "updated") row.dataset.ldfSeenUpdated = "1";
    else delete row.dataset.ldfSeenUpdated;
  }

  // src/intercept.ts
  var BUCKET_MAX = 1e3;
  var TOPIC_CACHE_MAX = 4e3;
  var buckets = /* @__PURE__ */ new Map();
  var pageHighlights = /* @__PURE__ */ new Map();
  var topicCache = /* @__PURE__ */ new Map();
  var seenPage = /* @__PURE__ */ new Map();
  var seenSig = "";
  var currentPage = pageContext(location.href);
  var host = null;
  var nativeFetch = null;
  var preloadDone = false;
  var preloadObserver = null;
  var domRaf = 0;
  function bucketFor(key) {
    let b = buckets.get(key);
    if (!b) {
      b = { map: /* @__PURE__ */ new Map(), order: [] };
      buckets.set(key, b);
    }
    return b;
  }
  function rememberTopic(topic) {
    if (!topic || typeof topic.id !== "number" || !Number.isFinite(topic.id)) return;
    topicCache.delete(topic.id);
    topicCache.set(topic.id, topic);
    if (topicCache.size > TOPIC_CACHE_MAX) {
      const first = topicCache.keys().next().value;
      if (typeof first === "number") topicCache.delete(first);
    }
  }
  function topicForRow(row, id) {
    return topicCache.get(id) ?? getDomTopic(row);
  }
  function addToBucket(key, entry) {
    const b = bucketFor(key);
    if (b.map.has(entry.topic.id)) return false;
    b.map.set(entry.topic.id, entry);
    b.order.push(entry.topic.id);
    while (b.order.length > BUCKET_MAX) {
      const old = b.order.shift();
      b.map.delete(old);
    }
    return true;
  }
  function currentFilteredEntries() {
    const b = buckets.get(currentPage.key);
    if (!b) return [];
    const out = [];
    for (const id of b.order) {
      const e = b.map.get(id);
      if (e) out.push(e);
    }
    return out;
  }
  function filteredCount() {
    return buckets.get(currentPage.key)?.map.size ?? 0;
  }
  function currentSeenEntries() {
    const m = seenPage.get(currentPage.key);
    return m ? Array.from(m.values()) : [];
  }
  function forgetSeenTopic(id) {
    forgetSeen(id);
    seenPage.get(currentPage.key)?.delete(id);
    seenSig = "";
    window.dispatchEvent(new Event("ldf:seen"));
    scheduleDomPass();
  }
  function commitSeenPage(key, next) {
    const sig = `${key}|` + Array.from(next.values()).map((e) => `${e.topic.id}:${e.state.kind}:${e.state.newReplies}:${e.state.fold}`).join(",");
    const isCurrent = key === currentPage.key;
    if (isCurrent && sig === seenSig) return;
    if (!seenPage.has(key) && seenPage.size >= 50) {
      const first = seenPage.keys().next().value;
      if (typeof first === "string") seenPage.delete(first);
    }
    seenPage.set(key, next);
    if (!isCurrent) return;
    seenSig = sig;
    window.dispatchEvent(new Event("ldf:seen"));
  }
  function getCurrentPage() {
    return currentPage;
  }
  function needsPayload(pg, cfg) {
    if (!host || !isFilterablePage(pg)) return false;
    return pageHasActiveRule(host.getState(), pg) || interestSortActive(cfg) || seenFoldActive(cfg);
  }
  function syncCurrentPage() {
    const next = pageContext(location.href);
    if (next.key !== currentPage.key) clearSeenJustNow();
    currentPage = next;
  }
  function processTopicList(pg, obj) {
    if (!host) return null;
    const rec = obj;
    const tl = rec.topic_list;
    if (!tl || !Array.isArray(tl.topics)) return null;
    const state = host.getState();
    const cfg = host.getConfig();
    const preview = cfg.filterMode === "preview";
    const ctx = createDecideCtx(cfg.lexicons, cfg.exemptions);
    const highlights = [];
    const body = [];
    const previewFiltered = [];
    let filtered = 0;
    for (const raw of tl.topics) {
      const topic = raw;
      if (!topic || typeof topic.id !== "number") {
        body.push(topic);
        continue;
      }
      rememberTopic(topic);
      const d = decide(topic, state, pg, ctx);
      if (d.kind === "filter") {
        addToBucket(pg.key, { topic, ruleName: d.rule.name, reason: d.reason });
        filtered++;
        if (preview) previewFiltered.push(topic);
        if (cfg.debug) host.log("过滤", topic.title, "=>", d.rule.name, d.reason);
      } else if (d.kind === "highlight") {
        highlights.push({ topic, color: d.color, rank: d.ruleIndex });
        if (cfg.debug) host.log("高亮", topic.title, "=>", d.rule.name, d.reason);
      } else {
        body.push(topic);
      }
    }
    if (interestSortActive(cfg) && body.length > 1) {
      const profile = loadInterestProfile();
      const map = host.getCatMap();
      const ranked = body.map((topic) => ({ topic, score: scoreTopic(topic, cfg.lexicons, profile, map).score })).sort((a, b) => b.score - a.score);
      body.splice(0, body.length, ...ranked.map((x) => x.topic));
    }
    const folded = [];
    if (seenFoldActive(cfg) && body.length) {
      const keep = [];
      for (const topic of body) {
        if (seenStateFor(topic).fold) folded.push(topic);
        else keep.push(topic);
      }
      body.splice(0, body.length, ...keep);
    }
    if (seenRuntimeActive(cfg)) {
      const prev = seenPage.get(pg.key);
      const next = prev ? new Map(prev) : /* @__PURE__ */ new Map();
      for (const topic of [...body, ...folded]) {
        if (!topic || typeof topic.id !== "number") continue;
        const st = seenStateFor(topic);
        if (st.kind !== "new") next.set(topic.id, { topic, state: st });
      }
      commitSeenPage(pg.key, next);
    }
    highlights.sort((a, b) => a.rank - b.rank);
    if (highlights.length) {
      let hlMap = pageHighlights.get(pg.key);
      if (!hlMap) {
        hlMap = /* @__PURE__ */ new Map();
        pageHighlights.set(pg.key, hlMap);
      }
      for (const h of highlights) hlMap.set(h.topic.id, h.color);
    }
    tl.topics = [...highlights.map((h) => h.topic), ...body, ...folded, ...previewFiltered];
    if (filtered > 0) {
      host.onBucketChange();
      if (pg.key === currentPage.key) scheduleDomPass();
    }
    return { kept: body.length, filtered, highlights: highlights.length };
  }
  function looksLikeTopicList(text) {
    return text.indexOf('"topic_list"') !== -1 && text.indexOf('"topics"') !== -1;
  }
  function scheduleDomPass() {
    if (domRaf) return;
    domRaf = requestAnimationFrame(() => {
      domRaf = 0;
      domPass();
    });
  }
  var domDecided = /* @__PURE__ */ new Map();
  function decidedFor(key) {
    let m = domDecided.get(key);
    if (!m) {
      m = /* @__PURE__ */ new Map();
      domDecided.set(key, m);
    }
    return m;
  }
  function hideRow(row) {
    if (row.dataset.ldfHidden) return;
    row.dataset.ldfHidden = "1";
    row.style.display = "none";
  }
  function markPreviewRow(row, reason) {
    if (row.classList.contains("ldf-would-filter")) return;
    row.classList.add("ldf-would-filter");
    row.dataset.ldfWouldFilter = "1";
    row.title = reason ? `预览：开启降噪后将被过滤 · ${reason}` : "预览：开启降噪后将被过滤";
  }
  function paintRow(row, color) {
    if (!row.classList.contains("ldf-highlight")) row.classList.add("ldf-highlight");
    row.style.setProperty("--ldf-hl", color);
  }
  function domPass() {
    if (!host) return;
    const cfg = host.getConfig();
    if (!cfg.masterEnabled) return;
    const preview = cfg.filterMode === "preview";
    const state = host.getState();
    const hasRules = pageHasActiveRule(state, currentPage);
    const interestOn = interestRuntimeActive(cfg);
    const seenOn = seenRuntimeActive(cfg);
    const hasRowMarks = Boolean(document.querySelector(".ldf-interest-wrap, .ldf-seen-chip, .ldf-folded"));
    if (!hasRules && !interestOn && !seenOn && !hasRowMarks) return;
    if (!isFilterablePage(currentPage)) return;
    const bucket = buckets.get(currentPage.key);
    const hlMap = pageHighlights.get(currentPage.key);
    const decided = decidedFor(currentPage.key);
    const ctx = createDecideCtx(cfg.lexicons, cfg.exemptions);
    const map = host.getCatMap();
    let bucketChanged = false;
    const nextSeen = /* @__PURE__ */ new Map();
    const decorate = (row, topic, allowFold = true) => {
      if (!topic) {
        clearRowMarks(row);
        return;
      }
      decorateRow(row, topic, cfg, map, { allowFold });
    };
    const trackSeen = (topic) => {
      if (!seenOn || !topic) return;
      const st = seenStateFor(topic);
      if (st.kind !== "new") nextSeen.set(topic.id, { topic, state: st });
    };
    const rows = topicRows();
    for (const row of rows) {
      const id = parseInt(row.getAttribute("data-topic-id") || "", 10);
      if (!Number.isFinite(id)) continue;
      if (bucket?.map.has(id)) {
        const entry = bucket.map.get(id);
        if (preview) {
          markPreviewRow(row, `${entry.ruleName}${entry.reason ? ` · ${entry.reason}` : ""}`);
          decorate(row, entry.topic);
        } else {
          hideRow(row);
          clearRowMarks(row);
        }
        continue;
      }
      if (hlMap?.has(id)) {
        paintRow(row, hlMap.get(id));
        decorate(row, topicForRow(row, id), false);
        continue;
      }
      const known = decided.get(id);
      if (known) {
        if (known.kind === "filter") {
          if (preview) {
            markPreviewRow(row, "");
            decorate(row, topicForRow(row, id));
          } else {
            hideRow(row);
            clearRowMarks(row);
          }
        } else if (known.kind === "highlight") {
          paintRow(row, known.color || "#1ca551");
          decorate(row, topicForRow(row, id), false);
        } else {
          const topic2 = topicForRow(row, id);
          decorate(row, topic2);
          trackSeen(topic2);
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
      if (d.kind === "filter") {
        decided.set(id, { kind: "filter" });
        addToBucket(currentPage.key, { topic, ruleName: d.rule.name, reason: d.reason });
        bucketChanged = true;
        if (preview) {
          markPreviewRow(row, `${d.rule.name}${d.reason ? ` · ${d.reason}` : ""}`);
          decorate(row, topic);
        } else {
          hideRow(row);
          clearRowMarks(row);
        }
        if (cfg.debug) host?.log("DOM兜底过滤", topic.title, "=>", d.rule.name, d.reason);
      } else if (d.kind === "highlight") {
        decided.set(id, { kind: "highlight", color: d.color });
        let m = pageHighlights.get(currentPage.key);
        if (!m) {
          m = /* @__PURE__ */ new Map();
          pageHighlights.set(currentPage.key, m);
        }
        m.set(id, d.color);
        paintRow(row, d.color);
        decorate(row, topic, false);
      } else {
        decided.set(id, { kind: "keep" });
        decorate(row, topic);
        trackSeen(topic);
      }
    }
    if (!seenOn) commitSeenPage(currentPage.key, /* @__PURE__ */ new Map());
    else if (rows.length > 0) commitSeenPage(currentPage.key, nextSeen);
    if (bucketChanged) host.onBucketChange();
  }
  function applyCategoryMap(map) {
    if (!host) return;
    host.setCatMap(map);
    host.onCatMapReady();
    domDecided.clear();
    scheduleDomPass();
  }
  function rewritePreload(script) {
    if (!host || preloadDone) return;
    const text = script.textContent;
    if (!text || text.indexOf('"topic_list"') === -1) return;
    try {
      const outer = JSON.parse(text);
      const siteRaw = outer.site;
      if (siteRaw) {
        const site = typeof siteRaw === "string" ? JSON.parse(siteRaw) : siteRaw;
        const map = buildCategoryMap(site?.categories);
        if (map) applyCategoryMap(map);
      }
      const pg = pageContext(location.href);
      currentPage = pg;
      if (needsPayload(pg, host.getConfig())) {
        const tlRaw = outer.topic_list;
        const tl = typeof tlRaw === "string" ? JSON.parse(tlRaw) : tlRaw;
        const r = processTopicList(pg, { topic_list: tl });
        if (r && typeof tlRaw === "string") outer.topic_list = JSON.stringify(tl);
        if (r) host.log("预载改写", pg.key, r);
      }
      script.textContent = JSON.stringify(outer);
      preloadDone = true;
      preloadObserver?.disconnect();
      preloadObserver = null;
    } catch (e) {
      host.log("预载改写失败", e);
    }
  }
  function hookPreload() {
    const existing = document.querySelector("script#data-preloaded");
    if (existing) rewritePreload(existing);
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
          if (node.matches("script#data-preloaded")) rewritePreload(node);
          else {
            const s = node.querySelector("script#data-preloaded");
            if (s) rewritePreload(s);
          }
        }
      }
    });
    preloadObserver.observe(document.documentElement || document, { childList: true, subtree: true });
  }
  function copyResponseMeta(target, source) {
    try {
      Object.defineProperty(target, "url", { value: source.url, configurable: true });
      Object.defineProperty(target, "redirected", { value: source.redirected, configurable: true });
      Object.defineProperty(target, "type", { value: source.type, configurable: true });
    } catch {
    }
  }
  function hookFetch() {
    if (typeof nativeFetch !== "function") return;
    const native = nativeFetch;
    window.fetch = function(input, init) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pg = pageContext(url);
      if (!host || !needsPayload(pg, host.getConfig())) {
        return native.apply(this, [input, init]);
      }
      return native.apply(this, [input, init]).then((resp) => {
        const ct = resp.headers.get("content-type") || "";
        if (ct.indexOf("json") === -1) return resp;
        return resp.clone().text().then((text) => {
          if (!looksLikeTopicList(text)) return resp;
          try {
            const obj = JSON.parse(text);
            const r = processTopicList(pg, obj);
            if (!r) return resp;
            const headers = new Headers(resp.headers);
            headers.delete("content-length");
            headers.delete("content-encoding");
            const rebuilt = new Response(JSON.stringify(obj), {
              status: resp.status,
              statusText: resp.statusText,
              headers
            });
            copyResponseMeta(rebuilt, resp);
            return rebuilt;
          } catch (e) {
            host?.log("fetch 过滤失败", e);
            return resp;
          }
        });
      });
    };
  }
  function hookXHR() {
    const XHR = window.XMLHttpRequest;
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    const descText = Object.getOwnPropertyDescriptor(XHR.prototype, "responseText");
    const descResp = Object.getOwnPropertyDescriptor(XHR.prototype, "response");
    if (!descText) return;
    const install = (xhr) => {
      if (xhr.__ldfHooked) return;
      xhr.__ldfHooked = true;
      try {
        Object.defineProperty(xhr, "responseText", {
          configurable: true,
          get() {
            const orig = descText.get?.call(xhr);
            const pg = xhr.__ldfPg;
            if (!pg || xhr.readyState !== 4) return orig;
            if (xhr.__ldfCache !== void 0) return xhr.__ldfCache;
            if (!looksLikeTopicList(orig)) {
              xhr.__ldfCache = orig;
              return orig;
            }
            try {
              const obj = JSON.parse(orig);
              const r = processTopicList(pg, obj);
              xhr.__ldfCache = r ? JSON.stringify(obj) : orig;
            } catch (e) {
              host?.log("XHR 过滤失败", e);
              xhr.__ldfCache = orig;
            }
            return xhr.__ldfCache ?? orig;
          }
        });
        if (descResp) {
          Object.defineProperty(xhr, "response", {
            configurable: true,
            get() {
              if (xhr.responseType === "" || xhr.responseType === "text") return xhr.responseText;
              const raw = descResp.get?.call(xhr);
              const pg = xhr.__ldfPg;
              if (!pg || xhr.readyState !== 4 || xhr.responseType !== "json" || !raw || typeof raw !== "object") {
                return raw;
              }
              if (xhr.__ldfResp !== void 0) return xhr.__ldfResp;
              try {
                processTopicList(pg, raw);
              } catch (e) {
                host?.log("XHR JSON 过滤失败", e);
              }
              xhr.__ldfResp = raw;
              return raw;
            }
          });
        }
      } catch (e) {
        host?.log("XHR responseText 劫持失败", e);
      }
    };
    XHR.prototype.open = function(method, url, ...rest) {
      this.__ldfUrl = String(url);
      delete this.__ldfCache;
      delete this.__ldfResp;
      this.__ldfPg = null;
      return open.apply(this, [method, url, ...rest]);
    };
    XHR.prototype.send = function(...args) {
      const pg = pageContext(this.__ldfUrl || "");
      this.__ldfPg = host && needsPayload(pg, host.getConfig()) ? pg : null;
      if (this.__ldfPg) install(this);
      return send.apply(this, args);
    };
  }
  function hookDom() {
    const observer = new MutationObserver(() => scheduleDomPass());
    const start = () => observer.observe(document.body, { childList: true, subtree: true });
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
  }
  function hookHistory() {
    const notifyPageChange = () => {
      syncCurrentPage();
      host?.onPageChange();
      scheduleDomPass();
    };
    const wrap = (fn) => function(...args) {
      const r = fn.apply(this, args);
      notifyPageChange();
      return r;
    };
    history.pushState = wrap(history.pushState);
    history.replaceState = wrap(history.replaceState);
    window.addEventListener("popstate", notifyPageChange);
  }
  async function ensureCatMapFallback(h) {
    if (h.getCatMap()) return;
    try {
      const resp = await (nativeFetch || fetch)("/site.json", { headers: { Accept: "application/json" } });
      const site = await resp.json();
      const map = buildCategoryMap(site?.categories);
      if (map) {
        applyCategoryMap(map);
        h.log("已从 /site.json 载入板块映射");
      }
    } catch (e) {
      h.log("拉取 /site.json 失败", e);
    }
  }
  async function installInterceptors(h) {
    host = h;
    nativeFetch = window.fetch ? window.fetch.bind(window) : null;
    hookFetch();
    hookXHR();
    hookPreload();
    hookDom();
    hookHistory();
    window.addEventListener("ldf:refresh", scheduleDomPass);
    syncCurrentPage();
    const boot2 = () => {
      if (!preloadDone) {
        const s = document.querySelector("script#data-preloaded");
        if (s) rewritePreload(s);
      }
      void ensureCatMapFallback(h);
      scheduleDomPass();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot2, { once: true });
    else boot2();
  }

  // src/lexicons.ts
  var ASK_WORDS = [
    "求助",
    "求推荐",
    "求教",
    "求问",
    "求救",
    "求方案",
    "求个",
    "求解",
    "请教",
    "请问",
    "咨询",
    "问一下",
    "想问",
    "想请教",
    "问问",
    "不懂就问",
    "寻求",
    "有没有",
    "有人知道",
    "有人用过",
    "谁知道",
    "谁能",
    "哪位",
    "大佬",
    "大佬们",
    "各位佬",
    "佬们",
    "高手",
    "大神",
    "彦祖",
    "怎么",
    "怎么办",
    "咋办",
    "咋弄",
    "如何",
    "如何选",
    "该如何",
    "该选",
    "选哪个",
    "哪个好",
    "哪种",
    "该不该",
    "要不要",
    "值不值",
    "划算吗",
    "值得吗",
    "是不是",
    "能不能",
    "可不可以",
    "可以吗",
    "行不行",
    "对吗",
    "对不对",
    "正常吗",
    "合理吗",
    "靠谱吗",
    "好使吗",
    "能用吗",
    "怎么样",
    "为什么",
    "为啥",
    "急",
    "在线等",
    "有偿",
    "悬赏",
    "推荐",
    "建议",
    "方案",
    "支招"
  ];
  var BUZZ_WORDS = [
    "账号",
    "账户",
    "小号",
    "主号",
    "号商",
    "独享",
    "共享",
    "拼车",
    "开车",
    "上车",
    "车位",
    "发车",
    "订阅",
    "续费",
    "充值",
    "白嫖",
    "薅",
    "羊毛",
    "额度",
    "降智",
    "封号",
    "被封",
    "风控",
    "砍单",
    "退订",
    "退款",
    "折扣",
    "卡密",
    "兑换码",
    "邀请码",
    "邀请链接",
    "优惠",
    "优惠券",
    "价格",
    "涨价",
    "降价",
    "性价比",
    "采购",
    "购买",
    "买号",
    "卖号",
    "出号",
    "收号",
    "代购",
    "代充",
    "kyc",
    "实名",
    "身份证",
    "护照",
    "手机号",
    "接码",
    "验证码",
    "邮箱",
    "银行卡",
    "支付",
    "绑定",
    "解绑",
    "注册",
    "注销",
    "老号",
    "新号",
    "免费号",
    "试用",
    "中转",
    "镜像",
    "套餐",
    "会员",
    "vip",
    "代理",
    "机场",
    "节点",
    "梯子",
    "流量",
    "包月",
    "包年"
  ];
  var SHIELD_WORDS = [
    "开源",
    "已开源",
    "开源项目",
    "github",
    "gitlab",
    "gitee",
    "repo",
    "仓库",
    "源码",
    "项目地址",
    "发布",
    "上线",
    "自荐",
    "分享",
    "教程",
    "指南",
    "文档",
    "手册",
    "攻略",
    "踩坑",
    "避坑",
    "实测",
    "测评",
    "评测",
    "对比",
    "复盘",
    "总结",
    "原理",
    "深入",
    "解析",
    "剖析",
    "分析",
    "架构",
    "设计",
    "实现",
    "从零",
    "手把手",
    "保姆级",
    "复现",
    "论文",
    "翻译",
    "更新日志",
    "更新",
    "版本",
    "release",
    "changelog",
    "pr",
    "issue",
    "bug",
    "修复",
    "优化",
    "性能",
    "部署",
    "docker",
    "自建",
    "自部署",
    "自动化",
    "插件",
    "扩展",
    "工具",
    "脚本",
    "小工具",
    "工作流",
    "mcp",
    "最佳实践",
    "案例",
    "经验"
  ];
  function defaultLexicons() {
    return {
      ask: [...ASK_WORDS],
      buzz: [...BUZZ_WORDS],
      shield: [...SHIELD_WORDS]
    };
  }

  // src/presets.ts
  var RULE_COLORS = ["#1ca551", "#099dd7", "#e45735", "#f5bf03", "#fa6c8d"];
  function defaultPresets() {
    return [
      {
        id: "preset-tag-pure",
        name: "纯水标签硬过滤",
        preset: true,
        enabled: true,
        mode: "filter",
        shieldable: false,
        when: { tagsAny: ["纯水", "灌水", "无意义"] }
      },
      {
        id: "preset-tag-promo",
        name: "推广/福利标签过滤",
        preset: true,
        enabled: true,
        mode: "filter",
        when: { tagsAny: ["公益推广", "广告", "抽奖"] }
      },
      {
        id: "preset-dev-ask",
        name: "开发调优·求助降噪",
        preset: true,
        enabled: true,
        mode: "filter",
        when: { categoryNames: ["开发调优"], minAsk: 2 }
      },
      {
        id: "preset-ai-ask",
        name: "AI标签·求助降噪",
        preset: true,
        enabled: true,
        mode: "filter",
        when: { tagsAny: ["人工智能", "快问快答"], minAsk: 1 }
      },
      {
        id: "preset-account-ask",
        name: "账号/消费咨询降噪",
        preset: true,
        enabled: true,
        mode: "filter",
        when: { minAsk: 1, minBuzz: 1 }
      },
      {
        id: "preset-buzz-stack",
        name: "主题词堆叠降噪",
        preset: true,
        enabled: true,
        mode: "filter",
        when: { minBuzz: 2, titleMaxLen: 24 }
      },
      {
        id: "preset-short-ask",
        name: "短问句降噪（谨慎）",
        preset: true,
        enabled: false,
        mode: "filter",
        when: { categoryNames: ["开发调优", "搞七捻三"], minAsk: 1, titleMaxLen: 14 }
      },
      {
        id: "preset-shield-word",
        name: "优质信号保护高亮",
        preset: true,
        enabled: true,
        mode: "highlight",
        color: "#1ca551",
        when: { minShield: 1 }
      },
      {
        id: "preset-shield-tag",
        name: "开源/教程标签保护高亮",
        preset: true,
        enabled: true,
        mode: "highlight",
        color: "#099dd7",
        when: { tagsAny: ["开源", "开源项目", "教程", "分享", "资源分享"] }
      }
    ];
  }
  function newRuleId() {
    return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  // src/store.ts
  var KEY3 = "ldf_config_v1";
  var CONFIG_VERSION = 1;
  var cached3 = null;
  function readRaw3() {
    try {
      if (typeof GM_getValue === "function") return GM_getValue(KEY3, null);
    } catch {
    }
    try {
      const s = localStorage.getItem(KEY3);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  }
  function writeRaw3(cfg) {
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(KEY3, cfg);
        return;
      }
    } catch {
    }
    try {
      localStorage.setItem(KEY3, JSON.stringify(cfg));
    } catch {
    }
  }
  function normalizeExemptions(x) {
    const e = x ?? {};
    return {
      topicIds: Array.isArray(e.topicIds) ? e.topicIds.filter((n) => typeof n === "number") : [],
      titleKeywords: Array.isArray(e.titleKeywords) ? e.titleKeywords.filter((s) => typeof s === "string") : []
    };
  }
  function normalizeLexicons(x) {
    const def = defaultLexicons();
    const l = x ?? {};
    const pick = (v, d) => Array.isArray(v) ? v.filter((s) => typeof s === "string" && s.trim().length > 0) : d;
    return { ask: pick(l.ask, def.ask), buzz: pick(l.buzz, def.buzz), shield: pick(l.shield, def.shield) };
  }
  function strArray(v) {
    if (!Array.isArray(v)) return void 0;
    const out = v.filter((s) => typeof s === "string" && s.trim().length > 0);
    return out.length ? out : void 0;
  }
  function nonNegNumber(v) {
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : void 0;
  }
  function normalizeWhen(x) {
    if (!x || typeof x !== "object") return void 0;
    const w = x;
    const out = {};
    const categoryNames = strArray(w.categoryNames);
    if (categoryNames) out.categoryNames = categoryNames;
    const tagsAny = strArray(w.tagsAny);
    if (tagsAny) out.tagsAny = tagsAny;
    const tagsNone = strArray(w.tagsNone);
    if (tagsNone) out.tagsNone = tagsNone;
    const minAsk = nonNegNumber(w.minAsk);
    if (minAsk != null) out.minAsk = minAsk;
    const minBuzz = nonNegNumber(w.minBuzz);
    if (minBuzz != null) out.minBuzz = minBuzz;
    const minShield = nonNegNumber(w.minShield);
    if (minShield != null) out.minShield = minShield;
    const titleMaxLen = nonNegNumber(w.titleMaxLen);
    if (titleMaxLen != null) out.titleMaxLen = titleMaxLen;
    const titleMinLen = nonNegNumber(w.titleMinLen);
    if (titleMinLen != null) out.titleMinLen = titleMinLen;
    const titleRegexAny = strArray(w.titleRegexAny);
    if (titleRegexAny) out.titleRegexAny = titleRegexAny;
    return out;
  }
  function normalizeScope(x) {
    if (!x || typeof x !== "object") return void 0;
    const s = x;
    if (s.type === "home") return { type: "home" };
    if (s.type === "category") {
      const ids = Array.isArray(s.categoryIds) ? s.categoryIds.filter((n) => typeof n === "number" && Number.isFinite(n)) : [];
      return { type: "category", categoryIds: ids, includeHome: s.includeHome === true };
    }
    return { type: "global" };
  }
  var HEX_COLOR = /^#[0-9a-f]{6}$/i;
  function normalizeRule(r) {
    const out = {
      id: r.id,
      name: typeof r.name === "string" && r.name.trim() ? r.name : "未命名规则",
      mode: r.mode === "highlight" ? "highlight" : "filter",
      enabled: r.enabled !== false
    };
    if (r.preset === true) out.preset = true;
    if (r.shieldable === false) out.shieldable = false;
    if (typeof r.color === "string" && HEX_COLOR.test(r.color)) out.color = r.color;
    const scope = normalizeScope(r.scope);
    if (scope) out.scope = scope;
    const when = normalizeWhen(r.when);
    if (when) out.when = when;
    return out;
  }
  function normalizeRules(x) {
    const presets = defaultPresets();
    const raw = Array.isArray(x) ? x : [];
    const valid = raw.filter((r) => {
      if (!r || typeof r !== "object") return false;
      const id = r.id;
      return typeof id === "string" && id.length > 0;
    }).map(normalizeRule);
    const out = [];
    const indexById = /* @__PURE__ */ new Map();
    for (const rule of valid) {
      const at = indexById.get(rule.id);
      if (at === void 0) {
        indexById.set(rule.id, out.length);
        out.push(rule);
      } else {
        out[at] = rule;
      }
    }
    for (const preset of presets) {
      if (!indexById.has(preset.id)) {
        indexById.set(preset.id, out.length);
        out.push(preset);
      }
    }
    return out;
  }
  function createDefaultConfig() {
    return {
      version: CONFIG_VERSION,
      masterEnabled: true,
      debug: false,
      // 新用户先进入预览：不直接隐藏帖子，看清楚判定再开启。
      filterMode: "preview",
      onboardingDone: false,
      rules: defaultPresets(),
      lexicons: defaultLexicons(),
      exemptions: { topicIds: [], titleKeywords: [] }
    };
  }
  function loadConfig() {
    if (cached3) return cached3;
    const raw = readRaw3();
    if (!raw || typeof raw !== "object") {
      cached3 = createDefaultConfig();
      return cached3;
    }
    const r = raw;
    cached3 = {
      version: CONFIG_VERSION,
      masterEnabled: r.masterEnabled !== false,
      debug: r.debug === true,
      // 老版本配置没有这两个字段：保持原有“直接过滤”的行为，不打断老用户。
      filterMode: r.filterMode === "preview" ? "preview" : "active",
      onboardingDone: typeof r.onboardingDone === "boolean" ? r.onboardingDone : true,
      rules: normalizeRules(r.rules),
      lexicons: normalizeLexicons(r.lexicons),
      exemptions: normalizeExemptions(r.exemptions)
    };
    return cached3;
  }
  function saveConfig() {
    if (cached3) writeRaw3(cached3);
  }
  function getConfig() {
    return loadConfig();
  }
  function resetPresets() {
    const cfg = loadConfig();
    cfg.rules = [...cfg.rules.filter((r) => !r.preset), ...defaultPresets()];
    saveConfig();
  }
  function resetLexicons() {
    const cfg = loadConfig();
    cfg.lexicons = defaultLexicons();
    saveConfig();
  }
  function exportJSON() {
    return JSON.stringify(loadConfig(), null, 2);
  }
  function importJSON(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: `JSON 解析失败：${e.message}` };
    }
    if (!parsed || typeof parsed !== "object") return { ok: false, error: "内容不是对象" };
    const r = parsed;
    if (!Array.isArray(r.rules) && !r.lexicons && !r.exemptions) {
      return { ok: false, error: "缺少 rules / lexicons / exemptions 字段" };
    }
    const cfg = loadConfig();
    if (Array.isArray(r.rules)) cfg.rules = normalizeRules(r.rules);
    if (r.lexicons) cfg.lexicons = normalizeLexicons(r.lexicons);
    if (r.exemptions) cfg.exemptions = normalizeExemptions(r.exemptions);
    if (typeof r.masterEnabled === "boolean") cfg.masterEnabled = r.masterEnabled;
    if (typeof r.debug === "boolean") cfg.debug = r.debug;
    if (r.filterMode === "active" || r.filterMode === "preview") cfg.filterMode = r.filterMode;
    if (typeof r.onboardingDone === "boolean") cfg.onboardingDone = r.onboardingDone;
    saveConfig();
    return { ok: true };
  }

  // src/ui/common.ts
  function injectStyles(css) {
    let styleEl = null;
    try {
      styleEl = GM_addStyle(css);
    } catch {
      styleEl = null;
    }
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.textContent = css;
      (document.head || document.documentElement).appendChild(styleEl);
    }
  }
  function escHtml(s) {
    return String(s ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
    );
  }
  function escAttr(s) {
    return escHtml(s);
  }
  function toast(msg, ms = 2800) {
    const parent = document.body || document.documentElement;
    if (!parent) return;
    let host2 = document.getElementById("ldf-toast-host");
    if (!host2) {
      host2 = document.createElement("div");
      host2.id = "ldf-toast-host";
      host2.setAttribute("role", "status");
      host2.setAttribute("aria-live", "polite");
      parent.appendChild(host2);
    }
    const el = document.createElement("div");
    el.className = "ldf-toast";
    el.textContent = msg;
    host2.appendChild(el);
    requestAnimationFrame(() => el.classList.add("ldf-toast-in"));
    setTimeout(() => {
      el.classList.remove("ldf-toast-in");
      setTimeout(() => el.remove(), 250);
    }, ms);
  }
  function splitList(text) {
    return text.split(/[\n,，、]+/).map((s) => s.trim()).filter((s) => s.length > 0);
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => false
      );
    }
    return Promise.resolve(false);
  }
  function trapFocus(container, e) {
    if (e.key !== "Tab") return;
    const focusables = Array.from(
      container.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !container.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !container.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  // src/ui/bucket-bar.ts
  var bar = null;
  var lastHtml = "";
  var raf = 0;
  function buildBar() {
    if (bar) return bar;
    const el = document.createElement("div");
    el.id = "ldf-bucket-bar";
    el.className = "ldf-bucket-bar";
    lastHtml = "";
    el.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      if (btn.dataset.act === "view") {
        app().openDrawer();
        return;
      }
      if (btn.dataset.act === "mode") {
        const cfg = app().getConfig();
        cfg.filterMode = cfg.filterMode === "preview" ? "active" : "preview";
        cfg.onboardingDone = true;
        app().save();
        toast(cfg.filterMode === "active" ? "已开启降噪，正在刷新…" : "已切换为预览，正在显示被过滤主题…");
        setTimeout(() => location.reload(), 120);
      }
    });
    bar = el;
    return el;
  }
  function removeBar() {
    bar?.remove();
    bar = null;
    lastHtml = "";
  }
  function findList() {
    const table = document.querySelector("table.topic-list");
    if (table) return table;
    return document.querySelector(".topic-list");
  }
  function render() {
    const cfg = app().getConfig();
    const page = getCurrentPage();
    const count = filteredCount();
    if (!cfg.masterEnabled || !isFilterablePage(page) || count < 1) {
      removeBar();
      return;
    }
    const list = findList();
    if (!list?.parentElement) {
      removeBar();
      return;
    }
    const contents = list.parentElement;
    const canWrap = contents !== document.body && contents.parentElement != null;
    const host2 = canWrap ? contents.parentElement : contents;
    const anchor = canWrap ? contents : list;
    const preview = cfg.filterMode === "preview";
    const el = buildBar();
    if (el.parentElement !== host2 || el.nextElementSibling !== anchor) {
      try {
        host2.insertBefore(el, anchor);
      } catch {
        removeBar();
        return;
      }
    }
    el.dataset.mode = preview ? "preview" : "active";
    const html = preview ? '<span class="ldf-bucket-main">预览：<b>' + escHtml(count) + '</b> 条主题开启降噪后会被隐藏，目前仅淡化显示</span><span class="ldf-bucket-actions"><button type="button" class="ldf-btn ldf-bucket-btn" data-act="view">查看原因</button><button type="button" class="ldf-btn ldf-primary ldf-bucket-btn" data-act="mode">开启降噪</button></span>' : '<span class="ldf-bucket-main">已过滤 <b>' + escHtml(count) + '</b> 条主题</span><span class="ldf-bucket-actions"><button type="button" class="ldf-btn ldf-bucket-btn" data-act="view">查看原因</button><button type="button" class="ldf-btn ldf-bucket-btn" data-act="mode">先显示</button></span>';
    if (lastHtml !== html) {
      el.innerHTML = html;
      lastHtml = html;
    }
  }
  function scheduleRender() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  }
  function installBucketBar() {
    window.addEventListener("ldf:bucket", scheduleRender);
    window.addEventListener("ldf:page", scheduleRender);
    window.addEventListener("ldf:refresh", scheduleRender);
    window.addEventListener("resize", scheduleRender);
    const observe = () => {
      const mo = new MutationObserver(scheduleRender);
      mo.observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) observe();
    else document.addEventListener("DOMContentLoaded", observe, { once: true });
    scheduleRender();
  }

  // src/ui/seen-view.ts
  var SEEN_OPEN_KEY = "ldf_seen_open";
  function seenOpen() {
    try {
      return sessionStorage.getItem(SEEN_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  }
  function setSeenOpen(open) {
    document.documentElement.classList.toggle("ldf-seen-open", open);
    try {
      if (open) sessionStorage.setItem(SEEN_OPEN_KEY, "1");
      else sessionStorage.removeItem(SEEN_OPEN_KEY);
    } catch {
    }
  }
  function toggleSeenOpen() {
    const next = !seenOpen();
    setSeenOpen(next);
    return next;
  }
  function restoreSeenOpen() {
    setSeenOpen(seenOpen());
  }

  // src/ui/drawer.ts
  var drawer = null;
  var lastFocus = null;
  var activeTab = "filtered";
  function build() {
    if (drawer) return drawer;
    const el = document.createElement("div");
    el.id = "ldf-drawer";
    el.innerHTML = '<div class="ldf-drawer-overlay"></div><div class="ldf-drawer-panel" role="dialog" aria-modal="true" aria-label="主题列表"><div class="ldf-drawer-header"><div class="ldf-drawer-tabs" role="tablist"><button type="button" class="ldf-drawer-tab ldf-on" role="tab" aria-selected="true" data-dtab="filtered">已过滤 <b class="ldf-drawer-count">0</b></button><button type="button" class="ldf-drawer-tab" role="tab" aria-selected="false" data-dtab="seen">已刷过 <b class="ldf-drawer-seen-count">0</b></button></div><button class="ldf-drawer-close" type="button" aria-label="关闭">×</button></div><div class="ldf-drawer-body"></div></div>';
    document.body.appendChild(el);
    drawer = el;
    el.querySelector(".ldf-drawer-overlay")?.addEventListener("click", closeDrawer);
    el.querySelector(".ldf-drawer-close")?.addEventListener("click", closeDrawer);
    el.querySelectorAll("[data-dtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.dtab === "seen" ? "seen" : "filtered";
        if (next === activeTab) return;
        activeTab = next;
        render2();
      });
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeDrawer();
        return;
      }
      trapFocus(el, e);
    });
    return el;
  }
  function syncTabs() {
    if (!drawer) return;
    const filtered = app().getFiltered().length;
    const seen = currentSeenEntries().length;
    const countEl = drawer.querySelector(".ldf-drawer-count");
    const seenEl = drawer.querySelector(".ldf-drawer-seen-count");
    if (countEl) countEl.textContent = String(filtered);
    if (seenEl) seenEl.textContent = String(seen);
    drawer.querySelectorAll("[data-dtab]").forEach((btn) => {
      const on = btn.dataset.dtab === activeTab;
      btn.classList.toggle("ldf-on", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
  }
  function renderFiltered(entries) {
    if (!entries.length) return '<div class="ldf-drawer-empty">当前页面暂无被过滤的主题。</div>';
    const map = app().getCatMap();
    const exemptedIds = app().getConfig().exemptions.topicIds;
    return entries.map((e, i) => {
      const t = e.topic;
      const cat = categoryNameOf(map, t.category_id);
      const catLink = categoryHref(map, t.category_id);
      const tags = (t.tags || []).map((x) => `<span class="ldf-item-badge">${escHtml(x.name)}</span>`).join(" ");
      const replies = Math.max(0, (Number(t.posts_count) || 0) - 1);
      const views = Number(t.views) || 0;
      const exempted = exemptedIds.includes(t.id);
      return '<div class="ldf-item" data-idx="' + i + '"><a class="ldf-item-title" target="_blank" rel="noopener" href="/t/topic/' + t.id + '/1">' + escHtml(t.title) + '</a><div class="ldf-item-meta"><a class="ldf-item-cat" href="' + escAttr(catLink) + '" target="_blank" rel="noopener">' + escHtml(cat) + "</a>" + tags + "<span>回复 " + replies + " · 浏览 " + views + '</span></div><div class="ldf-item-reason">命中「' + escHtml(e.ruleName) + "」" + (e.reason ? ` · ${escHtml(e.reason)}` : "") + '</div><div class="ldf-item-actions"><button type="button" class="ldf-btn ldf-exempt" data-id="' + t.id + '"' + (exempted ? " disabled" : "") + ">" + (exempted ? "已豁免" : "豁免此帖") + "</button></div></div>";
    }).join("");
  }
  function seenStateChip(e) {
    if (e.state.kind === "updated") {
      return `<span class="ldf-seen-chip ldf-seen-new">新回复 ${e.state.newReplies}</span>`;
    }
    return '<span class="ldf-seen-chip">已刷过</span>';
  }
  function renderSeen(entries) {
    const profile = loadSeenProfile();
    const foldMode = profile.mode === "fold";
    const open = seenOpen();
    const folded = entries.filter((e) => e.state.fold).length;
    const toolbar = '<div class="ldf-seen-toolbar"><span class="ldf-hint">' + (foldMode ? `本页刷过 ${entries.length} 条，列表里收起 ${folded} 条` : "当前没有在列表里折叠刷过的主题") + '</span><span class="ldf-seen-toolbar-actions"><button type="button" class="ldf-btn" data-act="seen-toggle">' + (foldMode ? open ? "收起已刷主题" : "展开已刷主题" : "开启列表折叠") + '</button><button type="button" class="ldf-btn" data-act="seen-settings">更多设置</button></span></div>';
    if (!entries.length) {
      return toolbar + '<div class="ldf-drawer-empty">当前页面还没有刷过的主题。<br>在列表里停留一会儿，或打开主题后，它们会出现在这里。</div>';
    }
    const map = app().getCatMap();
    return toolbar + entries.map((e) => {
      const t = e.topic;
      const cat = categoryNameOf(map, t.category_id);
      const catLink = categoryHref(map, t.category_id);
      const tags = (t.tags || []).map((x) => `<span class="ldf-item-badge">${escHtml(x.name)}</span>`).join(" ");
      const replies = Math.max(0, (Number(t.posts_count) || 0) - 1);
      const views = Number(t.views) || 0;
      return '<div class="ldf-item ldf-seen-item" data-id="' + t.id + '"><a class="ldf-item-title" target="_blank" rel="noopener" href="/t/topic/' + t.id + '/1">' + escHtml(t.title) + '</a><div class="ldf-item-meta"><a class="ldf-item-cat" href="' + escAttr(catLink) + '" target="_blank" rel="noopener">' + escHtml(cat) + "</a>" + tags + "<span>回复 " + replies + " · 浏览 " + views + "</span>" + seenStateChip(e) + '</div><div class="ldf-item-actions"><button type="button" class="ldf-btn ldf-seen-restore" data-id="' + t.id + '" title="从刷过记录中移除，这条主题会重新出现在列表里">恢复显示</button></div></div>';
    }).join("");
  }
  function render2() {
    if (!drawer) return;
    syncTabs();
    const body = drawer.querySelector(".ldf-drawer-body");
    const scrollTop = body.scrollTop;
    body.innerHTML = activeTab === "seen" ? renderSeen(currentSeenEntries()) : renderFiltered(app().getFiltered());
    body.scrollTop = scrollTop;
    body.querySelectorAll(".ldf-exempt").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = parseInt(btn.dataset.id || "", 10);
        if (Number.isFinite(id)) {
          app().exemptTopic(id);
          btn.disabled = true;
          btn.textContent = "已豁免";
        }
      });
    });
    body.querySelectorAll(".ldf-seen-restore").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = parseInt(btn.dataset.id || "", 10);
        if (!Number.isFinite(id)) return;
        forgetSeenTopic(id);
        toast("已恢复显示，这条主题会重新出现在列表里");
        render2();
      });
    });
    body.querySelector('[data-act="seen-toggle"]')?.addEventListener("click", () => {
      if (loadSeenProfile().mode === "fold") {
        const open = toggleSeenOpen();
        toast(open ? "已展开刷过的主题" : "已收起刷过的主题");
      } else {
        setSeenMode("fold");
        toast("已开启列表折叠");
        window.dispatchEvent(new Event("ldf:refresh"));
      }
      render2();
    });
    body.querySelector('[data-act="seen-settings"]')?.addEventListener("click", () => {
      closeDrawer();
      app().openSettings("seen");
    });
  }
  function refreshIfOpen() {
    if (drawer?.classList.contains("ldf-on")) render2();
  }
  window.addEventListener("ldf:refresh", refreshIfOpen);
  window.addEventListener("ldf:bucket", refreshIfOpen);
  window.addEventListener("ldf:page", refreshIfOpen);
  window.addEventListener("ldf:seen", refreshIfOpen);
  var savedOverflow = null;
  function openDrawer(tab2 = "filtered") {
    const el = build();
    activeTab = tab2;
    render2();
    if (!el.classList.contains("ldf-on")) {
      lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    el.classList.add("ldf-open");
    if (savedOverflow === null) savedOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => el.classList.add("ldf-on"));
    el.querySelector(".ldf-drawer-close")?.focus();
  }
  function closeDrawer() {
    if (!drawer) return;
    drawer.classList.remove("ldf-on");
    if (savedOverflow !== null) {
      document.body.style.overflow = savedOverflow;
      savedOverflow = null;
    }
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
    lastFocus = null;
    setTimeout(() => {
      if (drawer && !drawer.classList.contains("ldf-on")) drawer.classList.remove("ldf-open");
    }, 200);
  }

  // src/ui/interest-ui.ts
  var PENDING_KEY = "ldf_pending_topic";
  var DWELL_MIN_MS = 5e3;
  var IMPRESSION_TICK_MS = 500;
  function isOwnUi(el) {
    return Boolean(el.closest("#ldf-drawer, #ldf-modal, #ldf-welcome, #ldf-bucket-bar, #ldf-toast-host"));
  }
  function savePending(topic) {
    try {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(topic));
    } catch {
    }
  }
  function takePending(id) {
    try {
      const raw = sessionStorage.getItem(PENDING_KEY);
      if (!raw) return null;
      const topic = JSON.parse(raw);
      if (!topic || topic.id !== id) return null;
      sessionStorage.removeItem(PENDING_KEY);
      return topic;
    } catch {
      return null;
    }
  }
  function pressed(el) {
    return el.classList.contains("liked") || el.classList.contains("has-like") || el.classList.contains("bookmarked") || el.getAttribute("aria-pressed") === "true" || el.dataset.liked === "true" || el.dataset.bookmarked === "true";
  }
  function findRow(el) {
    const row = el.closest("tr[data-topic-id], .topic-list-item[data-topic-id], li[data-topic-id]");
    if (row) return row;
    const holder = el.closest("[data-topic-id]");
    return holder && holder !== el ? holder : null;
  }
  function handleFeedback(target) {
    const btn = target.closest("[data-ldf-interest]");
    if (!btn) return false;
    const row = findRow(btn);
    if (!row) return true;
    const topic = getDomTopic(row);
    if (!topic) return true;
    const value = btn.dataset.ldfInterest === "1" ? 1 : -1;
    const ok = recordInterest(topic, value > 0 ? "interested" : "not-interested");
    toast(ok ? value > 0 ? "已记录：以后多推荐这类主题" : "已记录：以后少推荐这类主题" : "这条主题已经标记过了");
    window.dispatchEvent(new Event("ldf:refresh"));
    return true;
  }
  function handleReaction(target) {
    const like = target.closest(".like, .btn-toggle-like, .toggle-like, [data-like]");
    if (like) {
      if (!pressed(like)) {
        const topic = getTopicFromDocument();
        if (topic) {
          recordInterest(topic, "like");
          markSeen(topic, "like");
        }
      }
      return true;
    }
    const bookmark = target.closest(".bookmark, .btn-toggle-bookmark, .toggle-bookmark, [data-bookmark]");
    if (bookmark) {
      if (!pressed(bookmark)) {
        const topic = getTopicFromDocument();
        if (topic) {
          recordInterest(topic, "bookmark");
          markSeen(topic, "bookmark");
        }
      }
      return true;
    }
    return false;
  }
  function handleTopicOpen(target) {
    const link = target.closest("a[href]");
    if (!link) return;
    const id = topicIdFromHref(link.getAttribute("href") || "");
    if (!id) return;
    const row = findRow(link);
    if (!row) return;
    const topic = getDomTopic(row);
    if (!topic || topic.id !== id) return;
    savePending(topic);
    recordInterest(topic, "open");
    markSeen(topic, "open");
  }
  function setupDwell(signal) {
    const urlId = topicIdFromHref(location.pathname);
    if (!urlId) return;
    const topic = takePending(urlId) || getTopicFromDocument();
    if (!topic) return;
    let activeMs = 0;
    let activeSince = document.visibilityState === "visible" ? Date.now() : 0;
    let recorded = false;
    const pause = () => {
      if (!activeSince) return;
      activeMs += Date.now() - activeSince;
      activeSince = 0;
    };
    const flush = () => {
      if (recorded) return;
      pause();
      if (activeMs < DWELL_MIN_MS) return;
      recordInterest(topic, "dwell", { seconds: activeMs / 1e3 });
      markSeen(topic, "dwell");
      recorded = true;
    };
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") {
          pause();
          flush();
        } else if (!recorded) {
          activeSince = Date.now();
        }
      },
      { signal }
    );
    window.addEventListener("pagehide", flush, { signal });
  }
  function setupImpressions(signal) {
    if (!isFilterablePage(pageContext(location.href))) return;
    if (typeof IntersectionObserver !== "function") return;
    const active = /* @__PURE__ */ new Set();
    const elapsed = /* @__PURE__ */ new Map();
    const recorded = /* @__PURE__ */ new Set();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) active.add(entry.target);
          else active.delete(entry.target);
        }
      },
      { threshold: [0.5] }
    );
    const observeRows = () => {
      for (const row of topicRows()) {
        if (row.dataset.ldfSeenObs) continue;
        row.dataset.ldfSeenObs = "1";
        io.observe(row);
      }
    };
    observeRows();
    const mo = new MutationObserver(observeRows);
    if (document.body) mo.observe(document.body, { childList: true, subtree: true });
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const cfg = app().getConfig();
      if (!cfg.masterEnabled || !seenRuntimeActive(cfg)) return;
      const need = impressionMs();
      for (const el of Array.from(active)) {
        const row = el;
        if (!row.isConnected) {
          active.delete(el);
          elapsed.delete(el);
          io.unobserve(el);
          continue;
        }
        const ms = (elapsed.get(el) || 0) + IMPRESSION_TICK_MS;
        if (ms < need) {
          elapsed.set(el, ms);
          continue;
        }
        active.delete(el);
        elapsed.delete(el);
        io.unobserve(el);
        const topic = getDomTopic(row);
        if (!topic || recorded.has(topic.id)) continue;
        recorded.add(topic.id);
        markSeen(topic, "impression");
      }
    }, IMPRESSION_TICK_MS);
    signal.addEventListener("abort", () => {
      clearInterval(timer);
      mo.disconnect();
      io.disconnect();
    });
  }
  function installInterestTracking() {
    const g = window;
    g.__ldfInterestAbort?.abort();
    const controller = new AbortController();
    g.__ldfInterestAbort = controller;
    const { signal } = controller;
    document.addEventListener(
      "click",
      (e) => {
        const target = e.target;
        if (!(target instanceof Element)) return;
        if (isOwnUi(target)) return;
        if (handleFeedback(target)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (handleReaction(target)) return;
        handleTopicOpen(target);
      },
      { capture: true, signal }
    );
    const startDwell = () => setupDwell(signal);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startDwell, { once: true, signal });
    } else {
      startDwell();
    }
    setupImpressions(signal);
  }

  // src/ui/onboarding.ts
  var modal = null;
  var shown = false;
  var raf2 = 0;
  function close(asPreview) {
    if (!modal) return;
    const el = modal;
    el.classList.remove("ldf-welcome-open");
    if (asPreview) {
      const cfg = app().getConfig();
      cfg.onboardingDone = true;
      app().save();
      toast("已进入预览模式：被判定的主题会淡化显示，可在列表上方随时开启降噪");
    }
    setTimeout(() => el.remove(), 200);
    modal = null;
  }
  function build2(count) {
    const entries = app().getFiltered().slice(0, 5);
    const el = document.createElement("div");
    el.id = "ldf-welcome";
    el.className = "ldf-welcome";
    const items = entries.map(
      (e) => '<li><span class="ldf-welcome-title">' + escHtml(e.topic.title) + '</span><span class="ldf-welcome-reason">' + escHtml(e.ruleName) + (e.reason ? ` · ${escHtml(e.reason)}` : "") + "</span></li>"
    ).join("");
    el.innerHTML = '<div class="ldf-welcome-card" role="dialog" aria-modal="true" aria-label="LinuxDo 智能降噪首次引导"><div class="ldf-welcome-kicker">LinuxDo 智能降噪</div><h2 class="ldf-welcome-heading">本页有 ' + escHtml(count) + ' 条主题可能不想看</h2><p class="ldf-welcome-copy">脚本已按板块、标签和标题信号做了分诊。先不隐藏，你可以看看它判断得准不准。</p><ul class="ldf-welcome-list">' + (items || '<li><span class="ldf-welcome-title">暂无样例</span></li>') + "</ul>" + (count > entries.length ? `<div class="ldf-hint">还有 ${count - entries.length} 条，可在「查看原因」里看到全部。</div>` : "") + '<div class="ldf-welcome-actions"><button type="button" class="ldf-btn ldf-primary" data-act="enable">开启降噪</button><button type="button" class="ldf-btn" data-act="preview">先预览</button><button type="button" class="ldf-btn" data-act="settings">调整方案</button></div><div class="ldf-hint">预览模式不会隐藏主题，只会淡化标记；之后可在列表上方或设置里切换。</div></div>';
    el.addEventListener("click", (e) => {
      if (e.target === el) {
        close(true);
        return;
      }
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      if (btn.dataset.act === "preview") {
        close(true);
        return;
      }
      if (btn.dataset.act === "settings") {
        const cfg = app().getConfig();
        cfg.onboardingDone = true;
        app().save();
        close(false);
        app().openSettings();
        return;
      }
      if (btn.dataset.act === "enable") {
        const cfg = app().getConfig();
        cfg.filterMode = "active";
        cfg.onboardingDone = true;
        app().save();
        toast("已开启降噪，正在刷新…");
        setTimeout(() => location.reload(), 120);
      }
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        close(true);
        return;
      }
      trapFocus(el, e);
    });
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add("ldf-welcome-open"));
    el.querySelector('[data-act="enable"]')?.focus();
    return el;
  }
  function maybeShow() {
    if (shown) return;
    const cfg = app().getConfig();
    if (cfg.onboardingDone || cfg.filterMode !== "preview" || !cfg.masterEnabled) return;
    if (!isFilterablePage(getCurrentPage())) return;
    if (filteredCount() < 1) return;
    if (document.getElementById("ldf-modal")?.classList.contains("ldf-open")) return;
    if (document.getElementById("ldf-drawer")?.classList.contains("ldf-on")) return;
    shown = true;
    modal = build2(filteredCount());
  }
  function schedule() {
    if (raf2) return;
    raf2 = requestAnimationFrame(() => {
      raf2 = 0;
      maybeShow();
    });
  }
  function installOnboarding() {
    window.addEventListener("ldf:bucket", schedule);
    window.addEventListener("ldf:page", schedule);
    schedule();
  }

  // src/profiles.ts
  function presetsWith(mutate) {
    const rules = defaultPresets();
    mutate(rules);
    return rules;
  }
  function byId(rules, id) {
    return rules.find((r) => r.id === id);
  }
  var PROFILES = [
    {
      id: "balanced",
      name: "均衡",
      tagline: "默认预设，适合大多数人",
      description: "纯水 / 推广 / 开发求助 / 账号咨询；保护词和开源教程优先放行。",
      rules: () => defaultPresets()
    },
    {
      id: "strict",
      name: "严格",
      tagline: "少看一点，清爽优先",
      description: "开发调优提问词阈值降到 1，并开启短问句降噪；适合已经熟悉规则的人。",
      rules: () => presetsWith((rules) => {
        const dev = byId(rules, "preset-dev-ask");
        if (dev?.when) dev.when.minAsk = 1;
        const short = byId(rules, "preset-short-ask");
        if (short) short.enabled = true;
      })
    },
    {
      id: "ai",
      name: "AI 区特化",
      tagline: "账号、拼车、降智帖重点清理",
      description: "在均衡方案上追加 AI 标签 + 账号/消费词的组合过滤，适合常驻 AI 版块。",
      rules: () => presetsWith((rules) => {
        rules.push({
          id: "profile-ai-buzz",
          name: "AI 标签·账号/拼车降噪",
          preset: true,
          enabled: true,
          mode: "filter",
          when: {
            tagsAny: ["人工智能", "快问快答", "ChatGPT", "Claude", "Gemini", "OpenAI"],
            minBuzz: 1
          }
        });
      })
    },
    {
      id: "home-tech",
      name: "技术流首页",
      tagline: "首页只看技术，闲聊另开板块",
      description: "仅在首页隐藏「搞七捻三 / 福利羊毛」，直接访问板块页时仍然完整显示。",
      rules: () => presetsWith((rules) => {
        rules.push({
          id: "profile-home-tech",
          name: "首页只看技术",
          preset: true,
          enabled: true,
          mode: "filter",
          scope: { type: "home" },
          when: { categoryNames: ["搞七捻三", "福利羊毛"] }
        });
      })
    }
  ];
  function findProfile(id) {
    return PROFILES.find((p) => p.id === id) ?? PROFILES[0];
  }
  function applyProfile(cfg, id) {
    const custom = cfg.rules.filter((r) => !r.preset);
    cfg.rules = [...custom, ...findProfile(id).rules()];
  }

  // src/share.ts
  var PREFIX = "LDF1";
  var VERSION3 = 1;
  var MAX_CODE_LENGTH = 1e6;
  function checksum(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }
  function toBase64Url(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  function fromBase64Url(text) {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - text.length % 4) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function encodeShare(payload) {
    const body = toBase64Url(JSON.stringify(payload));
    return `${PREFIX}.${body}.${checksum(body)}`;
  }
  function decodeShare(code) {
    const trimmed = String(code || "").trim();
    if (!trimmed) return { ok: false, error: "分享码为空" };
    if (trimmed.length > MAX_CODE_LENGTH) return { ok: false, error: "分享码过长" };
    const parts = trimmed.split(".");
    if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, error: "分享码格式不正确" };
    if (checksum(parts[1]) !== parts[2]) return { ok: false, error: "分享码校验失败，可能复制不完整" };
    let parsed;
    try {
      parsed = JSON.parse(fromBase64Url(parts[1]));
    } catch {
      return { ok: false, error: "分享码内容无法解析" };
    }
    if (!parsed || typeof parsed !== "object") return { ok: false, error: "分享码内容不是对象" };
    const raw = parsed;
    if (raw.v !== VERSION3) return { ok: false, error: `不支持的分享码版本：${String(raw.v)}` };
    if (!raw.rules && !raw.lexicons && !raw.interest) return { ok: false, error: "分享码没有任何可导入的内容" };
    return {
      ok: true,
      payload: {
        v: VERSION3,
        rules: Array.isArray(raw.rules) ? raw.rules : void 0,
        lexicons: raw.lexicons && typeof raw.lexicons === "object" ? raw.lexicons : void 0,
        interest: raw.interest && typeof raw.interest === "object" ? { categories: raw.interest.categories || {}, tags: raw.interest.tags || {} } : void 0
      }
    };
  }

  // src/ui/settings-render.ts
  function renderProfiles() {
    return '<div class="ldf-profiles"><div class="ldf-profiles-head"><b>一键方案</b><span class="ldf-hint">覆盖预设规则，自定义规则保留；刷新页面后生效</span></div><div class="ldf-profile-grid">' + PROFILES.map(
      (p) => '<button type="button" class="ldf-profile" data-act="profile" data-profile="' + escAttr(p.id) + '"><b>' + escHtml(p.name) + "</b><span>" + escHtml(p.tagline) + "</span><em>" + escHtml(p.description) + "</em></button>"
    ).join("") + "</div></div>";
  }
  function parents() {
    const map = app().getCatMap();
    if (!map) return [];
    const out = [];
    map.byId.forEach((c) => {
      if (c.parentId === null) out.push(c);
    });
    out.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    return out;
  }
  function summarize(rule) {
    const w = rule.when || {};
    const parts = [];
    if (w.categoryNames?.length) parts.push(`板块：${w.categoryNames.join("/")}`);
    if (w.tagsAny?.length) parts.push(`标签含：${w.tagsAny.join("/")}`);
    if (w.tagsNone?.length) parts.push(`标签不含：${w.tagsNone.join("/")}`);
    if (w.minAsk != null) parts.push(`提问词≥${w.minAsk}`);
    if (w.minBuzz != null) parts.push(`主题词≥${w.minBuzz}`);
    if (w.minShield != null) parts.push(`优质词≥${w.minShield}`);
    if (w.titleMinLen != null || w.titleMaxLen != null)
      parts.push(`标题长度 ${w.titleMinLen ?? 0}~${w.titleMaxLen ?? "∞"}`);
    if (w.titleRegexAny?.length) parts.push(`正则×${w.titleRegexAny.length}`);
    if (rule.mode === "filter" && rule.shieldable === false) parts.push("硬过滤");
    const scope = rule.scope;
    if (scope && scope.type !== "global") {
      const scopeText = scope.type === "home" ? "仅首页流" : "仅板块页" + ((scope.categoryIds || []).length ? `（${(scope.categoryIds || []).map((id) => categoryNameOf(app().getCatMap(), id)).join("/")}）` : "") + (scope.includeHome ? "+首页" : "");
      parts.push(`作用域：${scopeText}`);
    }
    return parts.join(" · ") || "无条件";
  }
  function renderHeader(inEditor, isNewRule2) {
    return '<div class="ldf-modal-header"><div><div class="ldf-modal-title">' + (inEditor ? isNewRule2 ? "新建规则" : "编辑规则" : "LinuxDo 智能降噪过滤器") + '</div><div class="ldf-modal-sub">' + (inEditor ? "配置匹配条件与作用范围" : "按板块 / 标签 / 标题内容分诊，命中保护信号的帖子不会被过滤") + '</div></div><button type="button" class="ldf-modal-close" data-act="close" aria-label="关闭设置">✕</button></div>';
  }
  function renderTabs(activeTab2) {
    const t = (key, label) => '<button type="button" role="tab" aria-selected="' + (activeTab2 === key ? "true" : "false") + '" class="ldf-tab' + (activeTab2 === key ? " ldf-on" : "") + '" data-tab="' + key + '">' + label + "</button>";
    return `<div class="ldf-tabs" role="tablist">${t("rules", "规则")}${t("lexicons", "词库")}${t("seen", "已读")}${t("interest", "兴趣")}${t("data", "数据")}</div>`;
  }
  function renderRulesTab() {
    const cfg = getConfig();
    const errors = app().ruleErrors();
    const rows = cfg.rules.map((r, i) => {
      const err = errors.get(r.id);
      const modeChip = r.mode === "highlight" ? '<span class="ldf-chip ldf-highlight">保护</span><span class="ldf-dot" style="background:' + escAttr(r.color || "#1ca551") + '"></span>' : '<span class="ldf-chip ldf-filter">过滤</span>';
      return '<div class="ldf-rule-row" data-id="' + escAttr(r.id) + '"><label class="ldf-switch"><input type="checkbox" data-act="toggle" aria-label="' + escAttr(`启用规则：${r.name}`) + '"' + (r.enabled ? " checked" : "") + '><span class="ldf-slider"></span></label><div class="ldf-rule-main"><div class="ldf-rule-name"><span class="ldf-chip">#' + (i + 1) + "</span>" + modeChip + escHtml(r.name) + (r.preset ? '<span class="ldf-chip">预设</span>' : "") + (err ? `<span class="ldf-chip ldf-err" title="${escAttr(err)}">⚠ ${escHtml(err)}</span>` : "") + '</div><div class="ldf-rule-sub">' + escHtml(summarize(r)) + '</div></div><button type="button" class="ldf-mini" data-act="up" title="上移" aria-label="上移"' + (i === 0 ? " disabled" : "") + '>↑</button><button type="button" class="ldf-mini" data-act="down" title="下移" aria-label="下移"' + (i === cfg.rules.length - 1 ? " disabled" : "") + '>↓</button><button type="button" class="ldf-btn" data-act="edit">编辑</button>' + (r.preset ? "" : '<button type="button" class="ldf-btn ldf-danger" data-act="del">删除</button>') + "</div>";
    }).join("");
    return renderProfiles() + '<div class="ldf-toolbar"><button type="button" class="ldf-btn ldf-primary" data-act="add">+ 新建规则</button><span class="ldf-spacer"></span><button type="button" class="ldf-btn" data-act="reset-presets">恢复默认预设</button></div>' + (rows || '<div class="ldf-drawer-empty">暂无规则</div>') + '<div class="ldf-hint">规则按顺序判定：保护（高亮）规则优先于过滤规则；顺序影响保护色的优先级。修改后点击右下角「刷新页面」完全生效。</div>';
  }
  function renderLexiconsTab() {
    const lex = getConfig().lexicons;
    return '<div class="ldf-field"><label>提问词库（每行一个，也支持逗号分隔）</label><textarea class="ldf-textarea" id="ldf-lex-ask">' + escHtml(lex.ask.join("\n")) + '</textarea><div class="ldf-hint">标题命中这些词视为「求助/咨询」信号，如：求助、请问、有没有、推荐……留空则仅保留问句结尾判定。</div></div><div class="ldf-field"><label>主题词库（账号 / 消费 / 风控类）</label><textarea class="ldf-textarea" id="ldf-lex-buzz">' + escHtml(lex.buzz.join("\n")) + '</textarea><div class="ldf-hint">如：账号、额度、KYC、拼车、降智…… 与提问词组合时降噪效果最好。留空则关闭主题词信号。</div></div><div class="ldf-field"><label>保护词库（优质内容信号）</label><textarea class="ldf-textarea" id="ldf-lex-shield">' + escHtml(lex.shield.join("\n")) + '</textarea><div class="ldf-hint">标题命中这些词的帖子会被视为优质内容，任何可保护的过滤规则都不会误杀它，如：开源、教程、实测、避坑……留空则关闭保护词豁免。</div></div><div class="ldf-inline"><button type="button" class="ldf-btn ldf-primary" data-act="save-lex">保存词库</button><button type="button" class="ldf-btn" data-act="reset-lex">恢复默认词库</button></div>';
  }
  function affinityChips(items, empty) {
    if (!items.length) return `<span class="ldf-hint">${empty}</span>`;
    return items.map(
      (item) => '<span class="ldf-interest-chip"><span>' + (item.kind === "category" ? "板块" : "标签") + " · " + escHtml(item.label) + "</span><em>" + (item.value > 0 ? "+" : "") + item.value.toFixed(1) + "</em></span>"
    ).join("");
  }
  function renderInterestTab() {
    const profile = loadInterestProfile();
    const ready = interestReady(profile);
    const map = app().getCatMap();
    const top = topAffinities(profile, map);
    const remain = Math.max(0, 3 - profile.events);
    const mode = (value, label) => '<label><input type="radio" name="ldf-interest-mode" value="' + value + '"' + (profile.mode === value ? " checked" : "") + "><span>" + label + "</span></label>";
    return '<div class="ldf-field"><label>兴趣模式</label><div class="ldf-seg">' + mode("off", "关闭") + mode("highlight", "标记推荐") + mode("sort", "推荐优先") + '</div><div class="ldf-hint">' + (profile.mode === "off" ? "已关闭：不再记录新行为，已有画像保留。" : ready ? "已生效：列表中的高兴趣主题会显示「为你推荐」，悬停徽标可看原因。" : `学习中：再记录 ${remain} 次行为后开始标记推荐。打开主题、停留、点赞、收藏或点击「感兴趣/少看」都会计入。`) + '</div></div><div class="ldf-interest-stats"><div class="ldf-interest-stat"><b>' + profile.events + '</b><span>次本地行为</span></div><div class="ldf-interest-stat"><b>' + Object.keys(profile.rated).length + '</b><span>条手动反馈</span></div><div class="ldf-interest-stat"><b>' + (ready ? "已生效" : "学习中") + "</b><span>" + (ready ? "会参与列表标记" : "需要至少 3 次行为") + '</span></div></div><div class="ldf-interest-cols"><div class="ldf-interest-col"><b>常看</b>' + affinityChips(top.positive, "还没有明显偏好，点几条「感兴趣」试试。") + '</div><div class="ldf-interest-col"><b>少看</b>' + affinityChips(top.negative, "还没有负向偏好。") + '</div></div><div class="ldf-field"><div class="ldf-hint">评分由板块/标签偏好、标题信号与热度组成；兴趣模式只影响标记与排序，不会直接隐藏主题。所有数据只写在本机，不上传，也不包含帖子正文。</div><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="interest-reset">清空学习记录</button><span class="ldf-hint">规则、词库和豁免不受影响。</span></div></div>';
  }
  function renderSeenTab() {
    const profile = loadSeenProfile();
    const stats = seenStats(profile);
    const mode = (value, label) => '<label><input type="radio" name="ldf-seen-mode" value="' + value + '"' + (profile.mode === value ? " checked" : "") + "><span>" + label + "</span></label>";
    const options = [3, 6, 10, 15, 30];
    if (!options.includes(profile.impressionSeconds)) options.push(profile.impressionSeconds);
    options.sort((a, b) => a - b);
    const modeHint = profile.mode === "off" ? "已关闭：不再记录新的刷过行为，已有记录保留。" : profile.mode === "badge" ? "只显示「刷过 / 新回复」标记，不折叠任何主题。" : "刷过的主题会从列表里收起；点顶栏的时钟按钮可随时查看、展开，不会被删除。";
    return '<div class="ldf-field"><label>刷过降噪</label><div class="ldf-seg">' + mode("off", "关闭") + mode("badge", "仅标记") + mode("fold", "列表折叠") + '</div><div class="ldf-hint">' + modeHint + '</div></div><div class="ldf-field"><label for="ldf-seen-seconds">“刷过”的可见时长</label><select class="ldf-select" id="ldf-seen-seconds">' + options.map(
      (sec) => '<option value="' + sec + '"' + (sec === profile.impressionSeconds ? " selected" : "") + ">" + sec + " 秒</option>"
    ).join("") + '</select><div class="ldf-hint">主题在列表里累计可见达到这个时长才算刷过；只在页面可见时计时，没滚到的主题不会被误判。</div></div><div class="ldf-interest-stats"><div class="ldf-interest-stat"><b>' + stats.recorded + '</b><span>条刷过记录</span></div><div class="ldf-interest-stat"><b>' + stats.followed + '</b><span>条关注主题</span></div><div class="ldf-interest-stat"><b>' + (profile.mode === "fold" ? "折叠" : profile.mode === "badge" ? "仅标记" : "关闭") + '</b><span>当前模式</span></div></div><div class="ldf-field"><div class="ldf-hint">「关注」指反复打开、点赞、收藏或手动标过「感兴趣」的主题；它们有新回复时会留在原位并显示数量。所有记录只写在本机，不上传，也不包含帖子正文。</div><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="seen-reset">清空刷过记录</button><span class="ldf-hint">不影响规则、词库与兴趣偏好。</span></div></div>';
  }
  function renderDataTab() {
    const cfg = getConfig();
    return '<div class="ldf-field"><label>分享码</label><div class="ldf-hint">把规则和词库压成一段可粘贴的码，方便分享给朋友或在其他设备恢复。默认不包含兴趣画像；勾选后只附带板块/标签偏好，不含浏览记录和手动标记。</div><textarea class="ldf-textarea" id="ldf-share-out" readonly placeholder="点击「生成分享码」"></textarea><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn ldf-primary" data-act="gen-share">生成分享码</button><button type="button" class="ldf-btn" data-act="copy-share">复制分享码</button><label class="ldf-cat-item"><input type="checkbox" id="ldf-share-interest"> 包含兴趣画像</label></div><textarea class="ldf-textarea" id="ldf-share-in" placeholder="粘贴分享码后点击导入" style="margin-top:10px"></textarea><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="import-share">导入分享码</button><span class="ldf-hint">导入会覆盖当前规则与词库；兴趣画像会与本地记录合并。</span></div></div><div class="ldf-field"><label>导出配置</label><textarea class="ldf-textarea" id="ldf-export" readonly>' + escHtml(exportJSON()) + '</textarea><div class="ldf-inline"><button type="button" class="ldf-btn" data-act="copy-export">复制导出内容</button><span class="ldf-hint">可粘贴保存，或在其他浏览器 / 设备导入。</span></div></div><div class="ldf-field"><label>导入配置</label><textarea class="ldf-textarea" id="ldf-import" placeholder="粘贴导出的 JSON 后点击导入"></textarea><div class="ldf-inline"><button type="button" class="ldf-btn" data-act="import">导入并覆盖</button></div></div><div class="ldf-field"><label>豁免名单</label><div class="ldf-hint">被豁免的主题 ID（每行一个）：</div><textarea class="ldf-textarea" id="ldf-ex-ids" style="min-height:60px">' + escHtml((cfg.exemptions.topicIds || []).join("\n")) + '</textarea><div class="ldf-hint" style="margin-top:8px">标题关键词豁免（包含这些词的标题不会被过滤）：</div><textarea class="ldf-textarea" id="ldf-ex-words" style="min-height:60px">' + escHtml((cfg.exemptions.titleKeywords || []).join("\n")) + '</textarea><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn ldf-primary" data-act="save-ex">保存豁免名单</button><button type="button" class="ldf-btn" data-act="clear-ex">清空豁免</button></div></div>';
  }
  function renderEditor(r, isNewRule2) {
    const w = r.when || {};
    const map = app().getCatMap();
    const parentList = parents();
    const shieldEnabled = r.mode === "highlight" || r.shieldable === false;
    const catPicker = (cls, selected) => {
      if (!map) return '<div class="ldf-hint">板块映射未就绪（刷新页面后自动加载）</div>';
      return '<div class="ldf-cat-list">' + parentList.map(
        (c) => '<label class="ldf-cat-item"><input type="checkbox" class="' + cls + '" value="' + escAttr(c.name) + '"' + (selected.includes(c.name) ? " checked" : "") + ">" + escHtml(c.name) + "</label>"
      ).join("") + "</div>";
    };
    const scope = r.scope || { type: "global" };
    const scopeCatPicker = map && parentList.length ? '<div class="ldf-cat-list" id="ldf-e-scopecats" style="display:' + (scope.type === "category" ? "flex" : "none") + '">' + parentList.map(
      (c) => '<label class="ldf-cat-item"><input type="checkbox" class="ldf-e-scopecat" value="' + c.id + '"' + ((scope.categoryIds || []).includes(c.id) ? " checked" : "") + ">" + escHtml(c.name) + "</label>"
    ).join("") + '</div><label class="ldf-cat-item" id="ldf-e-includehome-wrap" style="display:' + (scope.type === "category" ? "inline-flex" : "none") + ';margin-top:6px"><input type="checkbox" id="ldf-e-includehome"' + (scope.includeHome ? " checked" : "") + "> 同时作用于首页流</label>" : "";
    return '<div class="ldf-field"><label>规则名称</label><input class="ldf-input" id="ldf-e-name" value="' + escAttr(r.name) + '" placeholder="例如：开发调优·求助降噪"></div><div class="ldf-field"><label>规则类型</label><div class="ldf-inline"><div class="ldf-seg"><label><input type="radio" name="ldf-e-mode" value="filter"' + (r.mode === "filter" ? " checked" : "") + '><span>过滤</span></label><label><input type="radio" name="ldf-e-mode" value="highlight"' + (r.mode === "highlight" ? " checked" : "") + '><span>保护高亮</span></label></div><label id="ldf-e-color-wrap" style="display:' + (r.mode === "highlight" ? "inline-flex" : "none") + ';align-items:center;gap:6px;font-size:13px">颜色 <input type="color" id="ldf-e-color" value="' + escAttr(r.color || RULE_COLORS[0]) + '"></label><label class="ldf-cat-item" id="ldf-e-hard-wrap" style="display:' + (r.mode === "filter" ? "inline-flex" : "none") + ';font-size:13px"><input type="checkbox" id="ldf-e-hard"' + (r.shieldable === false ? " checked" : "") + '> 硬过滤（保护词也不能豁免）</label></div><div class="ldf-hint">过滤 = 从列表移除（可勾选硬过滤）；保护高亮 = 永不误杀并标记颜色。</div></div><div class="ldf-field"><label>作用域（规则在哪些页面生效）</label><div class="ldf-inline"><div class="ldf-seg"><label><input type="radio" name="ldf-e-scope" value="global"' + (scope.type === "global" ? " checked" : "") + '><span>全局</span></label><label><input type="radio" name="ldf-e-scope" value="home"' + (scope.type === "home" ? " checked" : "") + '><span>仅首页流</span></label><label><input type="radio" name="ldf-e-scope" value="category"' + (scope.type === "category" ? " checked" : "") + "><span>指定板块页</span></label></div></div>" + scopeCatPicker + '</div><div class="ldf-field"><label>条件 · 所属板块（勾选后自动包含子板块）</label>' + catPicker("ldf-e-cat", w.categoryNames || []) + '</div><div class="ldf-field"><label>条件 · 标签</label><div class="ldf-inline"><input class="ldf-input" id="ldf-e-tagsany" style="flex:1;min-width:200px" placeholder="包含任一标签（逗号分隔），如：人工智能, 快问快答" value="' + escAttr((w.tagsAny || []).join(", ")) + '"><input class="ldf-input" id="ldf-e-tagsnone" style="flex:1;min-width:200px" placeholder="不包含标签（逗号分隔）" value="' + escAttr((w.tagsNone || []).join(", ")) + '"></div></div><div class="ldf-field"><label>条件 · 标题信号（留空 = 不限制）</label><div class="ldf-inline">提问词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minask" type="number" min="0" value="' + escAttr(w.minAsk ?? "") + '">主题词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minbuzz" type="number" min="0" value="' + escAttr(w.minBuzz ?? "") + '">优质词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minshield" type="number" min="0"' + (shieldEnabled ? "" : ' disabled title="软过滤会跳过命中保护词的帖子，此条件不会生效"') + ' value="' + escAttr(w.minShield ?? "") + '">标题长度 <input class="ldf-input ldf-num" id="ldf-e-minlen" type="number" min="0" placeholder="最小" value="' + escAttr(w.titleMinLen ?? "") + '"> ~ <input class="ldf-input ldf-num" id="ldf-e-maxlen" type="number" min="0" placeholder="最大" value="' + escAttr(w.titleMaxLen ?? "") + '"></div><div class="ldf-hint">信号计数来自「词库」标签页中对应词库的命中数（去重后的词数）。</div><div class="ldf-hint" id="ldf-e-minshield-hint" style="display:' + (shieldEnabled ? "none" : "block") + '">软过滤会跳过命中保护词的帖子，「优质词 ≥」不会生效；请改用保护高亮或硬过滤。</div></div><div class="ldf-field"><label>条件 · 标题正则（每行一条，满足任意一条即可）</label><textarea class="ldf-textarea" id="ldf-e-regex" placeholder="例如：^求推荐">' + escHtml((w.titleRegexAny || []).join("\n")) + '</textarea></div><div class="ldf-inline"><button type="button" class="ldf-btn ldf-primary" data-act="save-rule">保存规则</button><button type="button" class="ldf-btn" data-act="cancel-rule">取消</button>' + (isNewRule2 ? "" : '<button type="button" class="ldf-btn ldf-danger" data-act="del-in-editor">删除规则</button>') + "</div>";
  }
  function renderFooter(inEditor) {
    const cfg = getConfig();
    return '<div class="ldf-modal-footer"><div class="ldf-footer-left"><label class="ldf-cat-item"><input type="checkbox" id="ldf-f-master"' + (cfg.masterEnabled ? " checked" : "") + '> 启用降噪</label><label class="ldf-cat-item" title="预览模式只淡化标记，不隐藏主题"><input type="checkbox" id="ldf-f-preview"' + (cfg.filterMode === "preview" ? " checked" : "") + '> 仅预览</label><label class="ldf-cat-item"><input type="checkbox" id="ldf-f-debug"' + (cfg.debug ? " checked" : "") + "> 调试日志</label></div>" + (inEditor ? "" : '<div class="ldf-inline"><button type="button" class="ldf-btn" data-act="reload">刷新页面</button><button type="button" class="ldf-btn ldf-primary" data-act="close">完成</button></div>') + "</div>";
  }

  // src/ui/settings.ts
  var modal2 = null;
  var tab = "rules";
  var editing = null;
  var isNewRule = false;
  var lastFocus2 = null;
  var keydownAttached = false;
  function captureFocusHint() {
    const active = document.activeElement;
    if (!active || !modal2?.contains(active)) return null;
    const act = active.getAttribute("data-act");
    if (act) {
      const row = active.closest(".ldf-rule-row");
      return row?.dataset.id ? { kind: "act", act, rowId: row.dataset.id } : { kind: "act", act };
    }
    const activeTab2 = active.getAttribute("data-tab");
    if (activeTab2) return { kind: "tab", tab: activeTab2 };
    if (active instanceof HTMLInputElement && active.name) {
      return { kind: "input", name: active.name, value: active.value };
    }
    if (active.id) return { kind: "id", id: active.id };
    return null;
  }
  function restoreFocus(hint) {
    if (!modal2) return;
    let el = null;
    if (hint?.kind === "act") {
      const scope = hint.rowId ? Array.from(modal2.querySelectorAll(".ldf-rule-row")).find((r) => r.dataset.id === hint.rowId) : modal2;
      el = scope?.querySelector(`[data-act="${hint.act}"]`) ?? null;
    } else if (hint?.kind === "tab") {
      el = Array.from(modal2.querySelectorAll("[data-tab]")).find((b) => b.dataset.tab === hint.tab) ?? null;
    } else if (hint?.kind === "input") {
      el = Array.from(modal2.querySelectorAll("input")).find(
        (i) => i.name === hint.name && i.value === hint.value
      ) ?? null;
    } else if (hint?.kind === "id") {
      el = modal2.querySelector(`#${hint.id}`);
    }
    (el ?? modal2.querySelector(".ldf-modal-close"))?.focus();
  }
  function onModalKeydown(e) {
    if (!modal2?.classList.contains("ldf-open")) return;
    if (e.key === "Escape") {
      if (editing !== null) {
        editing = null;
        isNewRule = false;
        renderBox();
      } else {
        closeSettings();
      }
      return;
    }
    trapFocus(modal2, e);
  }
  function buildModal() {
    if (modal2) return modal2;
    const el = document.createElement("div");
    el.id = "ldf-modal";
    document.body.appendChild(el);
    el.addEventListener("click", (e) => {
      if (e.target === el) closeSettings();
    });
    modal2 = el;
    return el;
  }
  function openSettings(startTab = "rules") {
    buildModal();
    const cfg = getConfig();
    if (!cfg.onboardingDone) {
      cfg.onboardingDone = true;
      app().save();
    }
    tab = startTab;
    editing = null;
    renderBox();
    if (modal2 && !modal2.classList.contains("ldf-open")) {
      lastFocus2 = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    modal2?.classList.add("ldf-open");
    if (!keydownAttached) {
      document.addEventListener("keydown", onModalKeydown);
      keydownAttached = true;
    }
    modal2?.querySelector(".ldf-modal-close")?.focus();
  }
  function closeSettings() {
    if (modal2) modal2.classList.remove("ldf-open");
    if (keydownAttached) {
      document.removeEventListener("keydown", onModalKeydown);
      keydownAttached = false;
    }
    if (lastFocus2 && document.contains(lastFocus2)) lastFocus2.focus();
    lastFocus2 = null;
  }
  function refreshAll() {
    app().save();
    renderBox();
    window.dispatchEvent(new Event("ldf:refresh"));
  }
  function renderBox() {
    if (!modal2) return;
    const inEditor = editing !== null;
    const hint = captureFocusHint();
    const scrollTop = modal2.querySelector(".ldf-modal-body")?.scrollTop ?? 0;
    modal2.innerHTML = '<div class="ldf-modal-box" role="dialog" aria-modal="true" aria-label="LinuxDo 智能降噪设置">' + renderHeader(inEditor, isNewRule) + (inEditor ? "" : renderTabs(tab)) + '<div class="ldf-modal-body">' + (inEditor ? renderEditor(editing, isNewRule) : tab === "rules" ? renderRulesTab() : tab === "lexicons" ? renderLexiconsTab() : tab === "seen" ? renderSeenTab() : tab === "interest" ? renderInterestTab() : renderDataTab()) + "</div>" + renderFooter(inEditor) + "</div>";
    bindBox(inEditor);
    const body = modal2.querySelector(".ldf-modal-body");
    if (body) body.scrollTop = scrollTop;
    if (modal2.classList.contains("ldf-open")) restoreFocus(hint);
  }
  function findRule(id) {
    return getConfig().rules.find((r) => r.id === id);
  }
  function bindBox(inEditor) {
    const box = modal2;
    box.querySelectorAll('[data-act="close"]').forEach((btn) => {
      btn.addEventListener("click", closeSettings);
    });
    box.querySelectorAll("[data-tab]").forEach((b) => {
      b.addEventListener("click", () => {
        tab = b.dataset.tab;
        renderBox();
      });
    });
    box.querySelector("#ldf-f-master")?.addEventListener("change", (e) => {
      getConfig().masterEnabled = e.target.checked;
      app().save();
      toast(`降噪总开关已${e.target.checked ? "启用" : "关闭"}，刷新页面后生效`);
    });
    box.querySelector("#ldf-f-debug")?.addEventListener("change", (e) => {
      getConfig().debug = e.target.checked;
      app().save();
    });
    box.querySelector("#ldf-f-preview")?.addEventListener("change", (e) => {
      const cfg = getConfig();
      cfg.filterMode = e.target.checked ? "preview" : "active";
      cfg.onboardingDone = true;
      app().save();
      window.dispatchEvent(new Event("ldf:refresh"));
      toast(
        cfg.filterMode === "preview" ? "已切换为仅预览，刷新页面后不再隐藏主题" : "已切换为直接过滤，刷新页面后移除命中主题"
      );
    });
    box.querySelector('[data-act="reload"]')?.addEventListener("click", () => location.reload());
    if (inEditor) {
      bindEditor();
      return;
    }
    if (tab === "rules") bindRulesTab();
    else if (tab === "lexicons") bindLexiconsTab();
    else if (tab === "seen") bindSeenTab();
    else if (tab === "interest") bindInterestTab();
    else bindDataTab();
  }
  function bindRulesTab() {
    const box = modal2;
    box.querySelectorAll('[data-act="profile"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.profile;
        const name = btn.querySelector("b")?.textContent || "该";
        if (!confirm(`应用「${name}」方案？会覆盖预设规则（自定义规则保留），刷新页面后生效。`)) return;
        applyProfile(getConfig(), id);
        app().save();
        renderBox();
        window.dispatchEvent(new Event("ldf:refresh"));
        toast("方案已应用，点击「刷新页面」后完全生效");
      });
    });
    box.querySelector('[data-act="add"]')?.addEventListener("click", () => {
      const hlCount = getConfig().rules.filter((r) => r.mode === "highlight").length;
      editing = {
        id: newRuleId(),
        name: "",
        mode: "filter",
        enabled: true,
        shieldable: true,
        scope: { type: "global" },
        when: {},
        color: RULE_COLORS[hlCount % RULE_COLORS.length]
      };
      isNewRule = true;
      renderBox();
    });
    box.querySelector('[data-act="reset-presets"]')?.addEventListener("click", () => {
      if (!confirm("将恢复全部预设为默认状态（自定义规则保留），确定？")) return;
      resetPresets();
      app().recompile();
      renderBox();
      app().refreshCount();
      toast("预设已恢复");
    });
    box.querySelectorAll(".ldf-rule-row").forEach((row) => {
      const id = row.dataset.id;
      row.querySelector('[data-act="toggle"]')?.addEventListener("change", (e) => {
        const r = findRule(id);
        if (r) {
          r.enabled = e.target.checked;
          app().save();
        }
      });
      row.querySelector('[data-act="edit"]')?.addEventListener("click", () => {
        const r = findRule(id);
        if (r) {
          editing = JSON.parse(JSON.stringify(r));
          isNewRule = false;
          renderBox();
        }
      });
      row.querySelector('[data-act="del"]')?.addEventListener("click", () => {
        const r = findRule(id);
        if (r && confirm(`删除规则「${r.name}」？`)) {
          const cfg = getConfig();
          cfg.rules = cfg.rules.filter((x) => x.id !== id);
          refreshAll();
        }
      });
      const move = (dir) => {
        const cfg = getConfig();
        const i = cfg.rules.findIndex((x) => x.id === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= cfg.rules.length) return;
        const tmp = cfg.rules[i];
        cfg.rules[i] = cfg.rules[j];
        cfg.rules[j] = tmp;
        refreshAll();
      };
      row.querySelector('[data-act="up"]')?.addEventListener("click", () => move(-1));
      row.querySelector('[data-act="down"]')?.addEventListener("click", () => move(1));
    });
  }
  function bindEditor() {
    const box = modal2;
    const syncMinShield = () => {
      const mode = box.querySelector('input[name="ldf-e-mode"]:checked')?.value || "filter";
      const hard = box.querySelector("#ldf-e-hard")?.checked === true;
      const enabled = mode === "highlight" || hard;
      const input = box.querySelector("#ldf-e-minshield");
      if (input) {
        input.disabled = !enabled;
        input.title = enabled ? "" : "软过滤会跳过命中保护词的帖子，此条件不会生效";
      }
      const hint = box.querySelector("#ldf-e-minshield-hint");
      if (hint) hint.style.display = enabled ? "none" : "block";
    };
    box.querySelectorAll('input[name="ldf-e-mode"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const wrap = box.querySelector("#ldf-e-color-wrap");
        if (wrap) wrap.style.display = radio.value === "highlight" && radio.checked ? "inline-flex" : "none";
        const hard = box.querySelector("#ldf-e-hard-wrap");
        if (hard) hard.style.display = radio.value === "filter" && radio.checked ? "inline-flex" : "none";
        syncMinShield();
      });
    });
    box.querySelector("#ldf-e-hard")?.addEventListener("change", syncMinShield);
    box.querySelectorAll('input[name="ldf-e-scope"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const isCat = (box.querySelector('input[name="ldf-e-scope"]:checked')?.value || "") === "category";
        const cats = box.querySelector("#ldf-e-scopecats");
        const home = box.querySelector("#ldf-e-includehome-wrap");
        if (cats) cats.style.display = isCat ? "flex" : "none";
        if (home) home.style.display = isCat ? "inline-flex" : "none";
      });
    });
    box.querySelector('[data-act="save-rule"]')?.addEventListener("click", saveEditor);
    box.querySelector('[data-act="cancel-rule"]')?.addEventListener("click", () => {
      editing = null;
      renderBox();
    });
    box.querySelector('[data-act="del-in-editor"]')?.addEventListener("click", () => {
      const id = editing?.id;
      if (!confirm(`删除规则「${editing?.name}」？`)) return;
      const cfg = getConfig();
      cfg.rules = cfg.rules.filter((x) => x.id !== id);
      app().recompile();
      editing = null;
      refreshAll();
    });
    syncMinShield();
  }
  function saveEditor() {
    const box = modal2;
    const name = (box.querySelector("#ldf-e-name")?.value || "").trim() || "未命名规则";
    const mode = box.querySelector('input[name="ldf-e-mode"]:checked')?.value || "filter";
    const color = box.querySelector("#ldf-e-color")?.value || RULE_COLORS[0];
    const scopeType = box.querySelector('input[name="ldf-e-scope"]:checked')?.value || "global";
    const scopeCats = Array.from(box.querySelectorAll(".ldf-e-scopecat:checked")).map(
      (i) => parseInt(i.value, 10)
    );
    const includeHome = box.querySelector("#ldf-e-includehome")?.checked === true;
    const when = {};
    const cats = Array.from(box.querySelectorAll(".ldf-e-cat:checked")).map((i) => i.value);
    if (cats.length) when.categoryNames = cats;
    const tagsAny = splitList(box.querySelector("#ldf-e-tagsany")?.value || "");
    if (tagsAny.length) when.tagsAny = tagsAny;
    const tagsNone = splitList(box.querySelector("#ldf-e-tagsnone")?.value || "");
    if (tagsNone.length) when.tagsNone = tagsNone;
    const num = (sel) => {
      const v = box.querySelector(sel)?.value;
      if (v == null || v === "") return void 0;
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 ? n : void 0;
    };
    const minAsk = num("#ldf-e-minask");
    if (minAsk != null) when.minAsk = minAsk;
    const minBuzz = num("#ldf-e-minbuzz");
    if (minBuzz != null) when.minBuzz = minBuzz;
    const hard = box.querySelector("#ldf-e-hard")?.checked === true;
    if (mode !== "filter" || hard) {
      const minShield = num("#ldf-e-minshield");
      if (minShield != null) when.minShield = minShield;
    }
    const minLen = num("#ldf-e-minlen");
    if (minLen != null) when.titleMinLen = minLen;
    const maxLen = num("#ldf-e-maxlen");
    if (maxLen != null) when.titleMaxLen = maxLen;
    const regexLines = (box.querySelector("#ldf-e-regex")?.value || "").split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
    if (regexLines.length) {
      for (const line of regexLines) {
        try {
          new RegExp(line);
        } catch (e) {
          toast(`正则无效：${line}（${e.message}）`);
          return;
        }
      }
      when.titleRegexAny = regexLines;
    }
    if (!hasAnyCondition(when)) {
      toast("请至少设置一个匹配条件");
      return;
    }
    if (scopeType === "category" && scopeCats.length === 0 && !includeHome) {
      toast("作用域选择「指定板块页」时，至少勾选一个板块或勾选首页");
      return;
    }
    const rule = { ...editing, name, mode, color, when };
    if (mode === "filter" && hard) rule.shieldable = false;
    else delete rule.shieldable;
    if (scopeType === "global") rule.scope = { type: "global" };
    else if (scopeType === "home") rule.scope = { type: "home" };
    else rule.scope = { type: "category", categoryIds: scopeCats, includeHome };
    const cfg = getConfig();
    const idx = cfg.rules.findIndex((x) => x.id === rule.id);
    if (idx >= 0) cfg.rules[idx] = rule;
    else cfg.rules.push(rule);
    app().save();
    app().recompile();
    editing = null;
    isNewRule = false;
    renderBox();
    if (rule.preset) toast("预设已修改，刷新页面后生效");
    else toast("规则已保存，刷新页面后生效");
  }
  function bindLexiconsTab() {
    const box = modal2;
    box.querySelector('[data-act="save-lex"]')?.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.lexicons = {
        ask: splitList(box.querySelector("#ldf-lex-ask")?.value || ""),
        buzz: splitList(box.querySelector("#ldf-lex-buzz")?.value || ""),
        shield: splitList(box.querySelector("#ldf-lex-shield")?.value || "")
      };
      app().save();
      app().recompile();
      toast("词库已保存，刷新页面后生效");
    });
    box.querySelector('[data-act="reset-lex"]')?.addEventListener("click", () => {
      if (!confirm("恢复默认词库？当前词库修改将丢失。")) return;
      resetLexicons();
      app().recompile();
      renderBox();
      toast("词库已恢复默认");
    });
  }
  function bindSeenTab() {
    const box = modal2;
    box.querySelectorAll('input[name="ldf-seen-mode"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        setSeenMode(radio.value);
        renderBox();
        window.dispatchEvent(new Event("ldf:refresh"));
        toast(
          radio.value === "off" ? "已关闭刷过降噪，已有记录保留" : radio.value === "badge" ? "已切换为仅标记，不再折叠主题" : "已开启列表折叠，刷过的主题会从列表里收起"
        );
      });
    });
    box.querySelector("#ldf-seen-seconds")?.addEventListener("change", (e) => {
      const sec = parseInt(e.target.value, 10);
      if (!Number.isFinite(sec)) return;
      setImpressionSeconds(sec);
      toast(`已把「刷过」判定调整为可见 ${sec} 秒`);
    });
    box.querySelector('[data-act="seen-reset"]')?.addEventListener("click", () => {
      if (!confirm("清空本地刷过记录？规则、词库和兴趣偏好不受影响。")) return;
      resetSeenHistory();
      renderBox();
      window.dispatchEvent(new Event("ldf:refresh"));
      toast("刷过记录已清空");
    });
  }
  function bindInterestTab() {
    const box = modal2;
    box.querySelectorAll('input[name="ldf-interest-mode"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        setInterestMode(radio.value);
        renderBox();
        window.dispatchEvent(new Event("ldf:refresh"));
        toast(radio.value === "off" ? "已关闭兴趣学习，已有画像保留" : "兴趣模式已更新，刷新页面后完全生效");
      });
    });
    box.querySelector('[data-act="interest-reset"]')?.addEventListener("click", () => {
      if (!confirm("清空本地兴趣学习记录？规则、词库和豁免不受影响。")) return;
      resetInterestLearning();
      renderBox();
      window.dispatchEvent(new Event("ldf:refresh"));
      toast("兴趣记录已清空");
    });
  }
  function bindDataTab() {
    const box = modal2;
    const copyArea = async (selector) => {
      const ta = box.querySelector(selector);
      if (!ta) return;
      if (!ta.value.trim()) {
        toast("没有可复制的内容");
        return;
      }
      ta.select();
      try {
        if (document.execCommand("copy")) {
          toast("已复制到剪贴板");
          return;
        }
      } catch {
      }
      if (await copyText(ta.value)) toast("已复制到剪贴板");
      else toast("复制失败，请手动全选复制");
    };
    box.querySelector('[data-act="gen-share"]')?.addEventListener("click", () => {
      const cfg = getConfig();
      const payload = { v: 1, rules: cfg.rules, lexicons: cfg.lexicons };
      if (box.querySelector("#ldf-share-interest")?.checked === true) {
        payload.interest = exportInterestShare();
      }
      const ta = box.querySelector("#ldf-share-out");
      if (ta) ta.value = encodeShare(payload);
      toast("分享码已生成");
    });
    box.querySelector('[data-act="copy-share"]')?.addEventListener("click", () => {
      void copyArea("#ldf-share-out");
    });
    box.querySelector('[data-act="import-share"]')?.addEventListener("click", () => {
      const code = box.querySelector("#ldf-share-in")?.value || "";
      if (!code.trim()) {
        toast("请先粘贴分享码");
        return;
      }
      const decoded = decodeShare(code);
      if (!decoded.ok) {
        toast(`导入失败：${decoded.error}`);
        return;
      }
      if (!confirm("导入分享码会覆盖当前规则与词库，兴趣画像会合并。确定？")) return;
      const payload = decoded.payload;
      if (payload.rules || payload.lexicons) {
        const input = {};
        if (payload.rules) input.rules = payload.rules;
        if (payload.lexicons) input.lexicons = payload.lexicons;
        const r = importJSON(JSON.stringify(input));
        if (!r.ok) {
          toast(`导入失败：${r.error}`);
          return;
        }
      }
      if (payload.interest) mergeInterestShare(payload.interest);
      app().recompile();
      refreshAll();
      toast("分享码已导入，刷新页面后完全生效");
    });
    box.querySelector('[data-act="copy-export"]')?.addEventListener("click", () => {
      void copyArea("#ldf-export");
    });
    box.querySelector('[data-act="import"]')?.addEventListener("click", () => {
      const text = box.querySelector("#ldf-import")?.value || "";
      if (!text.trim()) {
        toast("请先粘贴 JSON");
        return;
      }
      const r = importJSON(text);
      if (!r.ok) {
        toast(`导入失败：${r.error}`);
        return;
      }
      app().recompile();
      refreshAll();
      toast("配置已导入，刷新页面后生效");
    });
    box.querySelector('[data-act="save-ex"]')?.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.exemptions.topicIds = splitList(box.querySelector("#ldf-ex-ids")?.value || "").map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n));
      cfg.exemptions.titleKeywords = splitList(box.querySelector("#ldf-ex-words")?.value || "");
      app().save();
      toast("豁免名单已保存");
    });
    box.querySelector('[data-act="clear-ex"]')?.addEventListener("click", () => {
      const cfg = getConfig();
      cfg.exemptions = { topicIds: [], titleKeywords: [] };
      app().save();
      renderBox();
      toast("豁免已清空");
    });
  }

  // src/ui/styles.ts
  var CSS = `
:root {
  --ldf-bg: var(--secondary, #ffffff);
  --ldf-fg: var(--primary, #222222);
  --ldf-muted: var(--primary-medium, #909090);
  --ldf-border: var(--primary-low, #e9e9e9);
  --ldf-border-strong: var(--primary-low-mid, #bdbdbd);
  --ldf-chip: var(--primary-very-low, #f8f8f8);
  --ldf-hover: var(--d-hover, #f2f2f2);
  --ldf-accent: var(--tertiary, #0088cc);
  --ldf-accent-hover: var(--tertiary-hover, #006699);
  --ldf-accent-soft: color-mix(in srgb, var(--tertiary, #0088cc) 12%, transparent);
  --ldf-selected: var(--d-selected, #d1f0ff);
  --ldf-danger: var(--danger, #c80001);
  --ldf-success: var(--success, #009900);
  --ldf-radius: var(--d-border-radius, 4px);
  --ldf-radius-large: var(--d-border-radius-large, 8px);
  --ldf-shadow: 0 8px 30px rgba(0, 0, 0, .2);
  --ldf-shadow-modal: 0 8px 60px rgba(0, 0, 0, .25);
  --ldf-header-fg: var(--header_primary, #333333);
  --ldf-header-muted: var(--header_primary-low-mid, #d0d0d0);
}
.ldf-topbar-mount { display: inline-flex; align-items: center; list-style: none; accent-color: var(--ldf-accent); min-width: 0; }
.ldf-topbar-mount.ldf-floating { position: fixed; right: 14px; bottom: 14px; z-index: 99990; background: var(--ldf-bg); border: 1px solid var(--ldf-border-strong); border-radius: var(--ldf-radius-large); padding: 5px 7px; box-shadow: var(--ldf-shadow); }
.ldf-topbar-group { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.ldf-btn { font: inherit; font-size: 13px; color: var(--ldf-fg); background: var(--ldf-bg); border: 1px solid var(--ldf-border-strong); border-radius: var(--ldf-radius); padding: 5px 10px; cursor: pointer; transition: background-color .12s, border-color .12s, color .12s; }
.ldf-btn:hover { background: var(--ldf-hover); }
.ldf-btn:disabled { opacity: .5; cursor: default; }
.ldf-btn.ldf-primary { background: var(--ldf-accent); border-color: var(--ldf-accent); color: var(--ldf-bg); }
.ldf-btn.ldf-primary:hover { background: var(--ldf-accent-hover); border-color: var(--ldf-accent-hover); }
.ldf-btn.ldf-danger { color: var(--ldf-danger); border-color: color-mix(in srgb, var(--ldf-danger) 40%, var(--ldf-border-strong)); }
.ldf-btn.ldf-danger:hover { background: color-mix(in srgb, var(--ldf-danger) 8%, transparent); }
.ldf-icon-btn, .ldf-count-btn { position: relative; width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; border: 0; border-radius: var(--ldf-radius); background: transparent; color: var(--ldf-header-muted); cursor: pointer; transition: background-color .12s, color .12s; }
.ldf-icon-btn:hover, .ldf-count-btn:hover { background: var(--ldf-hover); color: var(--ldf-header-fg); }
.ldf-count-btn[hidden] { display: none; }
.ldf-count-badge, .ldf-seen-badge { position: absolute; top: 1px; right: 0; min-width: 15px; height: 15px; padding: 0 3px; box-sizing: border-box; border-radius: 999px; background: var(--ldf-accent); color: #fff; font-size: 10px; font-weight: 700; line-height: 15px; text-align: center; pointer-events: none; }
.ldf-count-empty .ldf-count-badge { display: none; }
.ldf-seen-btn[hidden] { display: none; }
.ldf-floating .ldf-icon-btn, .ldf-floating .ldf-count-btn { color: var(--ldf-muted); }
.ldf-floating .ldf-icon-btn:hover, .ldf-floating .ldf-count-btn:hover { color: var(--ldf-fg); }
.ldf-bucket-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 0 0 10px; padding: 8px 12px; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); background: var(--ldf-chip); color: var(--ldf-muted); font-size: 13px; }
.ldf-bucket-bar[data-mode="preview"] { background: var(--ldf-accent-soft); border-color: color-mix(in srgb, var(--ldf-accent) 28%, var(--ldf-border)); }
.ldf-bucket-main b { color: var(--ldf-fg); }
.ldf-bucket-actions { display: flex; gap: 6px; margin-left: auto; }
.ldf-bucket-btn { font-size: 12.5px; padding: 3px 9px; }
html:not(.ldf-seen-open) .ldf-folded { display: none !important; }
.ldf-profiles { margin-bottom: 14px; }
.ldf-profiles-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; font-size: 13px; }
.ldf-profile-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
.ldf-profile { text-align: left; font: inherit; color: var(--ldf-fg); background: var(--ldf-bg); border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); padding: 9px 10px; cursor: pointer; display: flex; flex-direction: column; gap: 3px; transition: border-color .12s, background-color .12s; }
.ldf-profile:hover { border-color: var(--ldf-accent); background: var(--ldf-accent-soft); }
.ldf-profile b { font-size: 13.5px; }
.ldf-profile span { font-size: 12px; color: var(--ldf-muted); }
.ldf-profile em { font-style: normal; font-size: 11.5px; color: var(--ldf-muted); line-height: 1.45; }
.ldf-interest-wrap { display: inline-flex; align-items: center; gap: 5px; margin-left: 7px; vertical-align: middle; }
.ldf-interest-badge { display: inline-flex; align-items: center; white-space: nowrap; font-size: 11px; line-height: 18px; padding: 0 7px; border-radius: 999px; color: var(--ldf-accent); background: var(--ldf-accent-soft); border: 1px solid color-mix(in srgb, var(--ldf-accent) 30%, transparent); cursor: help; }
.ldf-interest-badge.ldf-interest-cold { color: var(--ldf-muted); background: var(--ldf-chip); border-color: var(--ldf-border); }
.ldf-seen-chip { display: inline-flex; align-items: center; white-space: nowrap; font-size: 11px; line-height: 18px; padding: 0 7px; border-radius: 999px; color: var(--ldf-muted); background: var(--ldf-chip); border: 1px solid var(--ldf-border); cursor: help; }
.ldf-seen-chip.ldf-seen-new { color: var(--ldf-accent); background: var(--ldf-accent-soft); border-color: color-mix(in srgb, var(--ldf-accent) 30%, transparent); }
.ldf-interest-actions { display: inline-flex; gap: 3px; opacity: 0; transition: opacity .12s; }
tr:hover .ldf-interest-actions, .ldf-interest-actions:focus-within { opacity: 1; }
.ldf-interest-btn { font: inherit; font-size: 11px; line-height: 18px; padding: 0 6px; color: var(--ldf-muted); background: var(--ldf-bg); border: 1px solid var(--ldf-border); border-radius: 999px; cursor: pointer; transition: color .12s, border-color .12s, background-color .12s; }
.ldf-interest-btn.like:hover { color: var(--ldf-success); border-color: color-mix(in srgb, var(--ldf-success) 45%, var(--ldf-border)); }
.ldf-interest-btn.dislike:hover { color: var(--ldf-danger); border-color: color-mix(in srgb, var(--ldf-danger) 45%, var(--ldf-border)); }
.ldf-interest-btn.ldf-on { color: var(--ldf-accent); border-color: var(--ldf-accent); background: var(--ldf-accent-soft); font-weight: 600; }
.ldf-interest-btn:disabled { cursor: default; opacity: .65; }
.ldf-interest-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
.ldf-interest-stat { padding: 10px 8px; text-align: center; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); background: var(--ldf-chip); }
.ldf-interest-stat b { display: block; font-size: 18px; color: var(--ldf-accent); }
.ldf-interest-stat span { font-size: 11.5px; color: var(--ldf-muted); }
.ldf-interest-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-bottom: 14px; }
.ldf-interest-col { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); }
.ldf-interest-col > b { font-size: 13px; }
.ldf-interest-chip { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 7px; background: var(--ldf-chip); border-radius: var(--ldf-radius); font-size: 12px; }
.ldf-interest-chip em { font-style: normal; color: var(--ldf-muted); }
@media (hover: none) { .ldf-interest-actions { opacity: 1; } }
#ldf-welcome { position: fixed; inset: 0; z-index: 99998; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .45); opacity: 0; transition: opacity .18s; accent-color: var(--ldf-accent); }
#ldf-welcome.ldf-welcome-open { opacity: 1; }
.ldf-welcome-card { width: min(560px, 100%); max-height: calc(100vh - 36px); overflow: auto; background: var(--ldf-bg); color: var(--ldf-fg); border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius-large); padding: 20px; box-shadow: var(--ldf-shadow-modal); }
.ldf-welcome-kicker { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--ldf-accent); font-weight: 700; }
.ldf-welcome-heading { margin: 6px 0 8px; font-size: 20px; line-height: 1.35; }
.ldf-welcome-copy { margin: 0 0 12px; font-size: 13.5px; color: var(--ldf-muted); line-height: 1.6; }
.ldf-welcome-list { list-style: none; margin: 0 0 12px; padding: 0; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); overflow: hidden; }
.ldf-welcome-list li { padding: 8px 10px; border-bottom: 1px solid var(--ldf-border); display: flex; flex-direction: column; gap: 2px; }
.ldf-welcome-list li:last-child { border-bottom: 0; }
.ldf-welcome-title { font-size: 13px; }
.ldf-welcome-reason { font-size: 11.5px; color: var(--ldf-danger); }
.ldf-welcome-actions { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0 8px; }
#ldf-drawer { position: fixed; inset: 0; z-index: 99995; display: none; accent-color: var(--ldf-accent); }
#ldf-drawer.ldf-open { display: block; }
.ldf-drawer-overlay { position: absolute; inset: 0; background: rgba(0, 0, 0, .5); opacity: 0; transition: opacity .18s; }
#ldf-drawer.ldf-on .ldf-drawer-overlay { opacity: 1; }
.ldf-drawer-panel { position: absolute; top: 0; right: 0; bottom: 0; width: min(440px, 100vw); background: var(--ldf-bg); color: var(--ldf-fg); border-left: 1px solid var(--ldf-border); box-shadow: -8px 0 30px rgba(0, 0, 0, .18); display: flex; flex-direction: column; transform: translateX(24px); opacity: 0; transition: transform .18s, opacity .18s; }
#ldf-drawer.ldf-on .ldf-drawer-panel { transform: none; opacity: 1; }
.ldf-drawer-header { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid var(--ldf-border); font-size: 15px; font-weight: 600; }
.ldf-drawer-header b { color: var(--ldf-accent); }
.ldf-drawer-tabs { display: flex; gap: 4px; }
.ldf-drawer-tab { font: inherit; font-size: 14px; font-weight: 600; color: var(--ldf-muted); background: transparent; border: 0; border-bottom: 2px solid transparent; padding: 4px 6px; cursor: pointer; }
.ldf-drawer-tab:hover { color: var(--ldf-fg); }
.ldf-drawer-tab.ldf-on { color: var(--ldf-fg); border-bottom-color: var(--ldf-accent); }
.ldf-drawer-tab b { margin-left: 2px; }
.ldf-drawer-close { border: 0; background: transparent; color: var(--ldf-muted); font-size: 20px; cursor: pointer; line-height: 1; }
.ldf-drawer-close:hover { color: var(--ldf-fg); }
.ldf-drawer-body { flex: 1; overflow-y: auto; padding: 8px 0; }
.ldf-drawer-empty { padding: 32px 16px; text-align: center; color: var(--ldf-muted); font-size: 14px; }
.ldf-item { padding: 10px 16px; border-bottom: 1px solid var(--ldf-border); }
.ldf-item-title { color: var(--ldf-fg); font-size: 14px; font-weight: 600; text-decoration: none; line-height: 1.45; display: block; }
.ldf-item-title:hover { color: var(--ldf-accent); }
.ldf-item-meta { margin-top: 4px; font-size: 12px; color: var(--ldf-muted); display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
.ldf-item-meta a { color: var(--ldf-muted); text-decoration: none; }
.ldf-item-cat { border: 1px solid var(--ldf-border-strong); border-radius: var(--ldf-radius); padding: 0 5px; }
.ldf-item-reason { margin-top: 5px; font-size: 12px; color: var(--ldf-muted); background: var(--ldf-accent-soft); border-radius: var(--ldf-radius); padding: 4px 8px; display: inline-block; }
.ldf-item-actions { margin-top: 6px; display: flex; gap: 8px; }
.ldf-item-actions .ldf-btn { font-size: 12px; padding: 3px 8px; }
.ldf-seen-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--ldf-border); }
.ldf-seen-toolbar-actions { display: flex; gap: 6px; margin-left: auto; }
.ldf-seen-toolbar .ldf-btn { font-size: 12px; padding: 3px 8px; }
.ldf-seen-item .ldf-seen-chip { margin-left: auto; }
.ldf-item-badge { font-size: 11px; border-radius: var(--ldf-radius); padding: 0 4px; background: var(--ldf-chip); color: var(--ldf-muted); border: 1px solid var(--ldf-border); }
#ldf-modal { position: fixed; inset: 0; z-index: 99999; display: none; background: rgba(0, 0, 0, .5); align-items: flex-start; justify-content: center; padding: 36px 14px 14px; overflow-y: auto; accent-color: var(--ldf-accent); }
#ldf-modal.ldf-open { display: flex; }
.ldf-modal-box { width: min(760px, 100%); background: var(--ldf-bg); color: var(--ldf-fg); border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); box-shadow: var(--ldf-shadow-modal); display: flex; flex-direction: column; max-height: calc(100vh - 60px); overflow: hidden; }
.ldf-modal-header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--ldf-border); }
.ldf-modal-title { font-size: 16px; font-weight: 600; }
.ldf-modal-sub { font-size: 12px; color: var(--ldf-muted); margin-top: 2px; }
.ldf-modal-close { border: 0; background: transparent; color: var(--ldf-muted); font-size: 20px; cursor: pointer; line-height: 1; }
.ldf-modal-close:hover { color: var(--ldf-fg); }
.ldf-tabs { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 18px; border-bottom: 1px solid var(--ldf-border); }
.ldf-tab { border: 0; background: transparent; color: var(--ldf-muted); font: inherit; font-size: 13.5px; padding: 10px 10px 8px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; transition: color .12s; }
.ldf-tab:hover { color: var(--ldf-fg); }
.ldf-tab.ldf-on { color: var(--ldf-accent); border-bottom-color: var(--ldf-accent); font-weight: 600; }
.ldf-modal-body { padding: 14px 18px; overflow-y: auto; }
.ldf-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
.ldf-toolbar .ldf-spacer { flex: 1; }
.ldf-rule-row { display: flex; align-items: center; gap: 10px; padding: 10px; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); margin-bottom: 8px; flex-wrap: wrap; }
.ldf-rule-row:hover { border-color: var(--ldf-border-strong); }
.ldf-rule-main { flex: 1; min-width: 200px; }
.ldf-rule-name { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ldf-rule-sub { font-size: 12px; color: var(--ldf-muted); margin-top: 3px; word-break: break-all; }
.ldf-chip { font-size: 11px; border-radius: var(--ldf-radius); padding: 1px 6px; background: var(--ldf-chip); color: var(--ldf-muted); border: 1px solid var(--ldf-border); }
.ldf-chip.ldf-filter { color: var(--ldf-danger); background: color-mix(in srgb, var(--ldf-danger) 8%, transparent); border-color: color-mix(in srgb, var(--ldf-danger) 25%, transparent); }
.ldf-chip.ldf-highlight { color: var(--ldf-success); background: color-mix(in srgb, var(--ldf-success) 8%, transparent); border-color: color-mix(in srgb, var(--ldf-success) 25%, transparent); }
.ldf-chip.ldf-err { color: var(--ldf-danger); border-color: color-mix(in srgb, var(--ldf-danger) 40%, transparent); }
.ldf-dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.ldf-switch { position: relative; width: 36px; height: 20px; flex: none; }
.ldf-switch input { opacity: 0; width: 0; height: 0; }
.ldf-slider { position: absolute; inset: 0; background: var(--ldf-chip); border: 1px solid var(--ldf-border-strong); border-radius: 999px; cursor: pointer; transition: background .15s, border-color .15s; }
.ldf-slider::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--ldf-muted); transition: transform .15s, background .15s; }
.ldf-switch input:checked + .ldf-slider { background: var(--ldf-accent); border-color: var(--ldf-accent); }
.ldf-switch input:checked + .ldf-slider::after { transform: translateX(16px); background: #fff; }
.ldf-mini { border: 1px solid var(--ldf-border-strong); background: var(--ldf-bg); color: var(--ldf-muted); border-radius: var(--ldf-radius); width: 26px; height: 26px; cursor: pointer; font-size: 12px; transition: color .12s, border-color .12s; }
.ldf-mini:hover:not(:disabled) { color: var(--ldf-accent); border-color: var(--ldf-accent); }
.ldf-mini:disabled { opacity: .35; cursor: default; }
.ldf-field { margin-bottom: 14px; }
.ldf-field > label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
.ldf-hint { font-size: 12px; color: var(--ldf-muted); margin-top: 4px; line-height: 1.5; }
.ldf-input, .ldf-select, .ldf-textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13.5px; color: var(--ldf-fg); background: var(--ldf-bg); border: 1px solid var(--ldf-border-strong); border-radius: var(--ldf-radius); padding: 7px 10px; }
.ldf-input::placeholder, .ldf-textarea::placeholder { color: var(--ldf-muted); }
.ldf-input:focus, .ldf-select:focus, .ldf-textarea:focus { outline: none; border-color: var(--ldf-accent); box-shadow: 0 0 0 3px var(--ldf-accent-soft); }
.ldf-textarea { min-height: 90px; resize: vertical; font-family: ui-monospace, monospace; font-size: 12.5px; line-height: 1.6; }
.ldf-inline { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.ldf-inline .ldf-num { width: 76px; }
.ldf-cat-list { display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 8px 10px; border: 1px solid var(--ldf-border); border-radius: var(--ldf-radius); max-height: 160px; overflow-y: auto; }
.ldf-cat-item { font-size: 13px; display: inline-flex; align-items: center; gap: 5px; }
.ldf-seg { display: inline-flex; border: 1px solid var(--ldf-border-strong); border-radius: var(--ldf-radius); overflow: hidden; }
.ldf-seg label { font-size: 13px; padding: 5px 12px; cursor: pointer; color: var(--ldf-muted); transition: background-color .12s, color .12s; }
.ldf-seg label + label { border-left: 1px solid var(--ldf-border-strong); }
.ldf-seg label:hover { background: var(--ldf-hover); }
.ldf-seg input { position: absolute; opacity: 0; pointer-events: none; }
.ldf-seg input:checked + span { color: var(--ldf-accent); font-weight: 600; }
.ldf-seg label:has(input:checked) { background: var(--ldf-selected); }
.ldf-modal-footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 18px; border-top: 1px solid var(--ldf-border); flex-wrap: wrap; }
.ldf-footer-left { font-size: 12px; color: var(--ldf-muted); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
#ldf-toast-host { position: fixed; left: 50%; bottom: 40px; transform: translateX(-50%); z-index: 100000; display: flex; flex-direction: column; gap: 8px; align-items: center; pointer-events: none; }
.ldf-toast { background: var(--ldf-bg); color: var(--ldf-fg); border: 1px solid var(--ldf-border-strong); font-size: 13px; border-radius: var(--ldf-radius); padding: 9px 14px; opacity: 0; transform: translateY(8px); transition: opacity .2s, transform .2s; max-width: min(560px, 90vw); box-shadow: 0 4px 24px rgba(0, 0, 0, .18); }
.ldf-toast.ldf-toast-in { opacity: 1; transform: none; }
/* 行高亮：普通表格主题用首列内阴影；Horizon 等卡片主题把 tr 设成 grid、单元格 display:contents，
   首列内阴影不会渲染，需要给整行铺一层底色并描边。 */
tr.ldf-highlight {
  --ldf-hl-soft: color-mix(in srgb, var(--ldf-hl, var(--success, #009900)) 16%, transparent);
  background-image: linear-gradient(var(--ldf-hl-soft), var(--ldf-hl-soft)) !important;
  box-shadow: inset 3px 0 0 var(--ldf-hl, var(--success, #009900));
}
tr.ldf-highlight:hover {
  --ldf-hl-soft: color-mix(in srgb, var(--ldf-hl, var(--success, #009900)) 24%, transparent);
}
.topic-list.--d-topic-cards tr.ldf-highlight {
  box-shadow:
    inset 3px 0 0 var(--ldf-hl, var(--success, #009900)),
    inset 0 0 0 1px color-mix(in srgb, var(--ldf-hl, var(--success, #009900)) 40%, transparent) !important;
}
tr.ldf-highlight > td:first-child { box-shadow: inset 3px 0 0 var(--ldf-hl, var(--success, #009900)); }
tr.ldf-highlight .title { color: inherit; }
/* 预览模式：保留行但淡化，让用户先看到判定结果，再决定是否真正隐藏。 */
tr.ldf-would-filter { opacity: .55; box-shadow: inset 3px 0 0 color-mix(in srgb, var(--ldf-danger) 55%, transparent); transition: opacity .12s; }
tr.ldf-would-filter:hover { opacity: .82; }
.topic-list.--d-topic-cards tr.ldf-would-filter { box-shadow: inset 3px 0 0 color-mix(in srgb, var(--ldf-danger) 55%, transparent); }
.ldf-btn:focus-visible, .ldf-icon-btn:focus-visible, .ldf-count-btn:focus-visible, .ldf-drawer-tab:focus-visible, .ldf-profile:focus-visible, .ldf-tab:focus-visible, .ldf-mini:focus-visible, .ldf-drawer-close:focus-visible, .ldf-modal-close:focus-visible, .ldf-switch input:focus-visible + .ldf-slider, .ldf-seg label:has(input:focus-visible), .ldf-interest-btn:focus-visible { outline: 2px solid var(--ldf-accent); outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) {
  .ldf-drawer-panel, .ldf-drawer-overlay, .ldf-toast, .ldf-btn, .ldf-icon-btn, .ldf-count-btn, .ldf-profile, .ldf-tab, .ldf-mini, .ldf-slider, .ldf-slider::after, .ldf-interest-actions, .ldf-interest-btn, #ldf-welcome, tr.ldf-would-filter { transition: none; }
}
@media (max-width: 640px) {
  #ldf-modal { padding: 0; }
  .ldf-modal-box { max-height: 100vh; min-height: 100vh; border-radius: 0; width: 100%; border: 0; }
  .ldf-drawer-panel { width: 100vw; }
}
`;

  // src/ui/topbar.ts
  var GEAR_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
  var FILTER_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/></svg>';
  var SEEN_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  var group = null;
  var mountEl = null;
  var countBtn = null;
  var countBadge = null;
  var seenBtn = null;
  var seenBadge = null;
  var floating = false;
  var overflowFloating = false;
  var overflowViewportWidth = 0;
  function findHeaderContainer() {
    const candidates = [
      "ul.d-header-icons",
      ".d-header .header-buttons",
      ".d-header .icons",
      ".d-header-icons",
      ".header-buttons"
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && el.getBoundingClientRect().width > 0) return el;
    }
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }
  function buildGroup() {
    if (group) return;
    group = document.createElement("div");
    group.className = "ldf-topbar-group";
    const gear = document.createElement("button");
    gear.type = "button";
    gear.className = "ldf-icon-btn";
    gear.title = "LinuxDo 智能降噪设置";
    gear.setAttribute("aria-label", "设置");
    gear.innerHTML = GEAR_SVG;
    gear.addEventListener("click", () => app().openSettings());
    countBtn = document.createElement("button");
    countBtn.type = "button";
    countBtn.className = "ldf-count-btn";
    countBtn.setAttribute("aria-live", "polite");
    countBtn.innerHTML = `${FILTER_SVG}<span class="ldf-count-badge" aria-hidden="true"></span>`;
    countBadge = countBtn.querySelector(".ldf-count-badge");
    countBtn.addEventListener("click", () => {
      const page = getCurrentPage();
      if (isFilterablePage(page)) app().openDrawer("filtered");
      else app().openSettings();
    });
    seenBtn = document.createElement("button");
    seenBtn.type = "button";
    seenBtn.className = "ldf-icon-btn ldf-seen-btn";
    seenBtn.setAttribute("aria-live", "polite");
    seenBtn.innerHTML = `${SEEN_SVG}<span class="ldf-seen-badge" aria-hidden="true"></span>`;
    seenBadge = seenBtn.querySelector(".ldf-seen-badge");
    seenBtn.addEventListener("click", () => {
      if (isFilterablePage(getCurrentPage())) app().openDrawer("seen");
      else app().openSettings("seen");
    });
    group.appendChild(gear);
    group.appendChild(countBtn);
    group.appendChild(seenBtn);
  }
  function debugLog(...args) {
    try {
      if (app().getConfig().debug) console.log("%c[LD-SF]", "color:#3aa", ...args);
    } catch {
    }
  }
  function makeMount(isLi) {
    const el = document.createElement(isLi ? "li" : "div");
    el.className = "ldf-topbar-mount";
    if (group) el.appendChild(group);
    return el;
  }
  function floatMount(reason) {
    if (!mountEl) return;
    floating = true;
    overflowFloating = reason === "overflow";
    mountEl.classList.add("ldf-floating");
    (document.body || document.documentElement).appendChild(mountEl);
    debugLog(
      reason === "overflow" ? "顶栏按钮超出视口，已切换为浮动模式以免页面横向错位" : "导航栏容器不可见，顶栏按钮切换为浮动模式"
    );
  }
  var overflowRaf = 0;
  function scheduleOverflowCheck() {
    if (overflowRaf) return;
    overflowRaf = requestAnimationFrame(() => {
      overflowRaf = 0;
      if (!mountEl || floating || !document.contains(mountEl)) return;
      const rect = mountEl.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      if (rect.width < 2 || rect.height < 2) {
        floatMount("hidden");
        return;
      }
      if (rect.left < -0.5 || rect.right > viewportWidth + 0.5) {
        overflowViewportWidth = viewportWidth;
        floatMount("overflow");
      }
    });
  }
  function mountTo(container) {
    if (container) {
      mountEl = makeMount(container instanceof HTMLUListElement);
      container.appendChild(mountEl);
      floating = false;
      overflowFloating = false;
      mountEl.classList.remove("ldf-floating");
      debugLog("顶栏按钮已挂载到站点导航栏");
    } else {
      if (!mountEl) mountEl = makeMount(false);
      floatMount("hidden");
    }
    observeContainer(container ?? findHeaderContainer());
    updateCount();
  }
  function canRetryHeader() {
    if (!overflowFloating) return true;
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    return viewportWidth > overflowViewportWidth + 16;
  }
  function ensureTopbar() {
    try {
      buildGroup();
      const container = findHeaderContainer();
      const targetContainer = container && container.getBoundingClientRect().width > 0 ? container : null;
      const attached = mountEl !== null && document.contains(mountEl);
      if (attached && floating) {
        if (!overflowFloating) {
          if (!targetContainer) {
            updateCount();
            return;
          }
        } else if (!targetContainer || !canRetryHeader()) {
          updateCount();
          return;
        }
        overflowFloating = false;
      } else if (mountEl && document.contains(mountEl)) {
        if (targetContainer && mountEl.parentElement === targetContainer) {
          updateCount();
          return;
        }
        if (!targetContainer && mountEl.parentElement === document.body) {
          updateCount();
          return;
        }
      }
      mountEl?.remove();
      mountTo(targetContainer);
    } catch (e) {
      console.error("[LD-SF] 挂载顶栏按钮失败", e);
    }
  }
  function updateCount() {
    if (!countBtn) return;
    syncCurrentPage();
    const page = getCurrentPage();
    const filterable = isFilterablePage(page);
    const n = filteredCount();
    countBtn.hidden = !filterable;
    if (countBadge) countBadge.textContent = n > 99 ? "99+" : String(n);
    countBtn.classList.toggle("ldf-count-empty", n === 0);
    countBtn.title = filterable ? `查看本页被过滤的 ${n} 个主题` : "打开降噪设置";
    countBtn.setAttribute("aria-label", filterable ? `查看本页被过滤的 ${n} 个主题` : "打开降噪设置");
    const seen = filterable ? currentSeenEntries() : [];
    let seenActive = false;
    try {
      seenActive = seenRuntimeActive(app().getConfig());
    } catch {
      seenActive = false;
    }
    if (seenBtn) {
      const show = filterable && seenActive && seen.length > 0;
      seenBtn.hidden = !show;
      if (seenBadge) seenBadge.textContent = seen.length > 99 ? "99+" : String(seen.length);
      const label = `查看本页刷过的 ${seen.length} 个主题`;
      seenBtn.title = label;
      seenBtn.setAttribute("aria-label", label);
    }
    scheduleOverflowCheck();
  }
  var ensureRaf = 0;
  function scheduleEnsure() {
    if (ensureRaf) return;
    ensureRaf = requestAnimationFrame(() => {
      ensureRaf = 0;
      ensureTopbar();
    });
  }
  var resizeObserver = null;
  function observeContainer(container) {
    if (typeof ResizeObserver === "undefined") return;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (!container) return;
    resizeObserver = new ResizeObserver(() => scheduleEnsure());
    resizeObserver.observe(container);
  }
  function installTopbarListeners() {
    window.addEventListener("ldf:refresh", updateCount);
    window.addEventListener("ldf:seen", updateCount);
    window.addEventListener("ldf:page", () => {
      updateCount();
      scheduleEnsure();
    });
    const remountIfLost = () => {
      if (!mountEl || !document.contains(mountEl)) ensureTopbar();
    };
    let raf3 = 0;
    const startObserving = () => {
      const mo = new MutationObserver(() => {
        if (raf3) return;
        raf3 = requestAnimationFrame(() => {
          raf3 = 0;
          remountIfLost();
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startObserving();
    else document.addEventListener("DOMContentLoaded", startObserving, { once: true });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) scheduleEnsure();
    });
    window.addEventListener("resize", scheduleEnsure);
  }

  // src/main.ts
  var catMap = null;
  var compiled = { rules: [], errors: /* @__PURE__ */ new Map() };
  function recompile() {
    const cfg = getConfig();
    compiled = compileRules(cfg.masterEnabled ? cfg.rules : [], catMap);
  }
  function boot() {
    injectStyles(CSS);
    restoreSeenOpen();
    loadConfig();
    recompile();
    const appImpl = {
      getConfig,
      save() {
        saveConfig();
        recompile();
        updateCount();
      },
      recompile,
      getCatMap: () => catMap,
      getFiltered: () => currentFilteredEntries(),
      exemptTopic(id) {
        const cfg = getConfig();
        if (!cfg.exemptions.topicIds.includes(id)) cfg.exemptions.topicIds.push(id);
        saveConfig();
        toast("已豁免此帖：下次刷新后不再被过滤");
      },
      openDrawer,
      openSettings,
      toast,
      refreshCount: () => updateCount(),
      ruleErrors: () => compiled.errors
    };
    setApp(appImpl);
    const host2 = {
      getConfig,
      getState: () => compiled,
      getCatMap: () => catMap,
      setCatMap(m) {
        catMap = m;
      },
      onCatMapReady() {
        recompile();
      },
      onBucketChange() {
        updateCount();
        window.dispatchEvent(new Event("ldf:bucket"));
      },
      onPageChange() {
        updateCount();
        window.dispatchEvent(new Event("ldf:page"));
      },
      log: (...args) => {
        if (getConfig().debug) console.log("%c[LD-SF]", "color:#3aa", ...args);
      }
    };
    installTopbarListeners();
    installBucketBar();
    installOnboarding();
    installInterestTracking();
    void installInterceptors(host2);
    const onReady = () => {
      syncCurrentPage();
      ensureTopbar();
      if (getConfig().debug) console.log("%c[LD-SF]", "color:#3aa", `启动完成 v${"0.4.1"}`);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });
    else onReady();
    try {
      GM_registerMenuCommand("打开 LinuxDo 智能降噪设置", () => openSettings());
      GM_registerMenuCommand("查看本地兴趣画像", () => openSettings("interest"));
      GM_registerMenuCommand("查看已过滤列表", () => openDrawer("filtered"));
      GM_registerMenuCommand("查看已刷过主题", () => openDrawer("seen"));
      GM_registerMenuCommand("暂停 / 启用降噪", () => {
        const cfg = getConfig();
        cfg.masterEnabled = !cfg.masterEnabled;
        saveConfig();
        recompile();
        updateCount();
        toast(`降噪已${cfg.masterEnabled ? "启用" : "暂停"}，刷新页面后生效`);
      });
    } catch {
    }
  }
  boot();
})();
