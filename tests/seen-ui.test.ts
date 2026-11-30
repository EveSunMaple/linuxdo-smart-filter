import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installGmStubs, waitFor } from './helpers';

const SITE = {
  categories: [{ id: 4, name: '开发调优', slug: 'dev', parent_category_id: null }],
};

const TOPICS = [
  { id: 101, title: '普通主题甲', category_id: 4, tags: [], posts_count: 2, views: 10 },
  { id: 102, title: '普通主题乙', category_id: 4, tags: [], posts_count: 2, views: 10 },
  { id: 103, title: '普通主题丙', category_id: 4, tags: [], posts_count: 3, views: 10 },
  { id: 104, title: '普通主题丁', category_id: 4, tags: [], posts_count: 3, views: 10 },
];

function pageHTML(): string {
  const preload = {
    site: JSON.stringify(SITE),
    topic_list: JSON.stringify({ topics: TOPICS }),
  };
  const row = (id: number, title: string) =>
    `<tr data-topic-id="${id}" data-category-id="4"><td><a class="title raw-topic-link" href="/t/topic/${id}">${title}</a></td></tr>`;
  return (
    '<head></head><body>' +
    '<table class="topic-list"><tbody class="topic-list-body">' +
    TOPICS.map((t) => row(t.id, t.title)).join('') +
    '</tbody></table>' +
    '<script id="data-preloaded" type="application/json">' +
    JSON.stringify(preload) +
    '</script></body>'
  );
}

interface TestEntry {
  p?: number;
  t?: number;
  o?: number;
  w?: number;
  k?: number;
}

interface TestProfile {
  version: number;
  mode: string;
  impressionSeconds: number;
  topics: Record<string, TestEntry>;
  updatedAt: number;
}

const NOW = Date.now();

function seenProfile(overrides: Partial<TestProfile> = {}): TestProfile {
  return {
    version: 1,
    mode: 'fold',
    impressionSeconds: 6,
    updatedAt: NOW,
    topics: {
      '102': { p: 2, t: NOW - 60_000 },
      '103': { p: 1, t: NOW - 60_000 },
      '104': { p: 1, t: NOW - 60_000, o: 2 },
    },
    ...overrides,
  };
}

class FakeIO {
  static instances: FakeIO[] = [];
  targets = new Set<Element>();
  cb: (entries: unknown[]) => void;
  constructor(cb: (entries: unknown[]) => void) {
    this.cb = cb;
    FakeIO.instances.push(this);
  }
  observe(el: Element): void {
    this.targets.add(el);
  }
  unobserve(el: Element): void {
    this.targets.delete(el);
  }
  disconnect(): void {
    this.targets.clear();
  }
  fire(entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>): void {
    this.cb(entries);
  }
}

const OrigIO = globalThis.IntersectionObserver;

let cleanup: (() => void) | null = null;

async function boot(profile: TestProfile = seenProfile(), fakeIo = false): Promise<Record<string, () => void>> {
  window.history.replaceState({}, '', '/latest');
  const { commands } = installGmStubs({
    captureCommands: true,
    interestMode: 'off',
    seenMode: 'fold',
    initial: { ldf_seen_v1: profile },
  });
  (globalThis as Record<string, unknown>).fetch = () => Promise.reject(new Error('offline'));
  document.documentElement.innerHTML = pageHTML();
  vi.resetModules();

  FakeIO.instances = [];
  if (fakeIo) {
    (globalThis as Record<string, unknown>).IntersectionObserver = FakeIO;
  }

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
    if (fakeIo) (globalThis as Record<string, unknown>).IntersectionObserver = OrigIO;
  }
  cleanup = () => {
    for (const [type, listener, opts] of added) origRemove(type, listener, opts);
    for (const mo of observers) mo.disconnect();
    (window as unknown as { __ldfInterestAbort?: AbortController }).__ldfInterestAbort?.abort();
  };
  await new Promise((r) => setTimeout(r, 120));
  return commands;
}

function preloadIds(): number[] {
  const s = document.querySelector('script#data-preloaded') as HTMLScriptElement;
  const outer = JSON.parse(s.textContent || '{}') as Record<string, string>;
  const tl = JSON.parse(outer.topic_list) as { topics: Array<{ id: number }> };
  return tl.topics.map((t) => t.id);
}

function row(id: number): HTMLElement {
  return document.querySelector<HTMLElement>(`tr[data-topic-id="${id}"]`)!;
}

