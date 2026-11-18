import nodemailer from 'nodemailer';
import type { Ctx } from '@/domain/ctx';

export type MailMessage = { from: string; to: string; subject: string; text: string };
export type MailTransport = { sendMail(m: MailMessage): Promise<unknown> };

const transports = new Map<string, MailTransport>();

/** Sends through SMTP_URL. false = not configured or the send failed (logged) — callers then show the link instead. */
export async function sendMail(ctx: Ctx, m: { to: string; subject: string; text: string }): Promise<boolean> {
  const cfg = ctx.config.mail;
  if (!cfg) return false;
  let t = ctx.mailer ?? transports.get(cfg.url);
  if (!t) transports.set(cfg.url, (t = nodemailer.createTransport(cfg.url)));
  try {
    await t.sendMail({ from: cfg.from, ...m });
    return true;
  } catch (e) {
    ctx.log.error({ to: JSON.stringify(m.to), err: (e as Error).message }, 'sending email failed');
    return false;
  }
}
