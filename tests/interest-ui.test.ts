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
    title: '开源项目 FooBar 发布 v2.0：支持多账号批量管理',
    category_id: 4,
    tags: [{ name: '开源' }],
    posts_count: 8,
    views: 120,
  },
  {
    id: 102,
    title: '普通闲聊',
    category_id: 36,
    tags: [],
    posts_count: 2,
    views: 5,
  },
  {
    id: 103,
    title: '普通技术讨论',
    category_id: 4,
    tags: [],
    posts_count: 3,
    views: 9,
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
    '<tr data-topic-id="101" data-category-id="4"><td><a class="title raw-topic-link" data-topic-id="101" href="/t/foo/101">开源项目 FooBar 发布 v2.0：支持多账号批量管理</a></td></tr>' +
    '<tr data-topic-id="102" data-category-id="36"><td><a class="title raw-topic-link">普通闲聊</a></td></tr>' +
    '<tr data-topic-id="103" data-category-id="4"><td><a class="title raw-topic-link">普通技术讨论</a></td></tr>' +
    '</tbody></table>' +
    '<script id="data-preloaded" type="application/json">' +
    JSON.stringify(preload) +
    '</script></body>'
  );
}

interface TestProfile {
  version: number;
  mode: string;
  categories: Record<string, number>;
  tags: Record<string, number>;
  rated: Record<string, number>;
  events: number;
  updatedAt: number;
}

const PROFILE: TestProfile = {
  version: 1,
  mode: 'highlight',
  categories: { '4': 2 },
  tags: { 开源: 1 },
  rated: {},
  events: 5,
  updatedAt: Date.now(),
};

let cleanup: (() => void) | null = null;

async function boot(profile: TestProfile = PROFILE): Promise<Record<string, () => void>> {
  window.history.replaceState({}, '', '/latest');
  const { commands } = installGmStubs({
    captureCommands: true,
    interestMode: 'highlight',
    initial: { ldf_interest_v1: profile },
  });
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
  return commands;
}

function button(row: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(row.querySelectorAll<HTMLButtonElement>('.ldf-interest-actions button')).find(
    (b) => b.textContent === label,
  );
}

function preloadIds(): number[] {
  const s = document.querySelector('script#data-preloaded') as HTMLScriptElement;
  const outer = JSON.parse(s.textContent || '{}') as Record<string, string>;
  const tl = JSON.parse(outer.topic_list) as { topics: Array<{ id: number }> };
  return tl.topics.map((t) => t.id);
}

describe('列表兴趣标记与反馈', () => {
  beforeEach(async () => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = '';
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  it('高兴趣主题显示推荐徽标，悬停可查看原因', async () => {
    await boot();
    const row = document.querySelector<HTMLElement>('tr[data-topic-id="101"]')!;
    await waitFor(() => expect(row.querySelector('.ldf-interest-badge')?.textContent).toBe('为你推荐'));
    const badge = row.querySelector<HTMLElement>('.ldf-interest-badge')!;
    expect(badge.title).toContain('你常看「开发调优」');
    expect(row.querySelector('.ldf-interest-actions')).toBeTruthy();
    expect(button(row, '感兴趣')).toBeTruthy();
    expect(button(row, '少看')).toBeTruthy();
  });

  it('点击感兴趣后写入本地画像，反馈按钮变为已标记', async () => {
    await boot();
    const row = document.querySelector<HTMLElement>('tr[data-topic-id="101"]')!;
    await waitFor(() => expect(button(row, '感兴趣')).toBeTruthy());
    button(row, '感兴趣')?.click();
    const { loadInterestProfile } = await import('../src/interest');
    expect(loadInterestProfile().rated['101']).toBe(1);
    await waitFor(() => expect(button(row, '感兴趣')?.disabled).toBe(true));
  });

  it('点击标题链接会记录打开行为，链接自带 data-topic-id 也不影响', async () => {
    await boot();
    const row = document.querySelector<HTMLElement>('tr[data-topic-id="101"]')!;
    const link = row.querySelector<HTMLAnchorElement>('a.raw-topic-link')!;
    link.addEventListener('click', (e) => e.preventDefault());
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const { loadInterestProfile } = await import('../src/interest');
    await waitFor(() => expect(loadInterestProfile().events).toBe(6));
  });

  it('推荐优先会在预载列表里按兴趣分排序', async () => {
    await boot({
      ...PROFILE,
      mode: 'sort',
      categories: { '36': 4 },
      tags: {},
    });
    const ids = preloadIds();
    // 101 是保护高亮，始终置顶；其余主题按兴趣分排序，36 板块的 102 应在 103 前。
    expect(ids[0]).toBe(101);
    expect(ids.indexOf(102)).toBeLessThan(ids.indexOf(103));
  });

  it('设置里提供兴趣模式、统计与清空入口', async () => {
    const commands = await boot();
    commands['打开 LinuxDo 智能降噪设置']();
    const modal = document.querySelector<HTMLElement>('#ldf-modal')!;
    modal.querySelector<HTMLButtonElement>('[data-tab="interest"]')?.click();
    expect(modal.querySelector('.ldf-interest-stats')).toBeTruthy();
    expect(modal.textContent).toContain('开发调优');
    const off = modal.querySelector<HTMLInputElement>('input[name="ldf-interest-mode"][value="off"]')!;
    off.checked = true;
    off.dispatchEvent(new Event('change', { bubbles: true }));
    const { loadInterestProfile } = await import('../src/interest');
    expect(loadInterestProfile().mode).toBe('off');
  });

  it('数据页可以生成分享码', async () => {
    const commands = await boot();
    commands['打开 LinuxDo 智能降噪设置']();
    const modal = document.querySelector<HTMLElement>('#ldf-modal')!;
    modal.querySelector<HTMLButtonElement>('[data-tab="data"]')?.click();
    const generate = modal.querySelector<HTMLButtonElement>('[data-act="gen-share"]')!;
    generate.click();
    const code = modal.querySelector<HTMLTextAreaElement>('#ldf-share-out')!.value;
    expect(code.startsWith('LDF1.')).toBe(true);
    const { decodeShare } = await import('../src/share');
    const r = decodeShare(code);
    expect(r.ok).toBe(true);
  });
});
