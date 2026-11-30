import {
  formatInterestReason,
  interestReady,
  interestRuntimeActive,
  loadInterestProfile,
  scoreTopic,
} from '../interest';
import type { CategoryMap } from '../page';
import { loadSeenProfile, type SeenState, seenFoldActive, seenJustNow, seenRuntimeActive, seenStateFor } from '../seen';
import type { Config, Topic } from '../types';

interface DecorateOptions {
  /** 保护高亮等行不参与折叠，但仍显示刷过标记。 */
  allowFold?: boolean;
}

export function clearRowMarks(row: HTMLElement): void {
  row.querySelector('.ldf-interest-wrap')?.remove();
  row.classList.remove('ldf-folded');
  delete row.dataset.ldfRowKey;
  delete row.dataset.ldfSeenUpdated;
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

function makeSeenChip(state: SeenState): HTMLElement {
  const chip = document.createElement('span');
  chip.className = `ldf-seen-chip${state.kind === 'updated' ? ' ldf-seen-new' : ''}`;
  if (state.kind === 'updated') {
    chip.textContent = state.followed ? `${state.newReplies} 条新回复` : `刷过 · ${state.newReplies} 条新回复`;
    chip.title = state.followed
      ? `你关注过这条主题，自上次刷过后新增 ${state.newReplies} 条回复`
      : `已刷过，之后新增 ${state.newReplies} 条回复；已收进「已刷过」，可在列表顶部展开`;
  } else {
    chip.textContent = '刷过';
    chip.title = '你已经在列表里刷到过这条主题；折叠只是收起，不会删除';
  }
  return chip;
}

/**
 * 把「推荐徽标 + 刷过标记 + 手动反馈」挂到主题行标题后面。
 * 行 DOM 由 Discourse 反复重建，所以用状态摘要作为缓存键，重复调用是幂等的。
 */
export function decorateRow(
  row: HTMLElement,
  topic: Topic,
  cfg: Config,
  map: CategoryMap | null = null,
  opts: DecorateOptions = {},
): void {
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
    interestOn ? `${interest.mode}:${interest.events}:${rating}` : 'i0',
    seenState ? `s${seenProfile.mode}:${seenState.kind}:${seenState.newReplies}:${seenState.followed}:${fold}` : 's0',
  ].join('|');
  if (row.dataset.ldfRowKey === key && row.querySelector('.ldf-interest-wrap')) {
    row.classList.toggle('ldf-folded', fold);
    return;
  }

  const titleEl = row.querySelector<HTMLElement>('a.raw-topic-link, a.title, .topic-list-item-title');
  const anchor = titleEl?.closest<HTMLElement>('a') ?? titleEl;
  if (!anchor?.parentElement) {
    clearRowMarks(row);
    return;
  }

  row.querySelector('.ldf-interest-wrap')?.remove();
  const wrap = document.createElement('span');
  wrap.className = 'ldf-interest-wrap';

  if (interestOn) {
    const scored = scoreTopic(topic, cfg.lexicons, interest, map);
    if (interestReady(interest) && Math.abs(scored.score) >= 2.5) {
      const badge = document.createElement('span');
      badge.className = `ldf-interest-badge${scored.score < 0 ? ' ldf-interest-cold' : ''}`;
      badge.textContent = scored.score < 0 ? '少看' : '为你推荐';
      badge.title = formatInterestReason(scored);
      wrap.appendChild(badge);
    }
  }

  if (seenState && seenState.kind !== 'new') wrap.appendChild(makeSeenChip(seenState));

  if (interestOn) {
    const actions = document.createElement('span');
    actions.className = 'ldf-interest-actions';
    actions.appendChild(makeButton(1, '感兴趣', 'like', rating, topic.id));
    actions.appendChild(makeButton(-1, '少看', 'dislike', rating, topic.id));
    wrap.appendChild(actions);
  }

  if (!wrap.childNodes.length) {
    clearRowMarks(row);
    return;
  }

  anchor.insertAdjacentElement('afterend', wrap);
  row.dataset.ldfRowKey = key;
  row.classList.toggle('ldf-folded', fold);
  if (seenState?.kind === 'updated') row.dataset.ldfSeenUpdated = '1';
  else delete row.dataset.ldfSeenUpdated;
}
