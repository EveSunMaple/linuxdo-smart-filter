import { app } from '../context';
import { currentSeenEntries, forgetSeenTopic, type SeenPageEntry } from '../intercept';
import { categoryHref, categoryNameOf } from '../page';
import { loadSeenProfile, setSeenMode } from '../seen';
import type { FilteredEntry } from '../types';
import { escAttr, escHtml, toast, trapFocus } from './common';
import { seenOpen, toggleSeenOpen } from './seen-view';

export type DrawerTab = 'filtered' | 'seen';

let drawer: HTMLDivElement | null = null;
let lastFocus: HTMLElement | null = null;
let activeTab: DrawerTab = 'filtered';

function build(): HTMLDivElement {
  if (drawer) return drawer;
  const el = document.createElement('div');
  el.id = 'ldf-drawer';
  el.innerHTML =
    '<div class="ldf-drawer-overlay"></div>' +
    '<div class="ldf-drawer-panel" role="dialog" aria-modal="true" aria-label="主题列表">' +
    '<div class="ldf-drawer-header">' +
    '<div class="ldf-drawer-tabs" role="tablist">' +
    '<button type="button" class="ldf-drawer-tab ldf-on" role="tab" aria-selected="true" data-dtab="filtered">已过滤 <b class="ldf-drawer-count">0</b></button>' +
    '<button type="button" class="ldf-drawer-tab" role="tab" aria-selected="false" data-dtab="seen">已刷过 <b class="ldf-drawer-seen-count">0</b></button>' +
    '</div>' +
    '<button class="ldf-drawer-close" type="button" aria-label="关闭">×</button>' +
    '</div>' +
    '<div class="ldf-drawer-body"></div>' +
    '</div>';
  document.body.appendChild(el);
  drawer = el;
  el.querySelector('.ldf-drawer-overlay')?.addEventListener('click', closeDrawer);
  el.querySelector('.ldf-drawer-close')?.addEventListener('click', closeDrawer);
  el.querySelectorAll<HTMLButtonElement>('[data-dtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next: DrawerTab = btn.dataset.dtab === 'seen' ? 'seen' : 'filtered';
      if (next === activeTab) return;
      activeTab = next;
      render();
    });
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDrawer();
      return;
    }
    trapFocus(el, e);
  });
  return el;
}