describe('刷过降噪列表与设置', () => {
  beforeEach(async () => {
    cleanup?.();
    cleanup = null;
    try {
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
    document.body.innerHTML = '';
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

  it('刷过的主题折叠，有新回复的关注主题留下并标记数量', async () => {
    await boot();
    await waitFor(() => expect(row(102).classList.contains('ldf-folded')).toBe(true));
    expect(row(103).classList.contains('ldf-folded')).toBe(true);
    expect(row(101).classList.contains('ldf-folded')).toBe(false);
    expect(row(104).classList.contains('ldf-folded')).toBe(false);
    expect(row(104).querySelector('.ldf-seen-chip')?.textContent).toBe('2 条新回复');

    const bar = document.querySelector<HTMLElement>('#ldf-bucket-bar');
    await waitFor(() => expect(bar?.textContent).toContain('已刷过'));
    expect(bar?.textContent).toContain('2 条');
    expect(bar?.textContent).toContain('其中 1 条有新回复');
  });

  it('展开后折叠行恢复显示，再点收起', async () => {
    await boot();
    const bar = document.querySelector<HTMLElement>('#ldf-bucket-bar');
    await waitFor(() => expect(bar?.querySelector('[data-act="seen"]')).toBeTruthy());
    // 每次重绘都会换掉条内按钮，点击前重新取。
    const toggle = (): HTMLButtonElement => bar!.querySelector<HTMLButtonElement>('[data-act="seen"]')!;
    expect(toggle().textContent).toContain('展开');
    toggle().click();
    expect(document.documentElement.classList.contains('ldf-seen-open')).toBe(true);
    await waitFor(() => expect(toggle().textContent).toContain('收起'));
    toggle().click();
    expect(document.documentElement.classList.contains('ldf-seen-open')).toBe(false);
    await waitFor(() => expect(toggle().textContent).toContain('展开'));
  });

  it('预载列表把折叠主题排到最后，没刷过的和被关注的新回复留在前面', async () => {
    await boot();
    const ids = preloadIds();
    expect(ids.slice(0, 2)).toEqual([101, 104]);
    expect(ids.slice(2)).toEqual([102, 103]);
  });

  it('点击标题会记录刷过，即使兴趣学习已关闭', async () => {
    await boot();
    const link = row(101).querySelector<HTMLAnchorElement>('a.raw-topic-link')!;
    link.addEventListener('click', (e) => e.preventDefault());
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const { loadSeenProfile } = await import('../src/seen');
    await waitFor(() => expect(loadSeenProfile().topics['101']).toBeTruthy());
  });

  it('设置里可以调整折叠模式和可见时长，关闭后恢复显示', async () => {
    const commands = await boot();
    commands['打开 LinuxDo 智能降噪设置']();
    const modal = document.querySelector<HTMLElement>('#ldf-modal')!;
    modal.querySelector<HTMLButtonElement>('[data-tab="seen"]')?.click();
    expect(modal.querySelector('#ldf-seen-seconds')).toBeTruthy();
    expect(modal.textContent).toContain('刷过');

    const seconds = modal.querySelector<HTMLSelectElement>('#ldf-seen-seconds')!;
    seconds.value = '10';
    seconds.dispatchEvent(new Event('change', { bubbles: true }));
    const { loadSeenProfile } = await import('../src/seen');
    expect(loadSeenProfile().impressionSeconds).toBe(10);

    const off = modal.querySelector<HTMLInputElement>('input[name="ldf-seen-mode"][value="off"]')!;
    off.checked = true;
    off.dispatchEvent(new Event('change', { bubbles: true }));
    expect(loadSeenProfile().mode).toBe('off');
    await waitFor(() => expect(row(102).classList.contains('ldf-folded')).toBe(false));
    await waitFor(() => expect(document.querySelector('#ldf-bucket-bar')).toBeNull());
  });

  it('主题在视口内累计可见达到设定时长后记为刷过', async () => {
    await boot(seenProfile({ impressionSeconds: 1, topics: {} }), true);
    const io = FakeIO.instances[0];
    expect(io).toBeTruthy();
    io.fire([{ target: row(101), isIntersecting: true, intersectionRatio: 1 }]);
    const { loadSeenProfile } = await import('../src/seen');
    await waitFor(() => expect(loadSeenProfile().topics['101']).toBeTruthy(), 3000);
  });
});
