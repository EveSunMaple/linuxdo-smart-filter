import { describe, expect, it } from 'vitest';
import { buildCategoryMap, categoryHref, pageContext } from '../src/page';

describe('页面上下文键', () => {
  it('跨域 URL 不视为可过滤页面', () => {
    expect(pageContext('https://cdn.example.com/latest.json').kind).toBe('other');
  });

  it('/top 的 period 进入 key，不同周期互不串数据', () => {
    const daily = pageContext('https://linux.do/top?period=daily');
    const weekly = pageContext('https://linux.do/top?period=weekly');
    expect(daily.kind).toBe('home');
    expect(weekly.kind).toBe('home');
    expect(daily.key).not.toBe(weekly.key);
    expect(weekly.key).toContain('weekly');
  });

  it('板块页 /l/top 的 period 进入 key', () => {
    const weekly = pageContext('https://linux.do/c/dev/4/l/top?period=weekly');
    expect(weekly.kind).toBe('category');
    expect(weekly.key).toContain('weekly');
  });

  it('没有 period 时 key 保持稳定', () => {
    expect(pageContext('https://linux.do/top').key).toBe('home:top');
  });
});

describe('板块链接', () => {
  it('嵌套板块生成多级 slug 路径', () => {
    const map = buildCategoryMap([
      { id: 1, name: '开发调优', slug: 'dev', parent_category_id: null },
      { id: 2, name: '子版', slug: 'sub', parent_category_id: 1 },
    ]);
    expect(map).not.toBeNull();
    expect(categoryHref(map, 2)).toBe('/c/dev/sub/2');
  });
});
