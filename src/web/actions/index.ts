/**
 * Server actions, by area. Each is a testable core `(ctx, user, formData)` plus a server function (inline 'use server')
 * that runs it through `run` (shared.ts): session, error message, revalidation. Import from '@/web/actions'.
 */
export { NONE, type ActionState } from './shared';
export * from './content';
export * from './sharing';
export * from './account';