function syncTabs(): void {
  if (!drawer) return;
  const filtered = app().getFiltered().length;
  const seen = currentSeenEntries().length;
  const countEl = drawer.querySelector<HTMLElement>('.ldf-drawer-count');
  const seenEl = drawer.querySelector<HTMLElement>('.ldf-drawer-seen-count');
  if (countEl) countEl.textContent = String(filtered);
  if (seenEl) seenEl.textContent = String(seen);
  drawer.querySelectorAll<HTMLButtonElement>('[data-dtab]').forEach((btn) => {
    const on = btn.dataset.dtab === activeTab;
    btn.classList.toggle('ldf-on', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

function renderFiltered(entries: FilteredEntry[]): string {
  if (!entries.length) return '<div class="ldf-drawer-empty">当前页面暂无被过滤的主题。</div>';
  const map = app().getCatMap();
  const exemptedIds = app().getConfig().exemptions.topicIds;
  return entries
    .map((e, i) => {
      const t = e.topic;
      const cat = categoryNameOf(map, t.category_id);
      const catLink = categoryHref(map, t.category_id);
      const tags = (t.tags || []).map((x) => `<span class="ldf-item-badge">${escHtml(x.name)}</span>`).join(' ');
      const replies = Math.max(0, (Number(t.posts_count) || 0) - 1);
      const views = Number(t.views) || 0;
      const exempted = exemptedIds.includes(t.id);
      return (
        '<div class="ldf-item" data-idx="' +
        i +
        '">' +
        '<a class="ldf-item-title" target="_blank" rel="noopener" href="/t/topic/' +
        t.id +
        '/1">' +
        escHtml(t.title) +
        '</a>' +
        '<div class="ldf-item-meta">' +
        '<a class="ldf-item-cat" href="' +
        escAttr(catLink) +
        '" target="_blank" rel="noopener">' +
        escHtml(cat) +
        '</a>' +
        tags +
        '<span>回复 ' +
        replies +
        ' · 浏览 ' +
        views +
        '</span>' +
        '</div>' +
        '<div class="ldf-item-reason">命中「' +
        escHtml(e.ruleName) +
        '」' +
        (e.reason ? ` · ${escHtml(e.reason)}` : '') +
        '</div>' +
        '<div class="ldf-item-actions"><button type="button" class="ldf-btn ldf-exempt" data-id="' +
        t.id +
        '"' +
        (exempted ? ' disabled' : '') +
        '>' +
        (exempted ? '已豁免' : '豁免此帖') +
        '</button></div>' +
        '</div>'
      );
    })
    .join('');
}

function seenStateChip(e: SeenPageEntry): string {
  if (e.state.kind === 'updated') {
    return `<span class="ldf-seen-chip ldf-seen-new">新回复 ${e.state.newReplies}</span>`;
  }
  return '<span class="ldf-seen-chip">已刷过</span>';
}

function renderSeen(entries: SeenPageEntry[]): string {
  const profile = loadSeenProfile();
  const foldMode = profile.mode === 'fold';
  const open = seenOpen();
  const folded = entries.filter((e) => e.state.fold).length;
  const toolbar =
    '<div class="ldf-seen-toolbar">' +
    '<span class="ldf-hint">' +
    (foldMode ? `本页刷过 ${entries.length} 条，列表里收起 ${folded} 条` : '当前没有在列表里折叠刷过的主题') +
    '</span>' +
    '<span class="ldf-seen-toolbar-actions">' +
    '<button type="button" class="ldf-btn" data-act="seen-toggle">' +
    (foldMode ? (open ? '收起已刷主题' : '展开已刷主题') : '开启列表折叠') +
    '</button>' +
    '<button type="button" class="ldf-btn" data-act="seen-settings">更多设置</button>' +
    '</span></div>';
  if (!entries.length) {
    return (
      toolbar +
      '<div class="ldf-drawer-empty">当前页面还没有刷过的主题。<br>在列表里停留一会儿，或打开主题后，它们会出现在这里。</div>'
    );
  }
  const map = app().getCatMap();
  return (
    toolbar +
    entries
      .map((e) => {
        const t = e.topic;
        const cat = categoryNameOf(map, t.category_id);
        const catLink = categoryHref(map, t.category_id);
        const tags = (t.tags || []).map((x) => `<span class="ldf-item-badge">${escHtml(x.name)}</span>`).join(' ');
        const replies = Math.max(0, (Number(t.posts_count) || 0) - 1);
        const views = Number(t.views) || 0;
        return (
          '<div class="ldf-item ldf-seen-item" data-id="' +
          t.id +
          '">' +
          '<a class="ldf-item-title" target="_blank" rel="noopener" href="/t/topic/' +
          t.id +
          '/1">' +
          escHtml(t.title) +
          '</a>' +
          '<div class="ldf-item-meta">' +
          '<a class="ldf-item-cat" href="' +
          escAttr(catLink) +
          '" target="_blank" rel="noopener">' +
          escHtml(cat) +
          '</a>' +
          tags +
          '<span>回复 ' +
          replies +
          ' · 浏览 ' +
          views +
          '</span>' +
          seenStateChip(e) +
          '</div>' +
          '<div class="ldf-item-actions"><button type="button" class="ldf-btn ldf-seen-restore" data-id="' +
          t.id +
          '" title="从刷过记录中移除，这条主题会重新出现在列表里">恢复显示</button></div>' +
          '</div>'
        );
      })
      .join('')
  );
}

function render(): void {
  if (!drawer) return;
  syncTabs();
  const body = drawer.querySelector('.ldf-drawer-body') as HTMLElement;
  const scrollTop = body.scrollTop;
  body.innerHTML = activeTab === 'seen' ? renderSeen(currentSeenEntries()) : renderFiltered(app().getFiltered());
  body.scrollTop = scrollTop;

  body.querySelectorAll<HTMLButtonElement>('.ldf-exempt').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id || '', 10);
      if (Number.isFinite(id)) {
        app().exemptTopic(id);
        btn.disabled = true;
        btn.textContent = '已豁免';
      }
    });
  });
  body.querySelectorAll<HTMLButtonElement>('.ldf-seen-restore').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id || '', 10);
      if (!Number.isFinite(id)) return;
      forgetSeenTopic(id);
      toast('已恢复显示，这条主题会重新出现在列表里');
      render();
    });
  });
  body.querySelector('[data-act="seen-toggle"]')?.addEventListener('click', () => {
    if (loadSeenProfile().mode === 'fold') {
      const open = toggleSeenOpen();
      toast(open ? '已展开刷过的主题' : '已收起刷过的主题');
    } else {
      setSeenMode('fold');
      toast('已开启列表折叠');
      window.dispatchEvent(new Event('ldf:refresh'));
    }
    render();
  });
  body.querySelector('[data-act="seen-settings"]')?.addEventListener('click', () => {
    closeDrawer();
    app().openSettings('seen');
  });
}

function refreshIfOpen(): void {
  if (drawer?.classList.contains('ldf-on')) render();
}

window.addEventListener('ldf:refresh', refreshIfOpen);
window.addEventListener('ldf:bucket', refreshIfOpen);
window.addEventListener('ldf:page', refreshIfOpen);
window.addEventListener('ldf:seen', refreshIfOpen);

let savedOverflow: string | null = null;

export function openDrawer(tab: DrawerTab = 'filtered'): void {
  const el = build();
  activeTab = tab;
  render();
  if (!el.classList.contains('ldf-on')) {
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  el.classList.add('ldf-open');
  if (savedOverflow === null) savedOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => el.classList.add('ldf-on'));
  el.querySelector<HTMLElement>('.ldf-drawer-close')?.focus();
}

export function closeDrawer(): void {
  if (!drawer) return;
  drawer.classList.remove('ldf-on');
  if (savedOverflow !== null) {
    document.body.style.overflow = savedOverflow;
    savedOverflow = null;
  }
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
  setTimeout(() => {
    if (drawer && !drawer.classList.contains('ldf-on')) drawer.classList.remove('ldf-open');
  }, 200);
}
