import type { Topic, TopicTag } from './types';

function intOf(el: Element | null): number | undefined {
  if (!el) return undefined;
  const n = parseInt((el.textContent || '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeTags(raw: unknown): TopicTag[] {
  if (!Array.isArray(raw)) return [];
  const out: TopicTag[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const name = item.trim();
      if (name && !out.some((t) => t.name === name)) out.push({ name });
      continue;
    }
    if (item && typeof item === 'object') {
      const rec = item as { name?: unknown; slug?: unknown };
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      if (name && !out.some((t) => t.name === name)) {
        out.push({ name, slug: typeof rec.slug === 'string' ? rec.slug : undefined });
      }
    }
  }
  return out;
}

export function topicIdFromHref(href: string): number | null {
  const m = /(?:^|\/)t\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/.exec(href);
  if (!m) return null;
  const id = parseInt(m[1], 10);
  return Number.isFinite(id) ? id : null;
}

/**
 * 找到列表里的主题行。不同主题可能把 data-topic-id 放在 tr、卡片 div
 * 或更外层容器上，这里取“包含标题链接的最外层 data-topic-id 元素”，
 * 避免把标题链接自身（它也带 data-topic-id）误当成行。
 */
export function topicRows(): HTMLElement[] {
  const out: HTMLElement[] = [];
  document.querySelectorAll<HTMLElement>('[data-topic-id]').forEach((el) => {
    if (el.matches('a, button, input, textarea, select')) return;
    if (el.parentElement?.closest('[data-topic-id]')) return;
    if (!el.querySelector('a.raw-topic-link, a.title, .topic-list-item-title, a[href*="/t/"]')) return;
    out.push(el);
  });
  return out;
}

/** 从列表行提取主题；Discourse 普通表格与卡片主题共用这套选择器。 */
export function getDomTopic(row: HTMLElement): Topic | null {
  const id = parseInt(row.getAttribute('data-topic-id') || '', 10);
  if (!Number.isFinite(id)) return null;
  const titleEl = row.querySelector<HTMLElement>('a.raw-topic-link, a.title, .topic-list-item-title');
  const title = (titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const catAttr = row.getAttribute('data-category-id');
  const categoryId = catAttr ? parseInt(catAttr, 10) : 0;
  const tags: TopicTag[] = [];
  row.querySelectorAll<HTMLElement>('a.discourse-tag').forEach((a) => {
    const name = a.getAttribute('data-tag-name') || (a.textContent || '').trim();
    if (name && !tags.some((t) => t.name === name)) tags.push({ name });
  });
  const replies = intOf(row.querySelector('.posts .number, .posts-map .number'));
  const views = intOf(row.querySelector('.views .number'));
  return {
    id,
    title,
    category_id: Number.isFinite(categoryId) ? categoryId : 0,
    tags,
    posts_count: replies != null ? replies + 1 : undefined,
    views,
  };
}

/** 从帖子详情页的预载数据 / DOM 提取主题，用于记录停留与点赞。 */
export function getTopicFromDocument(): Topic | null {
  const urlId = topicIdFromHref(location.pathname);
  let raw: unknown = null;
  try {
    const script = document.querySelector<HTMLScriptElement>('script#data-preloaded');
    if (script?.textContent) {
      const outer = JSON.parse(script.textContent) as Record<string, unknown>;
      const topicRaw = outer.topic;
      raw = typeof topicRaw === 'string' ? JSON.parse(topicRaw) : topicRaw;
    }
  } catch {
    raw = null;
  }
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const parsedId = typeof rec.id === 'number' ? rec.id : urlId;
  if (!parsedId || !Number.isFinite(parsedId)) return null;

  let title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!title) {
    title = (document.querySelector<HTMLElement>('#topic-title h1, .topic-title h1, h1')?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!title) {
    title = (document.title || '').replace(/\s*[-|–]\s*linux\.do.*$/i, '').trim();
  }
  if (!title) return null;

  const categoryId = typeof rec.category_id === 'number' ? rec.category_id : 0;
  let tags = normalizeTags(rec.tags);
  if (!tags.length) {
    tags = Array.from(document.querySelectorAll<HTMLElement>('a.discourse-tag'))
      .map((a) => ({
        name: (a.getAttribute('data-tag-name') || a.textContent || '').trim(),
      }))
      .filter((t) => t.name);
  }
  const posts = typeof rec.posts_count === 'number' ? rec.posts_count : undefined;
  const views = typeof rec.views === 'number' ? rec.views : undefined;
  return { id: parsedId, title, category_id: categoryId, tags, posts_count: posts, views };
}
