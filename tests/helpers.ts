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
}

/** 安装注入脚本依赖的 GM_* API；每个测试重新 import 模块前调用一次。 */
export function installGmStubs(opts: GmStubOptions = {}): GmEnv {
  const store: Record<string, unknown> = { ...(opts.initial ?? {}) };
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
