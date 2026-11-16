import { InvalidInput } from './errors';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', md: 'text/markdown; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8',
};

const ext = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
export const isTextPath = (p: string) => /^(html|htm|md|css|js|json|svg|txt)$/.test(ext(p));

/** Validates an artifact-relative file path. Returns it unchanged or throws InvalidInput. */
export function normalizeFilePath(p: string): string {
  const bad = (why: string) => new InvalidInput(`invalid file path ${JSON.stringify(p.slice(0, 80))}: ${why}`, 'path');
  if (!p) throw bad('empty');
  if (p.length > 255) throw bad('longer than 255 characters');
  if (/[\u0000-\u001f\u007f\\:]/.test(p)) throw bad('control character, backslash, or colon');
  if (p.startsWith('/')) throw bad('absolute');
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') throw bad('empty, "." or ".." segment');
  }
  if (!p.includes('.') || !(ext(p) in TYPES)) throw bad(`extension not allowed (${Object.keys(TYPES).join(', ')})`);
  return p;
}

export const contentTypeFor = (p: string): string => TYPES[ext(p)] ?? 'application/octet-stream';
