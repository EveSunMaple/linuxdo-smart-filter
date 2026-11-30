import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installGmStubs, waitFor } from './helpers';

const SITE = {
  categories: [
    { id: 4, name: '开发调优', slug: 'dev', parent_category_id: null },
    { id: 36, name: '搞七捻三', slug: 'other', parent_category_id: null },
  ],
};

const TOPICS = [
  {
    id: 101,
    title: '我的gemini是不是生病了',
    category_id: 36,
    tags: [{ name: '纯水' }],
    posts_count: 5,
    views: 10,
  },
  {
    id: 102,
    title: '开源项目 FooBar 发布 v2.0：支持多账号批量管理',
    category_id: 4,
    tags: [{ name: '开源' }],
    posts_count: 8,
    views: 99,
  },
];

function pageHTML(): string {
  const preload = {
    site: JSON.stringify(SITE),
    topic_list: JSON.stringify({ topics: TOPICS }),
  };
  return (
    '<head></head><body>' +
    '<table class="topic-list"><tbody class="topic-list-body">' +
    '<tr data-topic-id="101"><td><a class="title raw-topic-link">我的gemini是不是生病了</a></td></tr>' +
    '<tr data-topic-id="102"><td><a class="title raw-topic-link">开源项目 FooBar 发布 v2.0</a></td></tr>' +
    '</tbody></table>' +
    '<script id="data-preloaded" type="application/json">' +
    JSON.stringify(preload) +
    '</script></body>'
  );
}

let cleanup: (() => void) | null = null;

async function boot(fresh: boolean): Promise<void> {
  window.history.replaceState({}, '', '/latest');
  installGmStubs({ fresh, appendStyles: true });
  (globalThis as Record<string, unknown>).fetch = () => Promise.reject(new Error('offline'));
  document.documentElement.innerHTML = pageHTML();
  vi.resetModules();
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
  cleanup = () => {
    for (const [type, listener, opts] of added) origRemove(type, listener, opts);
    for (const mo of observers) mo.disconnect();
  };
  await new Promise((r) => setTimeout(r, 120));
}

function preloadTopics(): Array<{ id: number }> {
  const s = document.querySelector('script#data-preloaded') as HTMLScriptElement;
  const outer = JSON.parse(s.textContent || '{}') as Record<string, string>;
  const tl = JSON.parse(outer.topic_list) as { topics: Array<{ id: number }> };
  return tl.topics;
}

describe('首次安装预览', () => {
  beforeEach(async () => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = '';
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  it('预览模式保留被判定主题，并在列表上方显示预览提示', async () => {
    await boot(true);
    expect(preloadTopics().map((t) => t.id)).toContain(101);

    await waitFor(() => {
      const bar = document.querySelector<HTMLElement>('#ldf-bucket-bar');
      expect(bar?.dataset.mode).toBe('preview');
      expect(bar?.textContent).toContain('1');
      expect(bar?.textContent).toContain('开启降噪');
    });
    const row = document.querySelector<HTMLElement>('tr[data-topic-id="101"]');
    expect(row?.classList.contains('ldf-would-filter')).toBe(true);
    expect(row?.style.display).not.toBe('none');

    const view = Array.from(document.querySelectorAll<HTMLButtonElement>('#ldf-bucket-bar button')).find(
      (b) => b.textContent === '查看原因',
    );
    view?.click();
    expect(document.querySelector('#ldf-drawer')?.classList.contains('ldf-open')).toBe(true);
  });

  it('直接过滤模式下折叠条显示已过滤数量', async () => {
    await boot(false);
    expect(preloadTopics().map((t) => t.id)).not.toContain(101);
    await waitFor(() => {
      const bar = document.querySelector<HTMLElement>('#ldf-bucket-bar');
      expect(bar?.dataset.mode).toBe('active');
      expect(bar?.textContent).toContain('已过滤');
      expect(bar?.textContent).toContain('先显示');
    });
    expect(document.querySelector<HTMLElement>('tr[data-topic-id="101"]')?.style.display).toBe('none');
  });

  it('首启引导展示样例，选择先预览后不再打扰', async () => {
    await boot(true);
    await waitFor(() => expect(document.querySelector('#ldf-welcome')).toBeTruthy());
    const modal = document.querySelector<HTMLElement>('#ldf-welcome')!;
    expect(modal.textContent).toContain('本页有 1 条主题可能不想看');
    expect(modal.textContent).toContain('纯水');
    expect(modal.textContent).toContain('先预览');

    const preview = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === '先预览',
    );
    preview?.click();
    await waitFor(() => expect(document.querySelector('#ldf-welcome')).toBeNull());

    const { getConfig } = await import('../src/store');
    expect(getConfig().filterMode).toBe('preview');
    expect(getConfig().onboardingDone).toBe(true);
  });

  it('设置里提供一键方案与仅预览开关', async () => {
    await boot(true);
    const { openSettings } = await import('../src/ui/settings');
    openSettings();
    expect(document.querySelectorAll('.ldf-profile')).toHaveLength(4);
    expect(document.querySelector<HTMLInputElement>('#ldf-f-preview')?.checked).toBe(true);
    const balanced = document.querySelector<HTMLButtonElement>('[data-act="profile"][data-profile="balanced"]');
    expect(balanced?.textContent).toContain('均衡');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const strict = document.querySelector<HTMLButtonElement>('[data-act="profile"][data-profile="strict"]');
    strict?.click();
    confirmSpy.mockRestore();
    const { getConfig } = await import('../src/store');
    expect(getConfig().rules.find((r) => r.id === 'preset-dev-ask')?.when?.minAsk).toBe(1);

    const previewToggle = document.querySelector<HTMLInputElement>('#ldf-f-preview')!;
    previewToggle.checked = false;
    previewToggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(getConfig().filterMode).toBe('active');
  });
});
