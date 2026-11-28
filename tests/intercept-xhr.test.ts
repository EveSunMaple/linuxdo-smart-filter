import { describe, expect, it, vi } from 'vitest';
import { installGmStubs } from './helpers';

class FakeXHR extends EventTarget {
  static queue: string[] = [];
  readyState = 0;
  responseType = '';
  status = 200;
  private _text = '';
  open(_method: string, _url: string): void {
    this.readyState = 0;
  }
  send(): void {
    this._text = FakeXHR.queue.shift() || '';
    this.readyState = 4;
    this.dispatchEvent(new Event('readystatechange'));
  }
  get responseText(): string {
    return this._text;
  }
  get response(): unknown {
    if (this.responseType === 'json') {
      try {
        return JSON.parse(this._text || 'null');
      } catch {
        return null;
      }
    }
    return this._text;
  }
}

function ids(text: string): number[] {
  const obj = JSON.parse(text) as { topic_list: { topics: Array<{ id: number }> } };
  return obj.topic_list.topics.map((t) => t.id);
}

const WATER = JSON.stringify({
  topic_list: { topics: [{ id: 401, title: '我的gemini是不是生病了', category_id: 36, tags: [{ name: '纯水' }] }] },
});
const NORMAL = JSON.stringify({
  topic_list: { topics: [{ id: 402, title: '正常的技术讨论', category_id: 36, tags: [] }] },
});
const BOTH = JSON.stringify({
  topic_list: {
    topics: [
      { id: 401, title: '我的gemini是不是生病了', category_id: 36, tags: [{ name: '纯水' }] },
      { id: 402, title: '正常的技术讨论', category_id: 36, tags: [] },
    ],
  },
});

async function boot(): Promise<void> {
  installGmStubs();
  (globalThis as Record<string, unknown>).fetch = () => Promise.reject(new Error('offline'));
  document.documentElement.innerHTML = '<head></head><body></body>';
  (globalThis as Record<string, unknown>).XMLHttpRequest = FakeXHR;
  FakeXHR.queue.length = 0;
  vi.resetModules();
  await import('../src/main');
  await new Promise((r) => setTimeout(r, 80));
}

describe('XHR 劫持', () => {
  it('过滤 topic_list 响应，且同一实例复用时返回最新响应', async () => {
    await boot();

    FakeXHR.queue.push(WATER, NORMAL);
    const xhr = new FakeXHR();
    xhr.open('GET', '/latest.json');
    xhr.send();
    expect(ids(xhr.responseText)).toEqual([]);

    xhr.open('GET', '/latest.json');
    xhr.send();
    expect(ids(xhr.responseText)).toEqual([402]);
  });

  it('在 send 之前注册的 readystatechange 监听器读到的是过滤后的内容', async () => {
    await boot();

    FakeXHR.queue.push(BOTH);
    const xhr = new FakeXHR();
    let seen = '';
    // 站点通常在 open 之后、send 之前注册自己的处理器；它必须看到过滤后的 responseText。
    xhr.addEventListener('readystatechange', () => {
      if (xhr.readyState === 4) seen = xhr.responseText;
    });
    xhr.open('GET', '/latest.json');
    xhr.send();
    expect(ids(seen)).toEqual([402]);
  });

  it('responseType=json 的响应同样被过滤', async () => {
    await boot();

    FakeXHR.queue.push(BOTH);
    const xhr = new FakeXHR();
    xhr.responseType = 'json';
    xhr.open('GET', '/latest.json');
    xhr.send();
    const obj = xhr.response as { topic_list: { topics: Array<{ id: number }> } };
    expect(obj.topic_list.topics.map((t) => t.id)).toEqual([402]);
  });

  it('非 topic_list 响应原样返回', async () => {
    await boot();

    const body = JSON.stringify({ ok: true, value: 42 });
    FakeXHR.queue.push(body);
    const xhr = new FakeXHR();
    xhr.open('GET', '/latest.json');
    xhr.send();
    expect(xhr.responseText).toBe(body);
  });
});
