import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installGmStubs, waitFor } from './helpers';

const OPEN_SETTINGS = '打开 LinuxDo 智能降噪设置';
const OPEN_DRAWER = '查看已过滤列表';

let removeBootListeners: (() => void) | null = null;

async function boot(path: string, setup?: () => void): Promise<Record<string, () => void>> {
  window.history.replaceState({}, '', path);
  const { commands } = installGmStubs({ captureCommands: true });
  (globalThis as Record<string, unknown>).fetch = () => Promise.reject(new Error('offline'));
  document.documentElement.innerHTML = '<head></head><body></body>';
  setup?.();
  vi.resetModules();
  // 每个测试都会重新 import 模块，旧模块挂在 window 上的监听器和 MutationObserver
  // 不会随 resetModules 消失。记录本次 boot 注册的副作用，下个测试开始前清掉，
  // 避免旧顶栏往新文档里重复挂载。
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  const added: Array<[string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined]> = [];
  const observers: MutationObserver[] = [];
  const OrigMO = globalThis.MutationObserver;
  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    added.push([type, listener, opts]);
    origAdd(type, listener, opts);
  }) as typeof window.addEventListener;
  globalThis.MutationObserver = class extends OrigMO {
    constructor(cb: MutationCallback) {
      super(cb);
      observers.push(this);
    }
  };
  try {
    await import('../src/main');
  } finally {
    window.addEventListener = origAdd as typeof window.addEventListener;
    globalThis.MutationObserver = OrigMO;
  }
  removeBootListeners = () => {
    for (const [type, listener, opts] of added) origRemove(type, listener, opts);
    for (const mo of observers) mo.disconnect();
  };
  await new Promise((r) => setTimeout(r, 80));
  return commands;
}

function pressEscape(el: EventTarget): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function appendWaterRow(): void {
  const table = document.createElement('table');
  const tbody = document.createElement('tbody');
  tbody.className = 'topic-list-body';
  tbody.innerHTML =
    '<tr data-topic-id="301" data-category-id="36"><td><a class="title raw-topic-link">我的gemini是不是生病了</a>' +
    '<span class="discourse-tags"><a class="discourse-tag" data-tag-name="纯水">纯水</a></span></td></tr>';
  table.appendChild(tbody);
  document.body.appendChild(table);
}

function rect(left: number, width: number, height = 34): DOMRect {
  return {
    x: left,
    y: 0,
    width,
    height,
    top: 0,
    right: left + width,
    bottom: height,
    left,
    toJSON: () => ({}),
  } as DOMRect;
}

function setClientWidth(get: () => number): void {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, get });
}

function clearClientWidth(): void {
  delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
}

