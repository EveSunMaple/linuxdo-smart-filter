import { describe, expect, it, vi } from 'vitest';
import { installGmStubs } from './helpers';

function ids(text: string): number[] {
  const obj = JSON.parse(text) as { topic_list: { topics: Array<{ id: number }> } };
  return obj.topic_list.topics.map((t) => t.id);
}

const BODY = JSON.stringify({
  topic_list: {
    topics: [
      { id: 401, title: '我的gemini是不是生病了', category_id: 36, tags: [{ name: '纯水' }] },
      { id: 402, title: '正常的技术讨论', category_id: 36, tags: [] },
    ],
  },
});

function jsonResponse(url: string): Response {
  const resp = new Response(BODY, {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'content-length': String(BODY.length),
      'content-encoding': 'gzip',
    },
  });
  Object.defineProperty(resp, 'url', { value: url, configurable: true });
  return resp;
}

async function bootWithFetch(handler: (input: RequestInfo | URL) => Promise<Response>): Promise<void> {
  installGmStubs();
  (globalThis as Record<string, unknown>).fetch = handler;
  document.documentElement.innerHTML = '<head></head><body></body>';
  vi.resetModules();
  await import('../src/main');
  await new Promise((r) => setTimeout(r, 80));
}

describe('fetch 劫持', () => {
  it('过滤 topic_list，且重建响应不再携带实体相关响应头', async () => {
    await bootWithFetch(() => Promise.resolve(jsonResponse('https://linux.do/latest.json')));

    const resp = await window.fetch('/latest.json');
    const text = await resp.text();
    expect(ids(text)).toEqual([402]);
    expect(resp.headers.get('content-length')).toBeNull();
    expect(resp.headers.get('content-encoding')).toBeNull();
    expect(resp.headers.get('content-type')).toBe('application/json');
  });

  it('重建响应保留原始 url，站点读取 response.url 不会拿到空串', async () => {
    await bootWithFetch(() => Promise.resolve(jsonResponse('https://linux.do/latest.json')));

    const resp = await window.fetch('/latest.json');
    expect(resp.url).toBe('https://linux.do/latest.json');
  });

  it('跨域 URL 即使形如 /latest.json 也不改写', async () => {
    await bootWithFetch(() => Promise.resolve(jsonResponse('https://cdn.example.com/latest.json')));

    const resp = await window.fetch('https://cdn.example.com/latest.json');
    const text = await resp.text();
    expect(ids(text)).toEqual([401, 402]);
  });
});
