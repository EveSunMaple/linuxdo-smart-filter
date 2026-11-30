export interface GmEnv {
  store: Record<string, unknown>;
  commands: Record<string, () => void>;
}

export interface GmStubOptions {
  /** 初始 GM 存储内容（键为 GM_getValue 的 key）。 */
  initial?: Record<string, unknown>;
  /** 记录 GM_registerMenuCommand 注册的命令，便于测试直接触发。 */
  captureCommands?: boolean;
  /** GM_addStyle 是否真的把样式挂到 document.head（冒烟测试用）。 */
  appendStyles?: boolean;
  /** 模拟全新安装：不预置老用户配置，用于测试首启预览/引导。 */
  fresh?: boolean;
  /** 测试默认关闭兴趣学习；兴趣用例显式打开，避免旧用例被额外 DOM/事件干扰。 */
  interestMode?: 'off' | 'highlight' | 'sort';
  /** 测试默认关闭刷过降噪；相关用例显式打开。 */
  seenMode?: 'off' | 'badge' | 'fold';
  /** 刷过判定使用的可见时长（秒）。 */
  seenSeconds?: number;
}

/** 安装注入脚本依赖的 GM_* API；每个测试重新 import 模块前调用一次。 */
export function installGmStubs(opts: GmStubOptions = {}): GmEnv {
  const store: Record<string, unknown> = {};
  // 现有用例大多断言“直接过滤”的行为；默认模拟老用户配置，
  // 只有明确传 fresh 才走新装预览模式。
  if (opts.fresh !== true) store.ldf_config_v1 = { filterMode: 'active', onboardingDone: true };
  store.ldf_interest_v1 = {
    version: 1,
    mode: opts.interestMode ?? 'off',
    categories: {},
    tags: {},
    rated: {},
    events: 0,
    updatedAt: Date.now(),
  };
  store.ldf_seen_v1 = {
    version: 1,
    mode: opts.seenMode ?? 'off',
    impressionSeconds: opts.seenSeconds ?? 6,
    topics: {},
    updatedAt: Date.now(),
  };
  Object.assign(store, opts.initial ?? {});
  const commands: Record<string, () => void> = {};
  const g = globalThis as Record<string, unknown>;
  g.GM_getValue = (k: string, d: unknown) => (k in store ? store[k] : d);
  g.GM_setValue = (k: string, v: unknown) => {
    store[k] = v;
  };
  g.GM_registerMenuCommand = opts.captureCommands
    ? (name: string, fn: () => void) => {
        commands[name] = fn;
        return 0;
      }
    : () => 0;
  g.GM_addStyle = (css?: string) => {
    const el = document.createElement('style');
    if (opts.appendStyles && typeof css === 'string') {
      el.textContent = css;
      document.head.appendChild(el);
    }
    return el;
  };
  return { store, commands };
}

/** 轮询直到断言通过；用于替代固定 sleep，减少慢机器上的偶发失败。 */
export async function waitFor(assert: () => void, timeout = 2000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      assert();
      return;
    } catch (err) {
      if (Date.now() - start > timeout) throw err;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}
