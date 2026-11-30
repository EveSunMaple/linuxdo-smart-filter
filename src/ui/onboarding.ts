import { app } from '../context';
import { filteredCount, getCurrentPage } from '../intercept';
import { isFilterablePage } from '../page';
import { escHtml, toast, trapFocus } from './common';

let modal: HTMLDivElement | null = null;
let shown = false;
let raf = 0;

function close(asPreview: boolean): void {
  if (!modal) return;
  const el = modal;
  el.classList.remove('ldf-welcome-open');
  if (asPreview) {
    const cfg = app().getConfig();
    cfg.onboardingDone = true;
    app().save();
    toast('已进入预览模式：被判定的主题会淡化显示，可在列表上方随时开启降噪');
  }
  setTimeout(() => el.remove(), 200);
  modal = null;
}

function build(count: number): HTMLDivElement {
  const entries = app().getFiltered().slice(0, 5);
  const el = document.createElement('div');
  el.id = 'ldf-welcome';
  el.className = 'ldf-welcome';
  const items = entries
    .map(
      (e) =>
        '<li><span class="ldf-welcome-title">' +
        escHtml(e.topic.title) +
        '</span><span class="ldf-welcome-reason">' +
        escHtml(e.ruleName) +
        (e.reason ? ` · ${escHtml(e.reason)}` : '') +
        '</span></li>',
    )
    .join('');
  el.innerHTML =
    '<div class="ldf-welcome-card" role="dialog" aria-modal="true" aria-label="LinuxDo 智能降噪首次引导">' +
    '<div class="ldf-welcome-kicker">LinuxDo 智能降噪</div>' +
    '<h2 class="ldf-welcome-heading">本页有 ' +
    escHtml(count) +
    ' 条主题可能不想看</h2>' +
    '<p class="ldf-welcome-copy">脚本已按板块、标签和标题信号做了分诊。先不隐藏，你可以看看它判断得准不准。</p>' +
    '<ul class="ldf-welcome-list">' +
    (items || '<li><span class="ldf-welcome-title">暂无样例</span></li>') +
    '</ul>' +
    (count > entries.length
      ? `<div class="ldf-hint">还有 ${count - entries.length} 条，可在「查看原因」里看到全部。</div>`
      : '') +
    '<div class="ldf-welcome-actions">' +
    '<button type="button" class="ldf-btn ldf-primary" data-act="enable">开启降噪</button>' +
    '<button type="button" class="ldf-btn" data-act="preview">先预览</button>' +
    '<button type="button" class="ldf-btn" data-act="settings">调整方案</button>' +
    '</div>' +
    '<div class="ldf-hint">预览模式不会隐藏主题，只会淡化标记；之后可在列表上方或设置里切换。</div>' +
    '</div>';
  el.addEventListener('click', (e) => {
    if (e.target === el) {
      close(true);
      return;
    }
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'preview') {
      close(true);
      return;
    }
    if (btn.dataset.act === 'settings') {
      const cfg = app().getConfig();
      cfg.onboardingDone = true;
      app().save();
      close(false);
      app().openSettings();
      return;
    }
    if (btn.dataset.act === 'enable') {
      const cfg = app().getConfig();
      cfg.filterMode = 'active';
      cfg.onboardingDone = true;
      app().save();
      toast('已开启降噪，正在刷新…');
      setTimeout(() => location.reload(), 120);
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      close(true);
      return;
    }
    trapFocus(el, e);
  });
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('ldf-welcome-open'));
  el.querySelector<HTMLButtonElement>('[data-act="enable"]')?.focus();
  return el;
}

function maybeShow(): void {
  if (shown) return;
  const cfg = app().getConfig();
  if (cfg.onboardingDone || cfg.filterMode !== 'preview' || !cfg.masterEnabled) return;
  if (!isFilterablePage(getCurrentPage())) return;
  if (filteredCount() < 1) return;
  if (document.getElementById('ldf-modal')?.classList.contains('ldf-open')) return;
  if (document.getElementById('ldf-drawer')?.classList.contains('ldf-on')) return;
  shown = true;
  modal = build(filteredCount());
}

function schedule(): void {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    maybeShow();
  });
}

export function installOnboarding(): void {
  window.addEventListener('ldf:bucket', schedule);
  window.addEventListener('ldf:page', schedule);
  schedule();
}
