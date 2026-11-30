import { app } from '../context';
import { currentSeenEntries, filteredCount, getCurrentPage, syncCurrentPage } from '../intercept';
import { isFilterablePage } from '../page';
import { seenRuntimeActive } from '../seen';

const GEAR_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const FILTER_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/></svg>';
const SEEN_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

let group: HTMLDivElement | null = null;
let mountEl: HTMLElement | null = null;
let countBtn: HTMLButtonElement | null = null;
let countBadge: HTMLSpanElement | null = null;
let seenBtn: HTMLButtonElement | null = null;
let seenBadge: HTMLSpanElement | null = null;
let floating = false;
let overflowFloating = false;
let overflowViewportWidth = 0;

function findHeaderContainer(): HTMLElement | null {
  const candidates = [
    'ul.d-header-icons',
    '.d-header .header-buttons',
    '.d-header .icons',
    '.d-header-icons',
    '.header-buttons',
  ];
  for (const sel of candidates) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.getBoundingClientRect().width > 0) return el;
  }
  for (const sel of candidates) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) return el;
  }
  return null;
}

function buildGroup(): void {
  if (group) return;
  group = document.createElement('div');
  group.className = 'ldf-topbar-group';

  const gear = document.createElement('button');
  gear.type = 'button';
  gear.className = 'ldf-icon-btn';
  gear.title = 'LinuxDo 智能降噪设置';
  gear.setAttribute('aria-label', '设置');
  gear.innerHTML = GEAR_SVG;
  gear.addEventListener('click', () => app().openSettings());

  countBtn = document.createElement('button');
  countBtn.type = 'button';
  countBtn.className = 'ldf-count-btn';
  countBtn.setAttribute('aria-live', 'polite');
  countBtn.innerHTML = `${FILTER_SVG}<span class="ldf-count-badge" aria-hidden="true"></span>`;
  countBadge = countBtn.querySelector<HTMLSpanElement>('.ldf-count-badge');
  countBtn.addEventListener('click', () => {
    const page = getCurrentPage();
    if (isFilterablePage(page)) app().openDrawer('filtered');
    else app().openSettings();
  });

  seenBtn = document.createElement('button');
  seenBtn.type = 'button';
  seenBtn.className = 'ldf-icon-btn ldf-seen-btn';
  seenBtn.setAttribute('aria-live', 'polite');
  seenBtn.innerHTML = `${SEEN_SVG}<span class="ldf-seen-badge" aria-hidden="true"></span>`;
  seenBadge = seenBtn.querySelector<HTMLSpanElement>('.ldf-seen-badge');
  seenBtn.addEventListener('click', () => {
    if (isFilterablePage(getCurrentPage())) app().openDrawer('seen');
    else app().openSettings('seen');
  });

  group.appendChild(gear);
  group.appendChild(countBtn);
  group.appendChild(seenBtn);
}

function debugLog(...args: unknown[]): void {
  try {
    if (app().getConfig().debug) console.log('%c[LD-SF]', 'color:#3aa', ...args);
  } catch {
    /* app not ready yet */
  }
}

function makeMount(isLi: boolean): HTMLElement {
  const el = document.createElement(isLi ? 'li' : 'div');
  el.className = 'ldf-topbar-mount';
  if (group) el.appendChild(group);
  return el;
}

function floatMount(reason: 'hidden' | 'overflow'): void {
  if (!mountEl) return;
  floating = true;
  overflowFloating = reason === 'overflow';
  mountEl.classList.add('ldf-floating');
  (document.body || document.documentElement).appendChild(mountEl);
  debugLog(
    reason === 'overflow'
      ? '顶栏按钮超出视口，已切换为浮动模式以免页面横向错位'
      : '导航栏容器不可见，顶栏按钮切换为浮动模式',
  );
}

