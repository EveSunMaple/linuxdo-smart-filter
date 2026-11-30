import {
  formatInterestReason,
  interestReady,
  interestRuntimeActive,
  loadInterestProfile,
  scoreTopic,
} from '../interest';
import type { CategoryMap } from '../page';
import type { Config, Topic } from '../types';

export function clearInterestRow(row: HTMLElement): void {
  row.querySelector('.ldf-interest-wrap')?.remove();
  delete row.dataset.ldfInterestKey;
}

function makeButton(value: 1 | -1, label: string, cls: string, rating: 0 | 1 | -1, topicId: number): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `ldf-interest-btn ${cls}`;
  btn.dataset.ldfInterest = String(value);
  btn.dataset.ldfTopicId = String(topicId);
  btn.textContent = label;
  btn.title = value > 0 ? '多推荐这类主题（只保存在本地）' : '少推荐这类主题（只保存在本地）';
  if (rating !== 0) {
    btn.disabled = true;
    if (rating === value) btn.classList.add('ldf-on');
  }
  return btn;
}

/**
 * 把「推荐徽标 + 手动反馈」挂到主题行标题后面。
 * 行 DOM 由 Discourse 反复重建，所以用 profile 版本作为缓存键，重复调用是幂等的。
 */
export function decorateInterestRow(row: HTMLElement, topic: Topic, cfg: Config, map: CategoryMap | null = null): void {
  if (!interestRuntimeActive(cfg)) {
    clearInterestRow(row);
    return;
  }
  const profile = loadInterestProfile();
  const rating = profile.rated[String(topic.id)] || 0;
  const key = `${profile.updatedAt}:${profile.events}:${profile.mode}:${rating}`;
  if (row.dataset.ldfInterestKey === key && row.querySelector('.ldf-interest-wrap')) return;

  const titleEl = row.querySelector<HTMLElement>('a.raw-topic-link, a.title, .topic-list-item-title');
  const anchor = titleEl?.closest<HTMLElement>('a') ?? titleEl;
  if (!anchor?.parentElement) {
    clearInterestRow(row);
    return;
  }

  row.querySelector('.ldf-interest-wrap')?.remove();
  const wrap = document.createElement('span');
  wrap.className = 'ldf-interest-wrap';

  const scored = scoreTopic(topic, cfg.lexicons, profile, map);
  if (interestReady(profile) && Math.abs(scored.score) >= 2.5) {
    const badge = document.createElement('span');
    badge.className = `ldf-interest-badge${scored.score < 0 ? ' ldf-interest-cold' : ''}`;
    badge.textContent = scored.score < 0 ? '少看' : '为你推荐';
    badge.title = formatInterestReason(scored);
    wrap.appendChild(badge);
  }

  const actions = document.createElement('span');
  actions.className = 'ldf-interest-actions';
  actions.appendChild(makeButton(1, '感兴趣', 'like', rating, topic.id));
  actions.appendChild(makeButton(-1, '少看', 'dislike', rating, topic.id));
  wrap.appendChild(actions);

  anchor.insertAdjacentElement('afterend', wrap);
  row.dataset.ldfInterestKey = key;
}
