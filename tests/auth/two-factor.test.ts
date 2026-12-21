import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { decryptSecret } from '@/crypto';
import { createSession, getSessionUser } from '@/auth/sessions';
import { admitLogin } from '@/auth/admission';
import crypto from 'node:crypto';
import { passwordLogin, setPassword } from '@/auth/password-login';
import { base32Decode, base32Encode, hotp, stepAt, verifyTotp } from '@/auth/totp';
import {
  adminResetTwoFactor, beginTwoFactor, completeChallenge, confirmTwoFactor, disableTwoFactor, hasTwoFactor, regenerateRecoveryCodes,
  startChallenge, twoFactorStatus,
} from '@/auth/two-factor';
import { Forbidden, InvalidInput } from '@/domain/errors';
import { seed, testCtx } from '../helpers/seed';

describe('TOTP primitives', () => {
  it('match the RFC 6238 SHA-1 test vectors and RFC 4648 base32', () => {
    const secret = Buffer.from('12345678901234567890');
    for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']] as const) {
      expect(hotp(secret, Math.floor(t / 30), 8)).toBe(code);
    }
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW 6YTB OI======').toString()).toBe('foobar');
  });

  it('accepts the current step ± 1, never the same step twice', () => {
    const secret = Buffer.from('12345678901234567890');
    const now = 1_700_000_000_000;
    const step = stepAt(now);
    expect(verifyTotp(secret, hotp(secret, step), { now })).toBe(step);
    expect(verifyTotp(secret, hotp(secret, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(secret, hotp(secret, step - 2), { now })).toBeNull();
    expect(verifyTotp(secret, hotp(secret, step), { now, lastStep: step })).toBeNull(); // replay
    expect(verifyTotp(secret, '12345', { now })).toBeNull();
  });
});

describe('two-factor sign-in', () => {
  let ctx: Ctx;
  let cleanup: () => Promise<void>;
  const PW = 'correct horse battery 9';
  beforeEach(async () => {
    ({ ctx, cleanup } = await testCtx());
    const s = seed(ctx.db);
    await s.user('u');
    await s.user('root', { admin: true });
    await s.user('nopw');
    await setPassword(ctx, { userId: 'u' }, { password: PW, keepSessionId: (await getSessionUser(ctx, (await createSession(ctx, 'u')).cookieValue))!.sessionId });
  });
  afterEach(async () => cleanup());

  const currentCode = async (userId = 'u', offset = 0) => {
    const t = await ctx.db.selectFrom('totp_credentials').select('secret_enc').where('user_id', '=', userId).executeTakeFirstOrThrow();
    return hotp(Buffer.from(decryptSecret(ctx.config.appSecret, t.secret_enc, 'totp-seed'), 'base64'), stepAt(Date.now()) + offset);
  };

  it('set up → confirm (password + code) → recovery codes; the same code never works twice', async () => {
    await expect(beginTwoFactor(ctx, { userId: 'nopw' }, { password: PW })).rejects.toThrow(/No password is set yet/);
    await expect(beginTwoFactor(ctx, { userId: 'u', tokenId: 't', tokenScope: 'write' }, { password: PW })).rejects.toBeInstanceOf(Forbidden);
    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    const st = await twoFactorStatus(ctx, { userId: 'u' }, 'u@x.com');
    expect(st).toMatchObject({ enabled: false, pending: { uri: expect.stringMatching(/^otpauth:\/\/totp\/ArtifactGate/) } });
    expect(st.pending!.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await hasTwoFactor(ctx, 'u')).toBe(false); // not enforced until confirmed
    const code = await currentCode();
    await expect(confirmTwoFactor(ctx, { userId: 'u' }, { password: 'wrong password 1', code })).rejects.toThrow(/Current password is incorrect/);
    await expect(confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: '000000' === code ? '111111' : '000000' })).rejects.toBeInstanceOf(InvalidInput);
    const codes = await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code });
    expect(codes).toHaveLength(10);
    expect(codes[0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect(await hasTwoFactor(ctx, 'u')).toBe(true);
    await expect(beginTwoFactor(ctx, { userId: 'u' }, { password: PW })).rejects.toThrow(/already on/);

    // Sign-in: password still right, then the code step. The confirm code is spent.
    expect(await passwordLogin(ctx, { email: 'u@x.com', password: PW, ip: null })).toEqual({ userId: 'u' });
    const token = await startChallenge(ctx, 'u');
    await expect(completeChallenge(ctx, { token, code })).rejects.toThrow(/doesn't match/);
    expect(await completeChallenge(ctx, { token, code: codes[0].toLowerCase().replace('-', ' ') })).toEqual({ userId: 'u' }); // recovery, any case/spacing
    await expect(completeChallenge(ctx, { token, code: codes[1] })).rejects.toThrow(/expired/); // a challenge works once
    const t2 = await startChallenge(ctx, 'u');
    await expect(completeChallenge(ctx, { token: t2, code: codes[0] })).rejects.toThrow(/doesn't match/); // recovery codes are single-use
    expect((await twoFactorStatus(ctx, { userId: 'u' }, 'u@x.com')).recoveryLeft).toBe(9);
  });

  it('a challenge allows 5 tries; then the password is needed again', async () => {
    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    const codes = await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: await currentCode() });
    const token = await startChallenge(ctx, 'u');
    for (let i = 0; i < 5; i++) await expect(completeChallenge(ctx, { token, code: 'AAAAA-AAAAA' })).rejects.toThrow(/doesn't match/);
    await expect(completeChallenge(ctx, { token, code: codes[0] })).rejects.toThrow(/too many tries/);
    const t2 = await startChallenge(ctx, 'u');
    await ctx.db.updateTable('mfa_challenges').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await expect(completeChallenge(ctx, { token: t2, code: codes[1] })).rejects.toThrow(/expired/);
  });

  it('wrong codes add up across sign-ins (10 → 15-minute lock), and right passwords alone hit the password throttle', async () => {
    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    const codes = await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: await currentCode() });
    for (let round = 0; round < 2; round++) {
      const token = await startChallenge(ctx, 'u');
      for (let i = 0; i < 5; i++) await expect(completeChallenge(ctx, { token, code: 'AAAAA-AAAAA' })).rejects.toThrow();
    }
    await expect(completeChallenge(ctx, { token: await startChallenge(ctx, 'u'), code: codes[0] })).rejects.toThrow(/Too many wrong codes/);
    // Settings checks share the lock.
    await expect(disableTwoFactor(ctx, { userId: 'u' }, { password: PW, code: codes[0] })).rejects.toThrow(/Too many wrong codes/);
    await ctx.db.updateTable('totp_credentials').set({ locked_until: null }).execute();
    expect(await completeChallenge(ctx, { token: await startChallenge(ctx, 'u'), code: codes[0] })).toEqual({ userId: 'u' });

    // A correct password doesn't reset the email counter for a 2FA account: "password, wrong codes" loops stop.
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await passwordLogin(ctx, { email: 'u@x.com', password: PW, ip: null }));
    expect(results.at(-1)).toEqual({ refused: 'locked' });
  });

  it('SSO no longer auto-binds to a 2FA account; turning it on signs out other browsers; recovery codes are HMAC-stored', async () => {
    await ctx.db.updateTable('users').set({ email_verified_at: new Date().toISOString() }).where('id', '=', 'u').execute();
    const keep = (await getSessionUser(ctx, (await createSession(ctx, 'u')).cookieValue))!.sessionId;
    const other = await createSession(ctx, 'u');
    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    const codes = await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: await currentCode(), keepSessionId: keep });
    expect(await getSessionUser(ctx, other.cookieValue)).toBeNull();
    const r = await admitLogin(ctx, { idpId: 'x', claims: { iss: 'https://idp.example.com', sub: 's1', email: 'u@x.com', emailVerified: true } });
    expect(r).not.toMatchObject({ userId: 'u' });
    const stored = await ctx.db.selectFrom('totp_recovery_codes').select('code_hash').execute();
    const plain = crypto.createHash('sha256').update(codes[0].replace('-', '')).digest('hex');
    expect(stored.map((x) => x.code_hash)).not.toContain(plain);
  });

  it('new recovery codes, turning it off, and an admin reset', async () => {
    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    const old = await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: await currentCode() });
    const fresh = await regenerateRecoveryCodes(ctx, { userId: 'u' }, { password: PW, code: await currentCode('u', 1) }); // next step: the current one is spent
    expect(fresh).not.toEqual(old);
    await expect(disableTwoFactor(ctx, { userId: 'u' }, { password: PW, code: old[0] })).rejects.toThrow(/doesn't match/); // old codes are gone
    await disableTwoFactor(ctx, { userId: 'u' }, { password: PW, code: fresh[0] });
    expect(await hasTwoFactor(ctx, 'u')).toBe(false);

    await beginTwoFactor(ctx, { userId: 'u' }, { password: PW });
    await confirmTwoFactor(ctx, { userId: 'u' }, { password: PW, code: await currentCode('u', -1) });
    await expect(adminResetTwoFactor(ctx, { userId: 'u' }, 'u')).rejects.toBeInstanceOf(Forbidden);
    await adminResetTwoFactor(ctx, { userId: 'root' }, 'u');
    expect(await hasTwoFactor(ctx, 'u')).toBe(false);
    const actions = (await ctx.db.selectFrom('audit_events').select('action').where('action', 'like', 'password.2fa.%').execute()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['password.2fa.enabled', 'password.2fa.recovery_regenerated', 'password.2fa.disabled', 'password.2fa.reset_by_admin']));
  });
});