let overflowRaf = 0;
function scheduleOverflowCheck(): void {
  if (overflowRaf) return;
  overflowRaf = requestAnimationFrame(() => {
    overflowRaf = 0;
    if (!mountEl || floating || !document.contains(mountEl)) return;
    const rect = mountEl.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    if (rect.width < 2 || rect.height < 2) {
      floatMount('hidden');
      return;
    }
    // 挂载到导航栏后若右缘越过视口，页面会出现横向滚动条并整体错位。
    // 此时退回 fixed 浮动模式，浮动层不参与文档布局。
    if (rect.left < -0.5 || rect.right > viewportWidth + 0.5) {
      overflowViewportWidth = viewportWidth;
      floatMount('overflow');
    }
  });
}

function mountTo(container: HTMLElement | null): void {
  if (container) {
    mountEl = makeMount(container instanceof HTMLUListElement);
    container.appendChild(mountEl);
    floating = false;
    overflowFloating = false;
    mountEl.classList.remove('ldf-floating');
    debugLog('顶栏按钮已挂载到站点导航栏');
  } else {
    if (!mountEl) mountEl = makeMount(false);
    floatMount('hidden');
  }
  // 浮动模式下也观察（可能暂时隐藏的）导航栏，尺寸恢复后自动挂回去。
  observeContainer(container ?? findHeaderContainer());
  updateCount();
}

function canRetryHeader(): boolean {
  if (!overflowFloating) return true;
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  // 视口没有明显变宽时保持浮动，避免 DOM 变动反复挂回导航栏再溢出。
  return viewportWidth > overflowViewportWidth + 16;
}

export function ensureTopbar(): void {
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
    console.error('[LD-SF] 挂载顶栏按钮失败', e);
  }
}

export function updateCount(): void {
  if (!countBtn) return;
  syncCurrentPage();
  const page = getCurrentPage();
  const filterable = isFilterablePage(page);
  const n = filteredCount();
  countBtn.hidden = !filterable;
  if (countBadge) countBadge.textContent = n > 99 ? '99+' : String(n);
  countBtn.classList.toggle('ldf-count-empty', n === 0);
  countBtn.title = filterable ? `查看本页被过滤的 ${n} 个主题` : '打开降噪设置';
  countBtn.setAttribute('aria-label', filterable ? `查看本页被过滤的 ${n} 个主题` : '打开降噪设置');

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
    if (seenBadge) seenBadge.textContent = seen.length > 99 ? '99+' : String(seen.length);
    const label = `查看本页刷过的 ${seen.length} 个主题`;
    seenBtn.title = label;
    seenBtn.setAttribute('aria-label', label);
  }
  // 计数按钮显隐会改变整组宽度；SPA 切页、窗口缩放后都要重新确认有没有越界。
  scheduleOverflowCheck();
}

let ensureRaf = 0;
function scheduleEnsure(): void {
  if (ensureRaf) return;
  ensureRaf = requestAnimationFrame(() => {
    ensureRaf = 0;
    ensureTopbar();
  });
}

let resizeObserver: ResizeObserver | null = null;
function observeContainer(container: HTMLElement | null): void {
  if (typeof ResizeObserver === 'undefined') return;
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (!container) return;
  resizeObserver = new ResizeObserver(() => scheduleEnsure());
  resizeObserver.observe(container);
}

export function installTopbarListeners(): void {
  window.addEventListener('ldf:refresh', updateCount);
  window.addEventListener('ldf:seen', updateCount);
  window.addEventListener('ldf:page', () => {
    updateCount();
    scheduleEnsure();
  });
  const remountIfLost = (): void => {
    if (!mountEl || !document.contains(mountEl)) ensureTopbar();
  };
  let raf = 0;
  const startObserving = (): void => {
    const mo = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        remountIfLost();
      });
    });
    mo.observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) startObserving();
  else document.addEventListener('DOMContentLoaded', startObserving, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleEnsure();
  });
  // 视口变宽后允许曾因溢出而浮动的按钮重新尝试挂回导航栏。
  window.addEventListener('resize', scheduleEnsure);
}
