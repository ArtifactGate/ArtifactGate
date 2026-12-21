import { describe, expect, it } from 'vitest';
import { visibleText } from '@/content/visible-text';

describe('visibleText', () => {
  it('drops comments, raw-text elements and tags; decodes entities', () => {
    expect(visibleText('<!-- a -->hello')).toBe('hello');
    expect(visibleText('<p>a<script>x</script>b<style>y</style> &amp; c</p>')).toBe('a b & c');
    expect(visibleText('a<!-- unclosed')).toBe('a');
    expect(visibleText('a<script>never closed')).toBe('a');
  });

  it('runs in linear time on unclosed openers (audit: one artifact stalled the event loop)', () => {
    for (const evil of ['<!--'.repeat(250_000), '<'.repeat(1_000_000), '<script '.repeat(100_000), '</script '.repeat(100_000)]) {
      const t = performance.now();
      visibleText(evil);
      expect(performance.now() - t).toBeLessThan(200);
    }
  });
});
