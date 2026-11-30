import { recordInterest } from '../interest';
import { getDomTopic, getTopicFromDocument, topicIdFromHref } from '../topic-dom';
import type { Topic } from '../types';
import { toast } from './common';

const PENDING_KEY = 'ldf_pending_topic';
const DWELL_MIN_MS = 5000;

interface InterestGlobal {
  __ldfInterestAbort?: AbortController;
}

function isOwnUi(el: Element): boolean {
  return Boolean(el.closest('#ldf-drawer, #ldf-modal, #ldf-welcome, #ldf-bucket-bar, #ldf-toast-host'));
}

function savePending(topic: Topic): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(topic));
  } catch {
    /* sessionStorage 不可用时，详情页会退回 DOM 解析 */
  }
}

function takePending(id: number): Topic | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const topic = JSON.parse(raw) as Topic;
    if (!topic || topic.id !== id) return null;
    sessionStorage.removeItem(PENDING_KEY);
    return topic;
  } catch {
    return null;
  }
}

function pressed(el: HTMLElement): boolean {
  return (
    el.classList.contains('liked') ||
    el.classList.contains('has-like') ||
    el.classList.contains('bookmarked') ||
    el.getAttribute('aria-pressed') === 'true' ||
    el.dataset.liked === 'true' ||
    el.dataset.bookmarked === 'true'
  );
}

/** 标题链接自身也可能带 data-topic-id，不能直接 closest，否则会把链接误当主题行。 */
function findRow(el: Element): HTMLElement | null {
  const row = el.closest<HTMLElement>('tr[data-topic-id], .topic-list-item[data-topic-id], li[data-topic-id]');
  if (row) return row;
  const holder = el.closest<HTMLElement>('[data-topic-id]');
  return holder && holder !== el ? holder : null;
}

function handleFeedback(target: Element): boolean {
  const btn = target.closest<HTMLElement>('[data-ldf-interest]');
  if (!btn) return false;
  const row = findRow(btn);
  if (!row) return true;
  const topic = getDomTopic(row);
  if (!topic) return true;
  const value = btn.dataset.ldfInterest === '1' ? 1 : -1;
  const ok = recordInterest(topic, value > 0 ? 'interested' : 'not-interested');
  toast(ok ? (value > 0 ? '已记录：以后多推荐这类主题' : '已记录：以后少推荐这类主题') : '这条主题已经标记过了');
  window.dispatchEvent(new Event('ldf:refresh'));
  return true;
}

function handleReaction(target: Element): boolean {
  const like = target.closest<HTMLElement>('.like, .btn-toggle-like, .toggle-like, [data-like]');
  if (like) {
    if (!pressed(like)) {
      const topic = getTopicFromDocument();
      if (topic) recordInterest(topic, 'like');
    }
    return true;
  }
  const bookmark = target.closest<HTMLElement>('.bookmark, .btn-toggle-bookmark, .toggle-bookmark, [data-bookmark]');
  if (bookmark) {
    if (!pressed(bookmark)) {
      const topic = getTopicFromDocument();
      if (topic) recordInterest(topic, 'bookmark');
    }
    return true;
  }
  return false;
}

function handleTopicOpen(target: Element): void {
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (!link) return;
  const id = topicIdFromHref(link.getAttribute('href') || '');
  if (!id) return;
  const row = findRow(link);
  if (!row) return;
  const topic = getDomTopic(row);
  if (!topic || topic.id !== id) return;
  savePending(topic);
  recordInterest(topic, 'open');
}

function setupDwell(signal: AbortSignal): void {
  const urlId = topicIdFromHref(location.pathname);
  if (!urlId) return;
  const topic = takePending(urlId) || getTopicFromDocument();
  if (!topic) return;

  let activeMs = 0;
  let activeSince = document.visibilityState === 'visible' ? Date.now() : 0;
  let recorded = false;

  const pause = (): void => {
    if (!activeSince) return;
    activeMs += Date.now() - activeSince;
    activeSince = 0;
  };
  const flush = (): void => {
    if (recorded) return;
    pause();
    if (activeMs < DWELL_MIN_MS) return;
    recordInterest(topic, 'dwell', { seconds: activeMs / 1000 });
    recorded = true;
  };
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') {
        pause();
        flush();
      } else if (!recorded) {
        activeSince = Date.now();
      }
    },
    { signal },
  );
  window.addEventListener('pagehide', flush, { signal });
}

export function installInterestTracking(): void {
  const g = window as unknown as InterestGlobal;
  g.__ldfInterestAbort?.abort();
  const controller = new AbortController();
  g.__ldfInterestAbort = controller;
  const { signal } = controller;

  document.addEventListener(
    'click',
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
    { capture: true, signal },
  );

  const startDwell = (): void => setupDwell(signal);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startDwell, { once: true, signal });
  } else {
    startDwell();
  }
}