describe('弹层交互', () => {
  beforeEach(async () => {
    // 先断开旧模块的监听器 / observer，再清空 body；否则清空动作会触发旧 observer，
    // 它排进 rAF 的补挂任务会落在下一个测试的新文档里，挂出重复顶栏。
    removeBootListeners?.();
    removeBootListeners = null;
    document.body.innerHTML = '';
    // 等两帧：第一帧让旧模块已排队的补挂任务执行，第二帧确保它们全部落在旧 body 上。
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  it('设置面板支持 Escape 关闭，打开时焦点进入弹层', async () => {
    const commands = await boot('/latest');
    commands[OPEN_SETTINGS]();
    const modal = document.getElementById('ldf-modal') as HTMLElement;
    expect(modal.classList.contains('ldf-open')).toBe(true);
    const closeBtn = modal.querySelector('.ldf-modal-close');
    expect(document.activeElement).toBe(closeBtn);

    pressEscape(modal);
    expect(modal.classList.contains('ldf-open')).toBe(false);
    expect(document.activeElement).not.toBe(closeBtn);
  });

  it('抽屉支持 Escape 关闭', async () => {
    const commands = await boot('/latest');
    commands[OPEN_DRAWER]();
    const drawer = document.getElementById('ldf-drawer') as HTMLElement;
    expect(drawer.classList.contains('ldf-open')).toBe(true);

    pressEscape(drawer);
    expect(drawer.classList.contains('ldf-on')).toBe(false);
  });

  it('抽屉打开时随过滤结果实时刷新', async () => {
    const commands = await boot('/latest');
    commands[OPEN_DRAWER]();
    const drawer = document.getElementById('ldf-drawer') as HTMLElement;
    expect(drawer.querySelector('.ldf-drawer-count')?.textContent).toBe('0');

    appendWaterRow();
    await waitFor(() => expect(drawer.querySelector('.ldf-drawer-count')?.textContent).toBe('1'));
  });

  it('底部「完成」按钮也能关闭设置面板', async () => {
    const commands = await boot('/latest');
    commands[OPEN_SETTINGS]();
    const modal = document.getElementById('ldf-modal') as HTMLElement;
    const footerClose = Array.from(modal.querySelectorAll<HTMLButtonElement>('[data-act="close"]')).find(
      (b) => b.textContent === '完成',
    );
    expect(footerClose).toBeTruthy();
    footerClose?.click();
    expect(modal.classList.contains('ldf-open')).toBe(false);
  });

  it('调整规则顺序后焦点留在原规则上，Escape 仍然可用', async () => {
    const commands = await boot('/latest');
    commands[OPEN_SETTINGS]();
    const modal = document.getElementById('ldf-modal') as HTMLElement;
    const row = modal.querySelector<HTMLElement>('.ldf-rule-row[data-id="preset-tag-pure"]');
    const down = row?.querySelector<HTMLButtonElement>('[data-act="down"]');
    expect(down).toBeTruthy();
    down?.focus();
    expect(document.activeElement).toBe(down);

    down?.click();
    const focusedRow = (document.activeElement as HTMLElement | null)?.closest('.ldf-rule-row') as HTMLElement | null;
    expect(focusedRow?.dataset.id).toBe('preset-tag-pure');

    pressEscape(document);
    expect(modal.classList.contains('ldf-open')).toBe(false);
  });

  it('焦点不在面板内时 Escape 仍能关闭', async () => {
    const commands = await boot('/latest');
    commands[OPEN_SETTINGS]();
    const modal = document.getElementById('ldf-modal') as HTMLElement;
    (document.activeElement as HTMLElement | null)?.blur();
    pressEscape(document);
    expect(modal.classList.contains('ldf-open')).toBe(false);
  });

  it('软过滤规则禁用「优质词 ≥」，切到保护高亮或硬过滤后恢复', async () => {
    const commands = await boot('/latest');
    commands[OPEN_SETTINGS]();
    const modal = document.getElementById('ldf-modal') as HTMLElement;
    const row = modal.querySelector<HTMLElement>('.ldf-rule-row[data-id="preset-dev-ask"]');
    row?.querySelector<HTMLButtonElement>('[data-act="edit"]')?.click();

    const shield = modal.querySelector<HTMLInputElement>('#ldf-e-minshield');
    const hint = modal.querySelector<HTMLElement>('#ldf-e-minshield-hint');
    expect(shield?.disabled).toBe(true);
    expect(hint?.style.display).toBe('block');

    const highlight = modal.querySelector<HTMLInputElement>('input[name="ldf-e-mode"][value="highlight"]');
    expect(highlight).toBeTruthy();
    if (highlight) {
      highlight.checked = true;
      highlight.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(shield?.disabled).toBe(false);
    expect(hint?.style.display).toBe('none');

    const filter = modal.querySelector<HTMLInputElement>('input[name="ldf-e-mode"][value="filter"]');
    if (filter) {
      filter.checked = true;
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(shield?.disabled).toBe(true);
    const hard = modal.querySelector<HTMLInputElement>('#ldf-e-hard');
    if (hard) {
      hard.checked = true;
      hard.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(shield?.disabled).toBe(false);
  });

  it('SPA 导航后顶栏计数立即切换到新页面', async () => {
    const commands = await boot('/latest');
    appendWaterRow();
    await waitFor(() => expect(document.querySelector('.ldf-count-badge')?.textContent).toBe('1'));
    expect(document.querySelectorAll('.ldf-count-btn')).toHaveLength(1);

    window.history.pushState({}, '', '/t/topic/12345');
    await waitFor(() => expect(document.querySelector<HTMLButtonElement>('.ldf-count-btn')?.hidden).toBe(true));
    expect(commands).toBeTruthy();
  });

  it('顶栏过滤数用图标角标展示，不再显示宽文字按钮', async () => {
    const commands = await boot('/latest');
    appendWaterRow();
    const count = document.querySelector<HTMLButtonElement>('.ldf-count-btn');
    await waitFor(() => expect(document.querySelector('.ldf-count-badge')?.textContent).toBe('1'));
    expect(count?.hidden).toBe(false);
    expect(count?.textContent?.trim()).toBe('1');
    expect(count?.getAttribute('aria-label')).toContain('1');
    expect(document.querySelector('.ldf-icon-btn')).toBeTruthy();
    expect(commands).toBeTruthy();
  });

  it('顶栏按钮挂载后超出视口时切换为浮动模式，视口变宽后挂回', async () => {
    const header = document.createElement('ul');
    header.className = 'd-header-icons';
    let viewportWidth = 120;
    setClientWidth(() => viewportWidth);
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === header) return rect(0, 100);
      if (this.classList.contains('ldf-topbar-mount')) {
        return this.classList.contains('ldf-floating') ? rect(0, 72) : rect(80, 72);
      }
      return rect(0, 0);
    });
    try {
      await boot('/latest', () => document.body.appendChild(header));
      const mount = document.querySelector<HTMLElement>('.ldf-topbar-mount');
      expect(mount?.classList.contains('ldf-floating')).toBe(true);
      expect(mount?.parentElement).toBe(document.body);

      viewportWidth = 300;
      window.dispatchEvent(new Event('resize'));
      await waitFor(() => {
        const current = document.querySelector<HTMLElement>('.ldf-topbar-mount');
        expect(current?.parentElement).toBe(header);
        expect(current?.classList.contains('ldf-floating')).toBe(false);
      });
    } finally {
      spy.mockRestore();
      clearClientWidth();
    }
  });
});
