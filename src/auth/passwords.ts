import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Config } from '@/config';
import { COMMON_PASSWORDS } from './common-passwords';

type Cfg = Pick<Config, 'password' | 'bcryptRounds'>;

/** No pepper configured for the version a hash needs: fail closed, never "any password works". */
export class PepperMissingError extends Error {
  constructor(public version: number | null, mismatch = false) {
    super(version === null ? 'password login is off: PASSWORD_PEPPER is not set'
      : mismatch ? `PASSWORD_PEPPER does not match the pepper stored for version ${version}: restore the old value, or put it in PASSWORD_PEPPER_PREVIOUS and raise PASSWORD_PEPPER_VERSION`
      : `no PASSWORD_PEPPER configured for pepper version ${version}`);
    this.name = 'PepperMissingError';
  }
}

// HMAC pre-hash: binds the pepper and keeps any password length within bcrypt's 72-byte input (44 base64 chars, no NULs).
const prehash = (pepper: string, pw: string) => createHmac('sha256', pepper).update(pw, 'utf8').digest('base64');

export function pepperFor(cfg: Cfg, version: number): string {
  const p = cfg.password;
  if (p?.version === version) return p.pepper;
  if (p?.previous?.version === version) return p.previous.pepper;
  throw new PepperMissingError(version);
}

export async function hashPassword(cfg: Cfg, pw: string): Promise<{ hash: string; pepper_version: number }> {
  if (!cfg.password) throw new PepperMissingError(null);
  return { hash: await bcrypt.hash(prehash(cfg.password.pepper, pw), cfg.bcryptRounds), pepper_version: cfg.password.version };
}

export async function verifyPassword(cfg: Cfg, pw: string, row: { hash: string; pepper_version: number }): Promise<{ ok: boolean; needsRehash: boolean }> {
  const pepper = pepperFor(cfg, Number(row.pepper_version));
  const ok = await bcrypt.compare(prehash(pepper, pw), row.hash);
  const needsRehash = ok && (Number(row.pepper_version) !== cfg.password!.version || bcrypt.getRounds(row.hash) !== cfg.bcryptRounds);
  return { ok, needsRehash };
}

const dummy = new Map<number, Promise<string>>();
/** Same work as a real check, for unknown emails (no timing oracle). Always false. */
export async function verifyDummy(cfg: Cfg, pw: string): Promise<false> {
  let h = dummy.get(cfg.bcryptRounds);
  if (!h) dummy.set(cfg.bcryptRounds, (h = bcrypt.hash('not-a-real-password', cfg.bcryptRounds)));
  await bcrypt.compare(prehash(cfg.password?.pepper ?? '', pw), await h);
  return false;
}

/** null = acceptable; otherwise the message to show. */
export function checkPasswordPolicy(pw: string, email: string): string | null {
  if (pw.length < 12) return 'Password must be at least 12 characters.';
  if (pw.length > 128) return 'Password must be at most 128 characters.';
  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'That password is too common. Pick another.';
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 3 && lower.includes(local)) return 'Password must not contain your email name.';
  return null;
}
