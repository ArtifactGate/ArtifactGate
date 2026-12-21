import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, hashPassword, verifyPassword, PepperMissingError } from '@/auth/passwords';
import type { Config } from '@/config';

const v1 = { pepper: 'a'.repeat(32), version: 1 };
const v2 = { pepper: 'b'.repeat(32), version: 2 };
const cfg = (password: Config['password']) => ({ password, bcryptRounds: 4 }) as Pick<Config, 'password' | 'bcryptRounds'>;

describe('hashPassword / verifyPassword', () => {
  it('roundtrips and stores the pepper version', async () => {
    const row = await hashPassword(cfg(v1), 'correct horse battery');
    expect(row.pepper_version).toBe(1);
    expect(row.hash).toMatch(/^\$2[aby]\$04\$/);
    expect(await verifyPassword(cfg(v1), 'correct horse battery', row)).toEqual({ ok: true, needsRehash: false });
  });

  it('rejects a wrong password', async () => {
    const row = await hashPassword(cfg(v1), 'correct horse battery');
    expect((await verifyPassword(cfg(v1), 'wrong horse battery', row)).ok).toBe(false);
  });

  it('pepper is part of the hash (same password, other pepper fails)', async () => {
    const row = await hashPassword(cfg(v1), 'correct horse battery');
    await expect(verifyPassword(cfg({ ...v2, version: 1 }), 'correct horse battery', row)).resolves.toMatchObject({ ok: false });
  });

  it('old-version hash verifies with the previous pepper and asks for a rehash', async () => {
    const row = await hashPassword(cfg(v1), 'correct horse battery');
    expect(await verifyPassword(cfg({ ...v2, previous: v1 }), 'correct horse battery', row)).toEqual({ ok: true, needsRehash: true });
  });

  it('a hash whose pepper version is not configured fails closed with PepperMissingError', async () => {
    const row = await hashPassword(cfg(v1), 'correct horse battery');
    await expect(verifyPassword(cfg(v2), 'correct horse battery', row)).rejects.toBeInstanceOf(PepperMissingError);
    await expect(verifyPassword(cfg(undefined), 'correct horse battery', row)).rejects.toBeInstanceOf(PepperMissingError);
  });

  it('hashing refuses without a pepper', async () => {
    await expect(hashPassword(cfg(undefined), 'correct horse battery')).rejects.toBeInstanceOf(PepperMissingError);
  });

  it('long passwords beyond 72 bytes still matter (pepper HMAC pre-hash)', async () => {
    const a = 'x'.repeat(100) + 'A';
    const row = await hashPassword(cfg(v1), a);
    expect((await verifyPassword(cfg(v1), 'x'.repeat(100) + 'B', row)).ok).toBe(false);
  });
});

describe('checkPasswordPolicy', () => {
  const email = 'alice.smith@example.com';
  it.each([
    ['short', 'Password must be at least 12 characters.'],
    ['x'.repeat(129), 'Password must be at most 128 characters.'],
    ['Q1W2E3R4T5Y6', 'That password is too common. Pick another.'],
    ['my-alice.smith-pass', 'Password must not contain your email name.'],
    ['ALICE.SMITH-1234', 'Password must not contain your email name.'],
  ])('%s → %s', (pw, msg) => expect(checkPasswordPolicy(pw, email)).toBe(msg));
  it('accepts a good password', () => expect(checkPasswordPolicy('violet tram 42 umbrella', email)).toBeNull());
  it('ignores a very short email local part', () => expect(checkPasswordPolicy('violet tram 42 umbrella', 'a@x.com')).toBeNull());
});
