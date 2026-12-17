import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** One key per purpose, all derived from APP_SECRET (HKDF): an IdP secret and a TOTP seed never share a key. */
export type SecretPurpose = 'idp-secret' | 'totp-seed' | 'public-link';
const key = (appSecret: string, purpose: SecretPurpose) =>
  Buffer.from(hkdfSync('sha256', appSecret, '', `artifactgate:${purpose}`, 32));

/** AES-256-GCM; output is base64url `iv.ciphertext.tag`. */
export function encryptSecret(appSecret: string, plain: string, purpose: SecretPurpose = 'idp-secret'): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(appSecret, purpose), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, ct, c.getAuthTag()].map((b) => b.toString('base64url')).join('.');
}

export function decryptSecret(appSecret: string, enc: string, purpose: SecretPurpose = 'idp-secret'): string {
  const [iv, ct, tag] = enc.split('.').map((p) => Buffer.from(p, 'base64url'));
  if (!iv || !ct || iv.length !== 12 || tag?.length !== 16) throw new Error('malformed ciphertext');
  const d = createDecipheriv('aes-256-gcm', key(appSecret, purpose), iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}
