import crypto from 'node:crypto';
import type { Config } from '@/config';

// Token layout (base64url): exp (uint32 BE, unix seconds) ‖ len (uint8) ‖ userId (utf8) ‖ mac (16 bytes)
// mac = HMAC-SHA256(key, `${versionId}|${userId}|${exp}`)[0..16], key = HKDF(APP_SECRET, "artifactgate:content").
const MAC_LEN = 16;
const DEFAULT_TTL_SECONDS = 12 * 3600;

const keyCache = new Map<string, Buffer>();
function key(appSecret: string): Buffer {
  let k = keyCache.get(appSecret);
  if (!k) {
    k = Buffer.from(crypto.hkdfSync('sha256', appSecret, Buffer.alloc(0), 'artifactgate:content', 32));
    keyCache.set(appSecret, k);
  }
  return k;
}

const mac = (appSecret: string, versionId: string, userId: string, exp: number) =>
  crypto.createHmac('sha256', key(appSecret)).update(`${versionId}|${userId}|${exp}`).digest().subarray(0, MAC_LEN);

export function mintContentToken(appSecret: string, input: { versionId: string; userId: string; ttlSeconds?: number; now?: number }): string {
  const exp = Math.floor((input.now ?? Date.now()) / 1000) + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS);
  const user = Buffer.from(input.userId, 'utf8');
  if (user.length > 255) throw new Error('userId too long for content token');
  const head = Buffer.alloc(5);
  head.writeUInt32BE(exp, 0);
  head.writeUInt8(user.length, 4);
  return Buffer.concat([head, user, mac(appSecret, input.versionId, input.userId, exp)]).toString('base64url');
}

/** Returns the token's user when it is authentic, unexpired, and minted for this version; otherwise null. */
export function verifyContentToken(appSecret: string, token: string, input: { versionId: string; now?: number }): { userId: string } | null {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  if (raw.length < 5 + MAC_LEN) return null;
  const exp = raw.readUInt32BE(0);
  const len = raw.readUInt8(4);
  if (raw.length !== 5 + len + MAC_LEN) return null;
  const userId = raw.subarray(5, 5 + len).toString('utf8');
  const expected = mac(appSecret, input.versionId, userId, exp);
  if (!crypto.timingSafeEqual(expected, raw.subarray(5 + len))) return null;
  if (exp * 1000 <= (input.now ?? Date.now())) return null;
  return { userId };
}

export function contentUrl(config: Pick<Config, 'appUrl' | 'contentDomain'>, input: { versionId: string; token: string; path: string }): string {
  const app = new URL(config.appUrl);
  const port = app.port ? `:${app.port}` : '';
  const path = input.path.split('/').map(encodeURIComponent).join('/');
  return `${app.protocol}//v-${input.versionId}.${config.contentDomain}${port}/t/${input.token}/${path}`;
}
