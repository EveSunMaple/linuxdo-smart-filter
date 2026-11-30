import { app } from '../context';
import { filteredCount, getCurrentPage } from '../intercept';
import { isFilterablePage } from '../page';
import { escHtml, toast } from './common';

let bar: HTMLDivElement | null = null;
let lastHtml = '';
let raf = 0;

function buildBar(): HTMLDivElement {
  if (bar) return bar;
  const el = document.createElement('div');
  el.id = 'ldf-bucket-bar';
  el.className = 'ldf-bucket-bar';
  lastHtml = '';
  el.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'view') {
      app().openDrawer();
      return;
    }
    if (btn.dataset.act === 'mode') {
      const cfg = app().getConfig();
      cfg.filterMode = cfg.filterMode === 'preview' ? 'active' : 'preview';
      cfg.onboardingDone = true;
      app().save();
      toast(cfg.filterMode === 'active' ? '已开启降噪，正在刷新…' : '已切换为预览，正在显示被过滤主题…');
      setTimeout(() => location.reload(), 120);
    }
  });
  bar = el;
  return el;
}

function removeBar(): void {
  bar?.remove();
  bar = null;
  lastHtml = '';
}

function findList(): HTMLElement | null {
  const table = document.querySelector<HTMLElement>('table.topic-list');
  if (table) return table;
  return document.querySelector<HTMLElement>('.topic-list');
}

function render(): void {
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
  // 插到列表容器外层：Discourse 的「查看 N 个新话题」浮层贴在 .contents 顶部，
  // 直接塞进 .contents 会被它压住。简单页面没有外层容器时退回插在表格前面。
  const contents = list.parentElement;
  const canWrap = contents !== document.body && contents.parentElement != null;
  const host = canWrap ? contents.parentElement! : contents;
  const anchor = canWrap ? contents : list;
  const preview = cfg.filterMode === 'preview';
  const el = buildBar();
  if (el.parentElement !== host || el.nextElementSibling !== anchor) {
    try {
      host.insertBefore(el, anchor);
    } catch {
      removeBar();
      return;
    }
  }
  el.dataset.mode = preview ? 'preview' : 'active';
  const html = preview
    ? '<span class="ldf-bucket-main">预览：<b>' +
      escHtml(count) +
      '</b> 条主题开启降噪后会被隐藏，目前仅淡化显示</span>' +
      '<span class="ldf-bucket-actions"><button type="button" class="ldf-btn ldf-bucket-btn" data-act="view">查看原因</button><button type="button" class="ldf-btn ldf-primary ldf-bucket-btn" data-act="mode">开启降噪</button></span>'
    : '<span class="ldf-bucket-main">已过滤 <b>' +
      escHtml(count) +
      '</b> 条主题</span>' +
      '<span class="ldf-bucket-actions"><button type="button" class="ldf-btn ldf-bucket-btn" data-act="view">查看原因</button><button type="button" class="ldf-btn ldf-bucket-btn" data-act="mode">先显示</button></span>';
  // MutationObserver 也观察自身子树；只有内容变化时才写 DOM，避免自触发死循环。
  if (lastHtml !== html) {
    el.innerHTML = html;
    lastHtml = html;
  }
}

function scheduleRender(): void {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    render();
  });
}

export function installBucketBar(): void {
  window.addEventListener('ldf:bucket', scheduleRender);
  window.addEventListener('ldf:page', scheduleRender);
  window.addEventListener('ldf:refresh', scheduleRender);
  window.addEventListener('resize', scheduleRender);
  const observe = (): void => {
    const mo = new MutationObserver(scheduleRender);
    mo.observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) observe();
  else document.addEventListener('DOMContentLoaded', observe, { once: true });
  scheduleRender();
}
