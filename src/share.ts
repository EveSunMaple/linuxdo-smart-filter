import type { InterestShare } from './interest';
import type { Lexicons, Rule } from './types';

const PREFIX = 'LDF1';
const VERSION = 1;
const MAX_CODE_LENGTH = 1_000_000;

export interface SharePayload {
  v: 1;
  rules?: Rule[];
  lexicons?: Lexicons;
  interest?: InterestShare;
}

function checksum(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(text: string): string {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeShare(payload: SharePayload): string {
  const body = toBase64Url(JSON.stringify(payload));
  return `${PREFIX}.${body}.${checksum(body)}`;
}

export function decodeShare(code: string): { ok: true; payload: SharePayload } | { ok: false; error: string } {
  const trimmed = String(code || '').trim();
  if (!trimmed) return { ok: false, error: '分享码为空' };
  if (trimmed.length > MAX_CODE_LENGTH) return { ok: false, error: '分享码过长' };
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, error: '分享码格式不正确' };
  if (checksum(parts[1]) !== parts[2]) return { ok: false, error: '分享码校验失败，可能复制不完整' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(parts[1]));
  } catch {
    return { ok: false, error: '分享码内容无法解析' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: '分享码内容不是对象' };
  const raw = parsed as Partial<SharePayload>;
  if (raw.v !== VERSION) return { ok: false, error: `不支持的分享码版本：${String(raw.v)}` };
  if (!raw.rules && !raw.lexicons && !raw.interest) return { ok: false, error: '分享码没有任何可导入的内容' };
  return {
    ok: true,
    payload: {
      v: VERSION,
      rules: Array.isArray(raw.rules) ? raw.rules : undefined,
      lexicons: raw.lexicons && typeof raw.lexicons === 'object' ? raw.lexicons : undefined,
      interest:
        raw.interest && typeof raw.interest === 'object'
          ? { categories: raw.interest.categories || {}, tags: raw.interest.tags || {} }
          : undefined,
    },
  };
}
