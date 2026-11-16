import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '@/crypto';

describe('secret encryption', () => {
  it('encrypt/decrypt roundtrip', () => {
    const enc = encryptSecret('app-secret', 'idp-client-secret');
    expect(enc.split('.')).toHaveLength(3);
    expect(decryptSecret('app-secret', enc)).toBe('idp-client-secret');
  });
  it('ciphertext differs for same input (random IV)', () => {
    expect(encryptSecret('k', 'x')).not.toBe(encryptSecret('k', 'x'));
  });
  it('tampered ciphertext throws', () => {
    const [iv, ct, tag] = encryptSecret('k', 'hello world').split('.');
    const flipped = Buffer.from(ct, 'base64url');
    flipped[0] ^= 1;
    expect(() => decryptSecret('k', [iv, flipped.toString('base64url'), tag].join('.'))).toThrow();
  });
  it('wrong APP_SECRET throws', () => {
    expect(() => decryptSecret('other', encryptSecret('k', 'x'))).toThrow();
  });
});
