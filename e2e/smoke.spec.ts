import crypto from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * End-to-end smoke: an agent publishes over MCP, a person signs in through OIDC, views the artifact in its sandboxed
 * content frame, comments, and follows a link to a sibling artifact; the agent reads the comment back.
 */
/** Unique per run: titles become slugs, and a rerun on the same server must not collide with the last one. */
const run = Date.now().toString(36);
const state = () => JSON.parse(fs.readFileSync(path.join(process.cwd(), 'e2e', '.state.json'), 'utf8')) as { appUrl: string; token: string; mfa: { email: string; password: string; seed: string } };

async function mcp(tool: string, args: Record<string, unknown>) {
  const { appUrl, token } = state();
  const res = await fetch(`${appUrl}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  const msg = await res.json();
  if (msg.error || msg.result?.isError) throw new Error(JSON.stringify(msg));
  return JSON.parse(msg.result.content[0].text);
}

async function signIn(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole('link', { name: 'Continue with Stub' }).click(); // the stub provider approves at once
  await expect(page).not.toHaveURL(/\/login/);
}

test('publish over MCP → sign in → view in the sandbox → comment → follow a link', async ({ page }) => {
  const sibling = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Second page ${run}`, kind: 'markdown', content: '# Second page\n\nYou followed the link.' });
  const slug = new URL(sibling.url).pathname.split('/').at(-1);
  const first = await mcp('publish_artifact', {
    entity: 'acme', project: 'demo', title: `Smoke plan ${run}`, kind: 'html',
    content: `<h1>Smoke plan</h1><p>Ship the smoke test on Friday.</p><p><a href="${slug}.md">Go to the second page</a></p>`,
  });

  await signIn(page);
  await page.goto(first.url);
  await expect(page.getByRole('heading', { name: `Smoke plan ${run}` })).toBeVisible();

  // The artifact runs in its own origin (v-<version>.content.localhost) inside a sandboxed frame.
  const frameEl = page.locator('iframe').first();
  await expect(frameEl).toHaveAttribute('sandbox', /allow-scripts/);
  expect(await frameEl.getAttribute('src')).toMatch(/^http:\/\/v-[^.]+\.content\.localhost:3100\/t\//);
  const frame = page.frameLocator('iframe').first();
  await expect(frame.getByText('Ship the smoke test on Friday.')).toBeVisible();

  // A whole-page comment, read back by the agent.
  await page.getByRole('button', { name: /Comments/ }).first().click();
  await page.getByRole('textbox', { name: 'New comment' }).fill('Friday is a holiday, move it to Thursday.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByText('Friday is a holiday, move it to Thursday.')).toBeVisible();
  const threads = await mcp('list_comments', { artifact_id: first.artifact_id });
  expect(threads.map((t: { body: string }) => t.body)).toContain('Friday is a holiday, move it to Thursday.');

  // A relative link to a sibling artifact in the same project opens it in the viewer.
  await frame.getByRole('link', { name: 'Go to the second page' }).click();
  await expect(page).toHaveURL(new RegExp(`${new URL(sibling.url).pathname}(\\?v=\\d+)?$`)); // pinned to the version it opened
  await expect(page.frameLocator('iframe').first().getByText('You followed the link.')).toBeVisible();
});

