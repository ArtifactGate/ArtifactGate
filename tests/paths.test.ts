import { describe, expect, it } from 'vitest';
import { contentTypeFor, normalizeFilePath } from '@/domain/paths';
import { InvalidInput } from '@/domain/errors';

describe('normalizeFilePath', () => {
  it.each(['index.html', 'assets/app.js', 'docs/readme.md', 'img/Logo.PNG', 'fonts/a.woff2'])('accepts %s', (p) => {
    expect(normalizeFilePath(p)).toBe(p);
  });

  it.each([
    ['', 'empty'], ['../a.html', 'dotdot'], ['a/../../b.html', 'nested dotdot'], ['/a.html', 'absolute'],
    ['a\\b.html', 'backslash'], ['a//b.html', 'empty segment'], ['./a.html', 'dot segment'], ['a.exe', 'bad ext'],
    ['a\u0000.html', 'NUL'], ['a\n.html', 'newline'], [`${'a'.repeat(252)}.html`, '256 chars'], ['noext', 'no extension'],
    ['dir/', 'trailing slash'], ['C:/a.html', 'drive letter'],
  ])('rejects %j (%s)', (p) => {
    expect(() => normalizeFilePath(p)).toThrow(InvalidInput);
  });
});

describe('contentTypeFor', () => {
  it('maps known types', () => {
    expect(contentTypeFor('index.html')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('a.md')).toBe('text/markdown; charset=utf-8');
    expect(contentTypeFor('x.svg')).toBe('image/svg+xml');
    expect(contentTypeFor('x.JPG')).toBe('image/jpeg');
  });
});
