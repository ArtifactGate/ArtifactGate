import { describe, expect, it } from 'vitest';
import { mermaidAsset } from '@/content/vendor';
import { GET } from '@/app/vendor/mermaid.js/route';

describe('/vendor/mermaid.js', () => {
  it('serves the bundled mermaid script, cached forever when the version matches', async () => {
    const { hash } = await mermaidAsset();
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    const res = await GET(new Request(`http://localhost:3000/vendor/mermaid.js?v=${hash}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.text()).toContain('globalThis["mermaid"]');
  });

  it('caches briefly for a stale or missing version', async () => {
    const res = await GET(new Request('http://localhost:3000/vendor/mermaid.js?v=old'));
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
  });
});
