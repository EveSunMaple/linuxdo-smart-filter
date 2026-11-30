const SEEN_OPEN_KEY = 'ldf_seen_open';

/** 列表里的“已刷过”是否处于展开状态（只影响本标签页会话）。 */
export function seenOpen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSeenOpen(open: boolean): void {
  document.documentElement.classList.toggle('ldf-seen-open', open);
  try {
    if (open) sessionStorage.setItem(SEEN_OPEN_KEY, '1');
    else sessionStorage.removeItem(SEEN_OPEN_KEY);
  } catch {
    /* sessionStorage 不可用时只影响本次会话记忆 */
  }
}

export function toggleSeenOpen(): boolean {
  const next = !seenOpen();
  setSeenOpen(next);
  return next;
}

/** 启动时恢复上次的展开状态，避免刷新后又收起来。 */
export function restoreSeenOpen(): void {
  setSeenOpen(seenOpen());
}
