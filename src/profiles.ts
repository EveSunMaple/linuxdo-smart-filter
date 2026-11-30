import { defaultPresets } from './presets';
import type { Config, Rule } from './types';

export type ProfileId = 'balanced' | 'strict' | 'ai' | 'home-tech';

export interface Profile {
  id: ProfileId;
  name: string;
  tagline: string;
  description: string;
  rules(): Rule[];
}

function presetsWith(mutate: (rules: Rule[]) => void): Rule[] {
  const rules = defaultPresets();
  mutate(rules);
  return rules;
}

function byId(rules: Rule[], id: string): Rule | undefined {
  return rules.find((r) => r.id === id);
}

export const PROFILES: Profile[] = [
  {
    id: 'balanced',
    name: '均衡',
    tagline: '默认预设，适合大多数人',
    description: '纯水 / 推广 / 开发求助 / 账号咨询；保护词和开源教程优先放行。',
    rules: () => defaultPresets(),
  },
  {
    id: 'strict',
    name: '严格',
    tagline: '少看一点，清爽优先',
    description: '开发调优提问词阈值降到 1，并开启短问句降噪；适合已经熟悉规则的人。',
    rules: () =>
      presetsWith((rules) => {
        const dev = byId(rules, 'preset-dev-ask');
        if (dev?.when) dev.when.minAsk = 1;
        const short = byId(rules, 'preset-short-ask');
        if (short) short.enabled = true;
      }),
  },
  {
    id: 'ai',
    name: 'AI 区特化',
    tagline: '账号、拼车、降智帖重点清理',
    description: '在均衡方案上追加 AI 标签 + 账号/消费词的组合过滤，适合常驻 AI 版块。',
    rules: () =>
      presetsWith((rules) => {
        rules.push({
          id: 'profile-ai-buzz',
          name: 'AI 标签·账号/拼车降噪',
          preset: true,
          enabled: true,
          mode: 'filter',
          when: {
            tagsAny: ['人工智能', '快问快答', 'ChatGPT', 'Claude', 'Gemini', 'OpenAI'],
            minBuzz: 1,
          },
        });
      }),
  },
  {
    id: 'home-tech',
    name: '技术流首页',
    tagline: '首页只看技术，闲聊另开板块',
    description: '仅在首页隐藏「搞七捻三 / 福利羊毛」，直接访问板块页时仍然完整显示。',
    rules: () =>
      presetsWith((rules) => {
        rules.push({
          id: 'profile-home-tech',
          name: '首页只看技术',
          preset: true,
          enabled: true,
          mode: 'filter',
          scope: { type: 'home' },
          when: { categoryNames: ['搞七捻三', '福利羊毛'] },
        });
      }),
  },
];

export function findProfile(id: ProfileId): Profile {
  return PROFILES.find((p) => p.id === id) ?? PROFILES[0];
}

/** 应用方案只覆盖预设规则，用户自建规则原样保留。 */
export function applyProfile(cfg: Config, id: ProfileId): void {
  const custom = cfg.rules.filter((r) => !r.preset);
  cfg.rules = [...custom, ...findProfile(id).rules()];
}
