import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const key = (appSecret: string) =>
  Buffer.from(hkdfSync('sha256', appSecret, '', 'artifactgate:idp-secret', 32));

/** AES-256-GCM; output is base64url `iv.ciphertext.tag`. */
export function encryptSecret(appSecret: string, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(appSecret), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, ct, c.getAuthTag()].map((b) => b.toString('base64url')).join('.');
}

export function decryptSecret(appSecret: string, enc: string): string {
  const [iv, ct, tag] = enc.split('.').map((p) => Buffer.from(p, 'base64url'));
  if (!iv || !ct || iv.length !== 12 || tag?.length !== 16) throw new Error('malformed ciphertext');
  const d = createDecipheriv('aes-256-gcm', key(appSecret), iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}
