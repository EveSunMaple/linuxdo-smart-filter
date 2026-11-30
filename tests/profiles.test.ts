import { describe, expect, it } from 'vitest';
import { applyProfile, findProfile, PROFILES } from '../src/profiles';
import { createDefaultConfig } from '../src/store';
import type { Rule } from '../src/types';

const custom: Rule = {
  id: 'custom-1',
  name: '我的规则',
  mode: 'filter',
  enabled: true,
  when: { minAsk: 3 },
};

function cfgWithCustom(): ReturnType<typeof createDefaultConfig> {
  const cfg = createDefaultConfig();
  cfg.rules.push(custom);
  return cfg;
}

describe('一键方案', () => {
  it('四个方案都有名称和可用规则', () => {
    expect(PROFILES.map((p) => p.id)).toEqual(['balanced', 'strict', 'ai', 'home-tech']);
    for (const profile of PROFILES) {
      expect(profile.rules().length).toBeGreaterThan(0);
    }
  });

  it('严格方案降低开发调优阈值并开启短问句', () => {
    const cfg = cfgWithCustom();
    applyProfile(cfg, 'strict');
    const dev = cfg.rules.find((r) => r.id === 'preset-dev-ask');
    const short = cfg.rules.find((r) => r.id === 'preset-short-ask');
    expect(dev?.when?.minAsk).toBe(1);
    expect(short?.enabled).toBe(true);
  });

  it('AI 方案追加 AI 标签 + 消费词规则', () => {
    const cfg = cfgWithCustom();
    applyProfile(cfg, 'ai');
    const ai = cfg.rules.find((r) => r.id === 'profile-ai-buzz');
    expect(ai?.when?.tagsAny).toContain('人工智能');
    expect(ai?.when?.minBuzz).toBe(1);
  });

  it('技术流首页方案只作用于首页，板块页仍可见', () => {
    const cfg = cfgWithCustom();
    applyProfile(cfg, 'home-tech');
    const rule = cfg.rules.find((r) => r.id === 'profile-home-tech');
    expect(rule?.scope).toEqual({ type: 'home' });
    expect(rule?.when?.categoryNames).toEqual(['搞七捻三', '福利羊毛']);
  });

  it('应用方案不会删除自定义规则', () => {
    const cfg = cfgWithCustom();
    applyProfile(cfg, 'balanced');
    expect(cfg.rules.some((r) => r.id === custom.id)).toBe(true);
  });

  it('未知方案回退到均衡', () => {
    expect(findProfile('nope' as never).id).toBe('balanced');
  });
});