test('public link: allowed in entity settings, created in the Share dialog, opened without signing in', async ({ page, browser }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Public report ${run}`, kind: 'html', files: [
    { path: 'index.html', content: '<h1>Report</h1><p id="n">loading</p><script>fetch("data.json").then((r) => r.json()).then((d) => { document.getElementById("n").textContent = `Total: ${d.total}`; })</script>', encoding: 'utf8' },
    { path: 'data.json', content: '{"total":42}', encoding: 'utf8' },
  ] });
  await signIn(page);
  await page.goto('/e/acme/settings');
  const allow = page.getByLabel(/Allow public links/);
  if (!(await allow.isChecked())) await allow.check();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();

  await page.goto(`${new URL(art.url).pathname}/share`);
  await page.getByRole('button', { name: 'Create public link' }).click();
  const link = await page.getByLabel(/Public link/).locator('code').textContent();
  expect(link).toMatch(/\/pub\/agp_/);

  // A visitor with no session: the title and the latest version, with its own data file loaded by the page's script.
  const visitor = await browser.newContext();
  const anon = await visitor.newPage();
  await anon.goto(link!);
  await expect(anon.getByRole('heading', { name: `Public report ${run}` })).toBeVisible();
  await expect(anon.frameLocator('iframe').first().getByText('Total: 42')).toBeVisible();
  await expect(anon.getByRole('button', { name: /Comments/ })).toHaveCount(0);
  await visitor.close();
});

test('views: opening the artifact counts; the Views page shows totals, the chart (hover) and who viewed', async ({ page }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Viewed ${run}`, kind: 'markdown', content: '# Viewed\n\nRead me.' });
  await signIn(page);
  for (let i = 0; i < 3; i++) {
    await page.goto(art.url);
    await expect(page.frameLocator('iframe').first().getByText('Read me.')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Show toolbar' }).click();
  await page.getByRole('link', { name: 'Views' }).click();
  await expect(page.getByRole('heading', { name: 'Views', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /e2e@example\.com/ })).toBeVisible();
  const today = page.getByRole('button', { name: /: 3 views, 1 person$/ });
  await today.hover();
  await expect(page.getByRole('status').filter({ hasText: '3 views' })).toBeVisible();
  await page.screenshot({ path: 'test-results/views-light.png', fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await today.hover();
  await page.screenshot({ path: 'test-results/views-dark.png', fullPage: true });
});

test('viewer toolbar: one line on a laptop, no Download, Comments and Present float at the artifact\'s top right', async ({ page }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Toolbar ${run}`, kind: 'markdown', content: '# Toolbar\n\nBody.', tags: ['monthly', 'product-okr'] });
  await mcp('update_artifact', { artifact_id: art.artifact_id, content: '# Toolbar\n\nBody two.', message: 'Move each definition next to its chart' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto(art.url);
  await page.getByRole('button', { name: 'Show toolbar' }).click();
  const bar = page.locator('#viewer-toolbar');
  await expect(bar.getByRole('link', { name: 'Diff' })).toBeVisible();
  expect((await bar.boundingBox())!.height).toBeLessThan(56); // one row of sm buttons + padding
  await expect(page.getByRole('link', { name: /Download/ })).toHaveCount(0);
  await expect(bar.getByRole('button', { name: /Comments|Present/ })).toHaveCount(0);

  const frame = (await page.locator('iframe').first().boundingBox())!;
  for (const name of [/Comments/, /Present/]) {
    const b = (await page.getByRole('button', { name }).boundingBox())!;
    expect(b.y - frame.y).toBeLessThan(24); // over the frame's top edge…
    expect(frame.x + frame.width - (b.x + b.width)).toBeLessThan(160); // …at its right end
  }
  await page.screenshot({ path: 'test-results/toolbar-1280.png' });
  await page.setViewportSize({ width: 1600, height: 800 });
  await page.screenshot({ path: 'test-results/toolbar-1600.png' });
  await page.getByRole('button', { name: 'Hide toolbar' }).click();
  await page.screenshot({ path: 'test-results/toolbar-collapsed.png' });
});

test('tokens: Rotate shows the new token in a dialog, and the new one works while the old one doesn\'t', async ({ page }) => {
  const callAs = async (token: string) => (await fetch(`${state().appUrl}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_entities', arguments: {} } }),
  })).status;
  await signIn(page);
  await page.goto('/settings/tokens');
  const name = `rotate ${run}`;
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create token' }).click();
  const first = (await page.getByLabel('Token', { exact: true }).locator('code').textContent())!;
  expect(first).toMatch(/^ag_/);

  await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Rotate' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Rotate' }).click();
  const dialog = page.getByRole('dialog', { name: `New token for “${name}”` });
  await expect(dialog).toBeVisible();
  const rotated = (await dialog.getByRole('status', { name: 'New token' }).locator('code').textContent())!;
  expect(rotated).toMatch(/^ag_/);
  expect(rotated).not.toBe(first);
  expect(await callAs(rotated)).toBe(200);
  expect(await callAs(first)).toBe(401);
  // Behind the dialog the page refreshes (the old token's row then reads "revoked"): the dialog must survive that.
  // The modal hides the page from the accessibility tree, hence includeHidden.
  await expect(page.getByRole('row', { name: new RegExp(name), includeHidden: true }).filter({ hasText: 'revoked' })).toHaveCount(1);
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: 'test-results/token-rotated.png' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('row', { name: new RegExp(name) }).filter({ hasText: 'revoked' })).toHaveCount(1);
});

