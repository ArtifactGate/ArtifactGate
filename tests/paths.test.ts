import { describe, expect, it } from 'vitest';
import { contentTypeFor, foldPath, normalizeFilePath, pickPath } from '@/domain/paths';
import { InvalidInput } from '@/domain/errors';

describe('normalizeFilePath', () => {
  it.each(['index.html', 'assets/app.js', 'docs/readme.md', 'fonts/a.woff2'])('accepts %s', (p) => {
    expect(normalizeFilePath(p)).toBe(p);
  });

  it('stores one spelling: lower case, Unicode NFC', () => {
    expect(normalizeFilePath('img/Logo.PNG')).toBe('img/logo.png');
    expect(normalizeFilePath('Docs/Caf\u0065\u0301.md')).toBe('docs/caf\u00e9.md'); // decomposed é → composed
    expect(normalizeFilePath('Report.XLSX', { anyExtension: true })).toBe('report.xlsx');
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

describe('pickPath', () => {
  it('exact first (old versions may hold capitals), else equal after folding, else nothing', () => {
    expect(pickPath(['Data.json', 'data.json'], 'Data.json')).toBe('Data.json');
    expect(pickPath(['img/Logo.PNG'], 'img/logo.png')).toBe('img/Logo.PNG');
    expect(pickPath(['img/logo.png'], 'IMG/Logo.png')).toBe('img/logo.png');
    expect(pickPath(['caf\u00e9.md'], 'CAF\u0065\u0301.md')).toBe('caf\u00e9.md');
    expect(pickPath(['a.md'], 'b.md')).toBeUndefined();
    expect(foldPath('ÄB.md')).toBe('äb.md');
  });
});
