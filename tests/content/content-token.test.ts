import { describe, expect, it } from 'vitest';
import { contentUrl, mintContentToken, verifyContentToken } from '@/content/token';

const SECRET = 'k'.repeat(40);
const V = '11111111-2222-3333-4444-555555555555';
const now = 1_800_000_000_000;

describe('content tokens', () => {
  it('roundtrip returns userId', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'user-1', now });
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verifyContentToken(SECRET, t, { versionId: V, now })).toEqual({ userId: 'user-1' });
  });

  it('other versionId → null', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'u', now });
    expect(verifyContentToken(SECRET, t, { versionId: V.replace('1', '9'), now })).toBeNull();
  });

  it('expired → null (default TTL 12h)', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'u', now });
    expect(verifyContentToken(SECRET, t, { versionId: V, now: now + 12 * 3600_000 - 1000 })).not.toBeNull();
    expect(verifyContentToken(SECRET, t, { versionId: V, now: now + 12 * 3600_000 + 1000 })).toBeNull();
  });

  it('other secret → null', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'u', now });
    expect(verifyContentToken('z'.repeat(40), t, { versionId: V, now })).toBeNull();
  });

  it('bit-flipped mac → null', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'u', now });
    const raw = Buffer.from(t, 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(verifyContentToken(SECRET, raw.toString('base64url'), { versionId: V, now })).toBeNull();
  });

  it('userId tampered → null', () => {
    const t = mintContentToken(SECRET, { versionId: V, userId: 'aaaa', now });
    const raw = Buffer.from(t, 'base64url');
    raw[5] = 'b'.charCodeAt(0);
    expect(verifyContentToken(SECRET, raw.toString('base64url'), { versionId: V, now })).toBeNull();
  });

  it('truncated/garbage → null', () => {
    for (const t of ['', 'x', '!!!', 'AAAA', Buffer.alloc(10).toString('base64url')]) {
      expect(verifyContentToken(SECRET, t, { versionId: V, now })).toBeNull();
    }
  });

  it('contentUrl builds v-<id>.<domain>/t/<token>/<path> with APP_URL scheme and port', () => {
    expect(contentUrl({ appUrl: 'http://localhost:3000', contentDomain: 'content.localhost' }, { versionId: V, token: 'TOK', path: 'assets/a b.css' }))
      .toBe(`http://v-${V}.content.localhost:3000/t/TOK/assets/a%20b.css`);
    expect(contentUrl({ appUrl: 'https://ag.example.com', contentDomain: 'usercontent.example.net' }, { versionId: V, token: 'TOK', path: '' }))
      .toBe(`https://v-${V}.usercontent.example.net/t/TOK/`);
  });
});
