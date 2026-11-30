import { describe, expect, it, vi } from 'vitest';
import { installGmStubs } from './helpers';

const LEX = {
  ask: ['求助', '请问'],
  buzz: ['账号', '拼车'],
  shield: ['开源', '教程'],
};

const KEY = 'ldf_interest_v1';

function topic(id: number, categoryId = 4, tags: string[] = ['开源'], title = '开源项目 FooBar 发布') {
  return {
    id,
    title,
    category_id: categoryId,
    tags: tags.map((name) => ({ name })),
    posts_count: 8,
    views: 120,
  };
}

async function load(mode: 'off' | 'highlight' | 'sort' = 'highlight', raw?: unknown) {
  installGmStubs(raw === undefined ? { interestMode: mode } : { initial: { [KEY]: raw } });
  vi.resetModules();
  return await import('../src/interest');
}

describe('本地兴趣画像', () => {
  it('默认开启标记推荐，但未积累行为前不生效', async () => {
    const env = installGmStubs({ interestMode: 'highlight' });
    delete env.store[KEY];
    vi.resetModules();
    const interest = await import('../src/interest');
    const p = interest.loadInterestProfile();
    expect(p.mode).toBe('highlight');
    expect(p.events).toBe(0);
    expect(interest.interestReady(p)).toBe(false);
  });

  it('关闭时不记录任何行为', async () => {
    const interest = await load('off');
    expect(interest.recordInterest(topic(1), 'interested')).toBe(false);
    expect(interest.loadInterestProfile().events).toBe(0);
  });

  it('手动反馈会学习板块与标签偏好，并在三次行为后生效', async () => {
    const interest = await load('highlight');
    const t1 = topic(1);
    const t2 = topic(2);
    const t3 = topic(3);
    expect(interest.recordInterest(t1, 'interested')).toBe(true);
    expect(interest.recordInterest(t2, 'interested')).toBe(true);
    expect(interest.recordInterest(t3, 'interested')).toBe(true);

    const p = interest.loadInterestProfile();
    expect(p.events).toBe(3);
    expect(p.categories['4']).toBeGreaterThan(0);
    expect(p.tags.开源).toBeGreaterThan(0);
    expect(interest.interestReady(p)).toBe(true);

    const fresh = topic(99, 4, ['开源'], '另一个开源项目');
    const unrelated = topic(100, 36, [], '普通闲聊');
    const good = interest.scoreTopic(fresh, LEX, p, null);
    const bad = interest.scoreTopic(unrelated, LEX, p, null);
    expect(good.score).toBeGreaterThan(bad.score);
    expect(good.parts.some((x) => x.label.includes('常看'))).toBe(true);

    const again = interest.recordInterest(t1, 'interested');
    expect(again).toBe(false);
    expect(interest.loadInterestProfile().events).toBe(3);
  });

  it('少看反馈会降低同类主题的评分', async () => {
    const interest = await load('highlight');
    for (let i = 1; i <= 3; i++) {
      interest.recordInterest(topic(i, 36, ['纯水'], '普通闲聊帖'), 'not-interested');
    }
    const p = interest.loadInterestProfile();
    const same = interest.scoreTopic(topic(20, 36, ['纯水'], '普通闲聊帖'), LEX, p, null);
    const other = interest.scoreTopic(topic(21, 4, ['开源'], '普通技术讨论'), LEX, p, null);
    expect(same.score).toBeLessThan(other.score);
    expect(same.parts.some((x) => x.label.includes('较少看'))).toBe(true);
  });

  it('停留不足 5 秒不记录，超过后按停留时长计入', async () => {
    const interest = await load('highlight');
    expect(interest.recordInterest(topic(1), 'dwell', { seconds: 2 })).toBe(false);
    expect(interest.loadInterestProfile().events).toBe(0);
    expect(interest.recordInterest(topic(1), 'dwell', { seconds: 12 })).toBe(true);
    expect(interest.loadInterestProfile().events).toBe(1);
  });

  it('旧画像会随时间衰减', async () => {
    const raw = {
      version: 1,
      mode: 'highlight',
      categories: { '4': 4 },
      tags: {},
      rated: {},
      events: 5,
      updatedAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
    };
    const interest = await load('highlight', raw);
    interest.recordInterest(topic(30, 4, [], '普通讨论'), 'open');
    expect(interest.loadInterestProfile().categories['4']).toBeLessThan(4);
  });

  it('兴趣分享只导出板块与标签权重，不含浏览记录和手动标记', async () => {
    const interest = await load('highlight');
    interest.recordInterest(topic(1), 'interested');
    const share = interest.exportInterestShare();
    expect(share.categories['4']).toBeGreaterThan(0);
    expect(share.tags.开源).toBeGreaterThan(0);
    expect('rated' in share).toBe(false);
    expect('events' in share).toBe(false);
  });

  it('导入分享的兴趣权重会与本地画像合并', async () => {
    const interest = await load('highlight', {
      version: 1,
      mode: 'highlight',
      categories: { '4': 1 },
      tags: {},
      rated: {},
      events: 2,
      updatedAt: Date.now(),
    });
    expect(interest.mergeInterestShare({ categories: { '4': 1, '36': 0.5 }, tags: { 开源: 0.2 } })).toBe(true);
    const p = interest.loadInterestProfile();
    expect(p.categories['4']).toBeCloseTo(2, 5);
    expect(p.categories['36']).toBeCloseTo(0.5, 5);
    expect(p.tags.开源).toBeCloseTo(0.2, 5);
    expect(interest.interestReady(p)).toBe(true);
    expect(interest.mergeInterestShare(null)).toBe(false);
  });
});