test('phone width (375 px): main pages fit without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Phone check ${run}`, kind: 'markdown', content: '# Phone check\n\nSome text.' });
  await signIn(page);
  for (const url of ['/', '/e/acme', '/e/acme/p/demo', new URL(art.url).pathname, '/settings/tokens']) {
    await page.goto(url);
    await expect(page.locator('h1').first()).toBeVisible(); // rendered (no networkidle: panels poll, links prefetch)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${url} is ${overflow}px wider than the screen`).toBeLessThanOrEqual(0);
    // Cards and the toolbar clip, so the page width alone misses controls pushed off-screen.
    const scrolling = await page.locator('[data-slot=table-container]').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).length);
    expect(scrolling, `${url} has a table that scrolls sideways`).toBe(0);
  }
  await page.goto('/e/acme');
  await expect(page.getByRole('button', { name: 'Create' })).toBeInViewport({ ratio: 1 });
  await page.goto(new URL(art.url).pathname);
  await page.getByRole('button', { name: 'Show toolbar' }).click();
  await expect(page.getByRole('button', { name: 'Manage' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Hide toolbar' })).toBeInViewport({ ratio: 1 });
});

test('?page= opens a page of a multi-page artifact; the menu shows page titles and the address follows', async ({ page }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Guide ${run}`, kind: 'markdown', files: [
    { path: 'index.md', content: '# Welcome\n\nStart here.', encoding: 'utf8' },
    { path: 'setup.md', content: '# Setting up\n\nInstall it.', encoding: 'utf8' },
  ] });
  await signIn(page);
  await page.goto(`${art.url}?page=setup.md`);
  await expect(page.frameLocator('iframe').first().getByText('Install it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Setting up' })).toBeVisible(); // label from the heading, not "setup"
  await page.getByRole('button', { name: 'Welcome' }).click();
  await expect(page.frameLocator('iframe').first().getByText('Start here.')).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]page=/); // back at the entry: no ?page
  await page.getByRole('button', { name: 'Setting up' }).click();
  await expect(page).toHaveURL(/[?&]page=setup\.md/);
  // A server action (posting a comment refreshes the page) must not put the old address back.
  await page.getByRole('button', { name: /Comments/ }).first().click();
  await page.getByRole('textbox', { name: 'New comment' }).fill('Looks right.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByText('Looks right.')).toBeVisible();
  await expect(page).toHaveURL(/[?&]page=setup\.md/);
});

test('theme: the account menu switches light/dark, remembered across reloads', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await bg();
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const dark = await bg();
  expect(dark).not.toBe(light);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); // before any click: no flash back to light
  expect(await bg()).toBe(dark);
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await bg()).toBe(light);
  expect(errors).toEqual([]); // e.g. React complaining about the theme script or a hydration mismatch
});

test('two-factor: password, then a code from the app, then signed in', async ({ page }) => {
  const { mfa } = state();
  const crypto = await import('node:crypto');
  const code = () => { // RFC 6238, same as the server (the seed comes from the e2e server's state file)
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const h = crypto.createHmac('sha1', Buffer.from(mfa.seed, 'base64')).update(msg).digest();
    const o = h[h.length - 1] & 15;
    return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
  };
  await page.goto('/login');
  await page.getByLabel('Email').fill(mfa.email);
  await page.getByLabel('Password').fill(mfa.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login\/2fa/);
  await page.goto('/'); // no session yet: back to sign-in
  await expect(page).toHaveURL(/\/login/);
  await page.goBack();
  await page.getByLabel('Code').fill('000000' === code() ? '111111' : '000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('form').getByRole('alert')).toContainText("doesn't match");
  await page.getByLabel('Code').fill(code());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole('button', { name: /Account menu \(mfa@example.com\)/ })).toBeVisible();
});

test('staged upload over raw HTTP PUT → commit → the diff page shows what changed', async ({ page }) => {
  const { appUrl, token } = state();
  const first = await mcp('publish_artifact', { entity: 'acme', title: `Staged ${run}`, kind: 'markdown', content: '# Plan\n\nShip on Friday.\n' });
  const body = Buffer.from('# Plan\n\nShip on Thursday.\n');
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const begin = await mcp('begin_upload', { artifact_id: first.artifact_id, files: [{ path: 'index.md', sha256, size: body.length }] });
  expect(begin.missing.map((m: { sha256: string }) => m.sha256)).toEqual([sha256]);
  const put = await fetch(begin.upload_url.replace('{sha256}', sha256), { method: 'PUT', body, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' } });
  expect(put.status).toBe(200);
  const done = await mcp('commit_upload', { upload_id: begin.upload_id });
  expect(done.version).toBe(2);
  expect(new URL(begin.upload_url).origin).toBe(appUrl);

  await signIn(page);
  await page.goto(`${new URL(first.url).pathname}/diff?from=1&to=2&view=unified`);
  await expect(page.getByText('Ship on Friday.')).toBeVisible();
  await expect(page.getByText('Ship on Thursday.')).toBeVisible();
});

/** Opens the comments panel unless it already is (its open state can survive a reload). */
async function openComments(page: Page) {
  const box = page.getByRole('textbox', { name: 'New comment' });
  await page.getByRole('button', { name: /Comments/ }).first().waitFor();
  if (!(await box.isVisible())) await page.getByRole('button', { name: /Comments/ }).first().click();
  await expect(box).toBeVisible();
}

test('feedback dispatch: queued from the comments panel → claimed by an agent → done clears it', async ({ page }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', title: `Dispatch ${run}`, kind: 'html', content: '<h1>Dispatch</h1>' });
  await signIn(page);
  await page.goto(art.url);
  await openComments(page);
  await page.getByRole('textbox', { name: 'New comment' }).fill('Please make the heading bigger.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByRole('button', { name: /^Send to agent: thread by / }).click();
  await page.getByRole('button', { name: 'Send to agent', exact: true }).click();
  await expect(page.getByText('Queued for agent')).toBeVisible();

  const claim = await mcp('claim_dispatch', { artifact_id: art.artifact_id, lease_seconds: 120 });
  expect(claim.claimed).toBe(true);
  expect(claim.threads.map((t: { body: string }) => t.body)).toContain('Please make the heading bigger.');
  await page.reload();
  await openComments(page);
  await expect(page.getByText('Claimed by agent')).toBeVisible();

  await mcp('complete_dispatch', { dispatch_id: claim.dispatch.dispatch_id, summary: 'Heading is bigger now.' });
  await page.reload();
  await openComments(page);
  await expect(page.getByText('Please make the heading bigger.')).toBeVisible();
  await expect(page.getByText(/Claimed by agent|Queued for agent/)).toHaveCount(0);
});

test('MCP sign-in (OAuth): the consent page names the app; Connect hands the app a code that buys a working token', async ({ page }) => {
  const { appUrl } = state();
  const redirect = 'http://127.0.0.1:61999/callback';
  const client = await (await fetch(`${appUrl}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: `E2E Agent ${run}`, redirect_uris: [redirect] }),
  })).json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st', resource: `${appUrl}/mcp` });

  let callback: URL | undefined;
  await page.route(`${redirect}**`, async (route) => { callback = new URL(route.request().url()); await route.fulfill({ body: 'ok' }); });
  await signIn(page);
  await page.goto(`/oauth/authorize?${q}`);
  await expect(page.getByText(`Connect “E2E Agent ${run}”?`)).toBeVisible();
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect.poll(() => callback?.searchParams.get('state')).toBe('st');

  const tokenRes = await fetch(`${appUrl}/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: callback!.searchParams.get('code')!, code_verifier: verifier, client_id: client.client_id, redirect_uri: redirect }).toString(),
  });
  const { access_token: access } = await tokenRes.json();
  expect(access).toMatch(/^ag_/);
  const call = await fetch(`${appUrl}/mcp`, {
    method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_entities', arguments: {} } }),
  });
  expect(call.status).toBe(200);
});


test('SSO link: spinner + "Redirecting to…" after the click, other links ignore clicks', async ({ page }) => {
  // Abort the hop to the provider: the browser stays on /login (a pending navigation would block every locator).
  await page.route('**/auth/login/**', (route) => route.abort('aborted'));
  await page.goto('/login', { waitUntil: 'networkidle' }); // hydrated: a click before that is a plain link (no busy state)
  await page.getByRole('link', { name: 'Continue with Stub' }).click();
  const busy = page.getByRole('link', { name: 'Redirecting to Stub…' });
  await expect(busy).toHaveAttribute('aria-busy', 'true');
  await expect(busy).toHaveAttribute('aria-disabled', 'true');
});

test('watermark: entity setting tiles the viewer name over the artifact, also in Present; off again afterwards', async ({ page }) => {
  const art = await mcp('publish_artifact', { entity: 'acme', project: 'demo', title: `Watermarked ${run}`, kind: 'html', files: [{ path: 'index.html', content: '<h1>Secret plan</h1>', encoding: 'utf8' }] });
  await signIn(page);
  const setWatermark = async (on: boolean) => {
    await page.goto('/e/acme/settings');
    const box = page.getByLabel(/Watermark artifacts/);
    if ((await box.isChecked()) !== on) await box.click();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings saved.')).toBeVisible();
  };
  await setWatermark(true);
  try {
    await page.goto(new URL(art.url).pathname);
    const mark = page.getByTestId('watermark');
    await expect(mark).toBeVisible();
    const bg = decodeURIComponent(await mark.evaluate((el) => getComputedStyle(el).backgroundImage));
    expect(bg).toMatch(/@[^ <]+<\/tspan><tspan[^>]*>\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/); // email, then the minute on the next row
    expect(await mark.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
    await expect(page.frameLocator('#artifact-frame').getByRole('heading', { name: 'Secret plan' })).toBeVisible();
    await page.screenshot({ path: 'test-results/watermark.png' });

    // What someone would try in developer tools: delete it, hide it, restyle it. It comes back each time.
    await mark.evaluate((el) => el.remove());
    await expect(mark).toBeVisible();
    await mark.evaluate((el) => { (el as HTMLElement).style.setProperty('display', 'none', 'important'); });
    await expect(mark).toBeVisible();
    await page.addStyleTag({ content: '[data-testid="watermark"]{opacity:0!important;visibility:hidden!important}' });
    expect(await mark.evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).visibility].join())).toBe('1,visible');
    // The page's own layer inside the artifact frame does the same.
    const inner = page.frameLocator('#artifact-frame').locator('html > div[aria-hidden="true"]');
    await expect(inner).toHaveCount(1);
    expect(decodeURIComponent(await inner.evaluate((el) => getComputedStyle(el).backgroundImage))).toContain('@example.com');
    await inner.evaluate((el) => el.remove());
    await expect(inner).toHaveCount(1);
    await inner.evaluate((el) => el.setAttribute('style', 'display:none'));
    await expect.poll(() => inner.evaluate((el) => getComputedStyle(el).display)).toBe('block');
    await page.getByRole('button', { name: 'Present' }).click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement?.querySelector('[data-testid="watermark"]'))).toBe(true);
    await page.keyboard.press('Escape');
  } finally {
    await setWatermark(false);
  }
  await page.goto(new URL(art.url).pathname);
  await expect(page.getByTestId('watermark')).toHaveCount(0);
});

test('folders: an agent publishes into a subfolder, a person browses down to it and makes a folder', async ({ page }) => {
  const art = await mcp('publish_artifact', {
    entity: 'acme', project: 'demo', folder: `Reports ${run}/Q4 ${run}`, title: `Quarter close ${run}`, kind: 'markdown', content: '# Quarter close\n\nAll numbers are in.',
  });
  expect(art.folder).toMatch(new RegExp(`^reports-${run}/q4-${run}$`));

  await signIn(page);
  await page.goto('/e/acme/p/demo');
  await page.getByRole('link', { name: `Reports ${run}`, exact: true }).click();
  await expect(page.getByRole('heading', { name: `Reports ${run}` })).toBeVisible();
  await page.getByRole('link', { name: `Q4 ${run}`, exact: true }).click();
  await expect(page.getByRole('heading', { name: `Q4 ${run}` })).toBeVisible();
  // The breadcrumb walks back up through the parent folder and the project.
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: `Reports ${run}` })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'demo' })).toBeVisible();

  await page.getByRole('link', { name: `Quarter close ${run}` }).click();
  await expect(page).toHaveURL(new RegExp(`${new URL(art.url).pathname}(\\?v=\\d+)?$`));
  await expect(page.frameLocator('iframe').first().getByText('All numbers are in.')).toBeVisible();

  // A person makes a folder at the project root; the agent sees it.
  await page.goto('/e/acme/p/demo');
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByLabel('Folder name').fill(`Drafts ${run}`);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText(`Folder “Drafts ${run}” created.`)).toBeVisible();
  await expect(page.getByRole('link', { name: `Drafts ${run}`, exact: true })).toBeVisible();
  const folders = await mcp('list_folders', { entity: 'acme', project: 'demo' });
  expect(JSON.stringify(folders)).toContain(`Drafts ${run}`);
});
