import { describe, expect, it, vi } from 'vitest';
import type { SharePayload } from '../src/share';

async function loadShare(): Promise<typeof import('../src/share')> {
  vi.resetModules();
  return await import('../src/share');
}

const PAYLOAD: SharePayload = {
  v: 1,
  rules: [
    {
      id: 'custom-1',
      name: '中文规则 · 求助',
      mode: 'filter',
      enabled: true,
      when: { minAsk: 1, tagsAny: ['人工智能'] },
    },
  ],
  lexicons: { ask: ['求助', '请问'], buzz: ['账号'], shield: ['开源', '教程'] },
  interest: { categories: { '4': 1.2 }, tags: { 开源: 0.8 } },
};

describe('分享码', () => {
  it('规则、词库与兴趣画像可以完整往返，并支持中文', async () => {
    const { decodeShare, encodeShare } = await loadShare();
    const code = encodeShare(PAYLOAD);
    expect(code.startsWith('LDF1.')).toBe(true);
    const r = decodeShare(code);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual(PAYLOAD);
  });

  it('校验失败时拒绝被改动的分享码', async () => {
    const { decodeShare, encodeShare } = await loadShare();
    const code = encodeShare(PAYLOAD);
    const tampered = `${code.slice(0, -1)}${code.endsWith('a') ? 'b' : 'a'}`;
    const r = decodeShare(tampered);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('校验');
  });

  it('拒绝错误前缀、缺失内容和不支持的版本', async () => {
    const { decodeShare, encodeShare } = await loadShare();
    expect(decodeShare('hello').ok).toBe(false);
    expect(decodeShare('LDF1.abc').ok).toBe(false);
    expect(decodeShare('LDF2.abc.def').ok).toBe(false);

    const v2 = encodeShare({ ...PAYLOAD, v: 2 } as unknown as SharePayload);
    const r = decodeShare(v2);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('版本');
  });

  it('拒绝空载荷', async () => {
    const { decodeShare, encodeShare } = await loadShare();
    const r = decodeShare(encodeShare({ v: 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('内容');
  });
});
