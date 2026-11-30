import { describe, expect, it, vi } from 'vitest';
import { installGmStubs } from './helpers';

const KEY = 'ldf_seen_v1';

function topic(id: number, posts = 10) {
  return { id, title: `主题 ${id}`, category_id: 4, tags: [], posts_count: posts };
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

function profile(overrides: Partial<TestProfile> = {}): TestProfile {
  return { version: 1, mode: 'fold', impressionSeconds: 6, topics: {}, updatedAt: Date.now(), ...overrides };
}

async function load(opts: { seen?: TestProfile; interest?: Record<string, unknown> } = {}) {
  installGmStubs({
    interestMode: 'highlight',
    seenMode: 'fold',
    initial: {
      [KEY]: opts.seen ?? profile(),
      ldf_interest_v1: {
        version: 1,
        mode: 'highlight',
        categories: {},
        tags: {},
        rated: {},
        events: 0,
        updatedAt: Date.now(),
        ...(opts.interest ?? {}),
      },
    },
  });
  vi.resetModules();
  return await import('../src/seen');
}

describe('刷过降噪', () => {
  it('默认列表折叠，可见 6 秒才算刷过', async () => {
    const env = installGmStubs({ interestMode: 'off' });
    delete env.store[KEY];
    vi.resetModules();
    const seen = await import('../src/seen');
    const p = seen.loadSeenProfile();
    expect(p.mode).toBe('fold');
    expect(p.impressionSeconds).toBe(6);
    expect(p.topics).toEqual({});
  });

  it('记录刷过快照，并区分未刷过 / 刷过 / 有新回复', async () => {
    const seen = await load();
    const t = topic(5, 10);
    expect(seen.seenStateFor(t).kind).toBe('new');

    seen.markSeen(t, 'open');
    let st = seen.seenStateFor(topic(5, 10));
    expect(st.kind).toBe('seen');
    expect(st.fold).toBe(true);

    st = seen.seenStateFor(topic(5, 13));
    expect(st.kind).toBe('updated');
    expect(st.newReplies).toBe(3);
    // 只点开过一次、没有互动的主题，被顶上来时仍然折叠。
    expect(st.followed).toBe(false);
    expect(st.fold).toBe(true);
    expect(seen.loadSeenProfile().topics['5'].p).toBe(10);
  });

  it('反复打开、点赞或手动感兴趣的主题有新回复时留在原位', async () => {
    const seen = await load({
      seen: profile({
        topics: {
          '7': { p: 4, o: 2 },
          '8': { p: 4, k: 2 },
        },
      }),
    });
    let st = seen.seenStateFor(topic(7, 6));
    expect(st.followed).toBe(true);
    expect(st.fold).toBe(false);
    expect(st.newReplies).toBe(2);

    st = seen.seenStateFor(topic(8, 5));
    expect(st.followed).toBe(true);
    expect(st.fold).toBe(false);

    const rated = await load({
      seen: profile({ topics: { '9': { p: 4 } } }),
      interest: { rated: { '9': 1 } },
    });
    st = rated.seenStateFor(topic(9, 9));
    expect(st.fold).toBe(false);
  });

  it('手动少看优先于关注信号，仍会折叠', async () => {
    const seen = await load({
      seen: profile({ topics: { '9': { p: 4, o: 5, k: 3 } } }),
      interest: { rated: { '9': -1 } },
    });
    const st = seen.seenStateFor(topic(9, 7));
    expect(st.rating).toBe(-1);
    expect(st.fold).toBe(true);
  });

  it('仅标记模式不折叠，关闭模式不记录', async () => {
    const badge = await load({ seen: profile({ mode: 'badge' }) });
    badge.markSeen(topic(1, 2), 'open');
    const st = badge.seenStateFor(topic(1, 5));
    expect(st.kind).toBe('updated');
    expect(st.fold).toBe(false);

    const env = installGmStubs({ interestMode: 'off', seenMode: 'off' });
    vi.resetModules();
    const off = await import('../src/seen');
    expect(off.markSeen(topic(2, 2), 'open')).toBe(false);
    expect(off.loadSeenProfile().topics).toEqual({});
    expect(env.store[KEY]).toBeTruthy();
  });

  it('可见时长可调并限制在 1~60 秒', async () => {
    const seen = await load();
    seen.setImpressionSeconds(10);
    expect(seen.loadSeenProfile().impressionSeconds).toBe(10);
    seen.setImpressionSeconds(0.2);
    expect(seen.loadSeenProfile().impressionSeconds).toBe(1);
    seen.setImpressionSeconds(999);
    expect(seen.loadSeenProfile().impressionSeconds).toBe(60);
  });

  it('当前页刚记录的主题不会立刻折叠，翻页后恢复判定', async () => {
    const seen = await load();
    seen.markSeen(topic(3, 4), 'impression');
    expect(seen.seenJustNow(3)).toBe(true);
    seen.clearSeenJustNow();
    expect(seen.seenJustNow(3)).toBe(false);
  });

  it('清空只影响刷过记录，保留模式', async () => {
    const seen = await load();
    seen.markSeen(topic(4, 3), 'open');
    seen.resetSeenHistory();
    const p = seen.loadSeenProfile();
    expect(p.topics).toEqual({});
    expect(p.mode).toBe('fold');
  });

  it('预览模式不折叠，即使模式为 fold', async () => {
    const seen = await load();
    expect(seen.seenFoldActive({ masterEnabled: true, filterMode: 'active' })).toBe(true);
    expect(seen.seenFoldActive({ masterEnabled: true, filterMode: 'preview' })).toBe(false);
    expect(seen.seenRuntimeActive({ masterEnabled: false, filterMode: 'active' })).toBe(false);
  });
});
