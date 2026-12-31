/**
 * Google tag (GA4 + Google Ads lead conversion) and Meta pixel, end to end in
 * a real browser against the built site:
 *
 *   - settings empty: no tag script is requested and nothing is defined
 *   - settings set: gtag.js and fbevents.js are requested, GA4 and Ads are configured
 *   - a visitor who rejected cookies gets no tags even with settings set
 *   - the lead events (GA4 generate_lead, Ads conversion, Meta Lead) fire only
 *     after /api/lead answers ok, once, and never on page load or a failed send
 *
 * Fully local and offline. Every request that leaves 127.0.0.1 is recorded and
 * aborted, /api/lead is answered inside the browser (api/lead.js never runs and
 * nothing reaches any webhook), and the IDs below are made-up test values.
 *
 * Playwright is not a dependency of this repo (it would put a browser download
 * in the Vercel build); install it globally. Without it these tests skip.
 *
 *   npm run build && npm run test:tracking
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const FAKE = {
  metaPixel: '000000000000001',
  tiktokPixel: '',
  ga4: 'G-TEST000001',
  gads: 'AW-000000001',
  gadsLeadLabel: 'TestLeadLabel',
  mapsKey: '',
};
const EMPTY = { metaPixel: '', tiktokPixel: '', ga4: '', gads: '', gadsLeadLabel: '', mapsKey: '' };

let pw = null;
try {
  pw = await import('playwright');
} catch {
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    pw = createRequire(join(root, '/'))('playwright');
  } catch {
    pw = null;
  }
}
const built = existsSync('dist/index.html') && existsSync('dist/thank-you/index.html');
const skip = !pw ? 'Playwright is not installed globally' : !built ? 'run npm run build first' : false;

let server;
let browser;
const PORT = 4381;
const BASE = `http://127.0.0.1:${PORT}`;

test.before(async () => {
  if (skip) return;
  const { startServer } = await import('../scripts/serve-local.mjs');
  server = await startServer(PORT);
  browser = await pw.chromium.launch(process.env.CHROME_EXE ? { executablePath: process.env.CHROME_EXE } : {});
});
test.after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * A phone-sized page. `cfg` replaces the settings the build baked in (exactly
 * what Site.astro writes when the env vars are set), `consent` pre-stores a
 * cookie choice, `lead` is how /api/lead answers.
 */
async function open({ cfg = null, consent = null, lead = { status: 200, body: { ok: true } } } = {}) {
  const ctx = await browser.newContext({ ...pw.devices['iPhone 13'], reducedMotion: 'reduce' });
  if (consent) {
    await ctx.addInitScript((c) => localStorage.setItem('killua_consent_v1', JSON.stringify(c)), consent);
  }
  const outside = [];
  const leadPosts = [];
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (!url.startsWith(BASE)) {
      outside.push(url);
      return route.abort();
    }
    if (new URL(url).pathname === '/api/lead') {
      leadPosts.push(req.postDataJSON());
      return route.fulfill({ status: lead.status, contentType: 'application/json', body: JSON.stringify(lead.body) });
    }
    if (cfg && req.resourceType() === 'document') {
      const res = await route.fetch();
      const html = await res.text();
      const block = /window\.__killuaCfg=\{[^<]*?\};/;
      if (!block.test(html)) return route.fulfill({ status: 500, body: `no settings block in ${url}` });
      return route.fulfill({ response: res, body: html.replace(block, `window.__killuaCfg=${JSON.stringify(cfg)};`) });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, page, outside, leadPosts, errors };
}

/** Everything the tags were asked to do, as plain arrays. */
async function calls(page) {
  return page.evaluate(() => {
    const w = window;
    const plain = (a) => JSON.parse(JSON.stringify(Array.from(a)));
    return {
      gtagDefined: typeof w.gtag === 'function',
      fbqDefined: typeof w.fbq === 'function',
      dataLayer: (w.dataLayer || []).map(plain),
      fbq: w.fbq?.queue ? w.fbq.queue.map(plain) : [],
    };
  });
}

const leadEvents = (c) => ({
  generateLead: c.dataLayer.filter((a) => a[0] === 'event' && a[1] === 'generate_lead'),
  adsConversion: c.dataLayer.filter((a) => a[0] === 'event' && a[1] === 'conversion'),
  metaLead: c.fbq.filter((a) => a[0] === 'track' && a[1] === 'Lead'),
});

function assertNoLeadEvents(c, where) {
  const e = leadEvents(c);
  assert.equal(e.generateLead.length, 0, `${where}: GA4 generate_lead fired`);
  assert.equal(e.adsConversion.length, 0, `${where}: Google Ads conversion fired`);
  assert.equal(e.metaLead.length, 0, `${where}: Meta Lead fired`);
}

/** The /go/solar-savings quiz: bill, homeowner, address, contact. */
async function fillAndSend(page) {
  const step = (name) => page.locator(`form[data-lead-form] [data-step="${name}"]:visible`);
  const pick = (name, text) => step(name).locator('label.choice', { hasText: text }).first().click();
  await pick('bill', '$150 to $250');
  await pick('homeowner', 'Yes');
  const a = step('address');
  await a.getByLabel('Street address').fill('123 Test St');
  await a.getByLabel('City').fill('Fresno');
  await a.getByLabel('ZIP').fill('93727');
  await a.getByRole('button', { name: /Next/ }).click();
  const c = step('contact');
  await c.getByLabel('First name').fill('TEST');
  await c.getByLabel('Last name').fill('Tracking');
  await c.getByLabel('Mobile phone').fill('5595550123');
  await c.getByLabel('Email').fill('tracking-test@example.com');
  await c.locator('input[name=consent_calls_texts]').check();
  await c.getByRole('button', { name: /Get my estimate/ }).click();
}

const tagRequests = (outside) => ({
  gtag: outside.filter((u) => u.startsWith('https://www.googletagmanager.com/gtag/js')),
  meta: outside.filter((u) => u.startsWith('https://connect.facebook.net/')),
});

test('settings empty: no Google tag and no Meta pixel load', { skip }, async () => {
  const { ctx, page, outside, errors } = await open({ cfg: EMPTY });
  for (const path of ['/', '/go/solar-savings/', '/thank-you/']) {
    await page.goto(BASE + path, { waitUntil: 'networkidle' });
    const c = await calls(page);
    assert.equal(c.gtagDefined, false, `${path}: gtag defined with no settings`);
    assert.equal(c.fbqDefined, false, `${path}: fbq defined with no settings`);
    assert.equal(c.dataLayer.length, 0, `${path}: dataLayer used with no settings`);
  }
  const t = tagRequests(outside);
  assert.deepEqual(t, { gtag: [], meta: [] }, 'a tag script was requested with every setting empty');
  assert.deepEqual(errors, [], 'page errors with settings empty');
  await ctx.close();
});

test('the build with no settings ships empty IDs', { skip }, async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile('dist/index.html', 'utf8');
  const m = html.match(/window\.__killuaCfg=(\{[^<]*?\});/);
  assert.ok(m, 'settings block missing from the home page');
  // Only meaningful when the build ran without the tag settings (CI, local).
  const envSet = ['PUBLIC_GA4_ID', 'PUBLIC_GOOGLE_ADS_ID', 'PUBLIC_GOOGLE_ADS_LEAD_LABEL', 'PUBLIC_META_PIXEL_ID'].some(
    (k) => (process.env[k] || '').trim()
  );
  if (envSet) return;
  const cfg = JSON.parse(m[1]);
  for (const k of ['ga4', 'gads', 'gadsLeadLabel', 'metaPixel']) assert.equal(cfg[k], '', `${k} is not empty`);
  // Tags are only ever injected by consent.ts at runtime, never as static markup.
  assert.ok(!/<script[^>]+src="https:\/\/(www\.googletagmanager\.com|connect\.facebook\.net)/.test(html));
});

test('settings set: gtag.js with GA4 and Ads config, Meta pixel init, no lead events on load', { skip }, async () => {
  const { ctx, page, outside, errors } = await open({ cfg: FAKE });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const c = await calls(page);
  const t = tagRequests(outside);
  assert.equal(t.gtag.length, 1, 'gtag.js should be requested once');
  assert.match(t.gtag[0], /[?&]id=G-TEST000001/);
  assert.equal(t.meta.length, 1, 'fbevents.js should be requested once');
  assert.match(t.meta[0], /fbevents\.js$/);
  const configs = c.dataLayer.filter((a) => a[0] === 'config').map((a) => a[1]);
  assert.deepEqual(configs.sort(), ['AW-000000001', 'G-TEST000001']);
  assert.ok(c.dataLayer.some((a) => a[0] === 'consent' && a[1] === 'default'), 'Consent Mode default missing');
  assert.ok(c.fbq.some((a) => a[0] === 'init' && a[1] === FAKE.metaPixel), 'Meta pixel init missing');
  assert.ok(c.fbq.some((a) => a[0] === 'track' && a[1] === 'PageView'), 'Meta PageView missing');
  assertNoLeadEvents(c, 'home page load');

  // Landing on the thank-you page directly is not a lead.
  await page.goto(`${BASE}/thank-you/?service=solar_installation`, { waitUntil: 'networkidle' });
  assertNoLeadEvents(await calls(page), 'thank-you page opened directly');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('settings set, visitor rejected cookies: nothing loads', { skip }, async () => {
  const { ctx, page, outside } = await open({
    cfg: FAKE,
    consent: { v: 1, analytics: false, ads: false, ts: 'test' },
  });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const c = await calls(page);
  assert.deepEqual(tagRequests(outside), { gtag: [], meta: [] });
  assert.equal(c.fbqDefined, false);
  await ctx.close();
});

test('settings set, analytics only: GA4 loads, Ads and Meta stay off', { skip }, async () => {
  const { ctx, page, outside } = await open({
    cfg: FAKE,
    consent: { v: 1, analytics: true, ads: false, ts: 'test' },
  });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const c = await calls(page);
  const t = tagRequests(outside);
  assert.equal(t.meta.length, 0, 'Meta pixel loaded without advertising consent');
  assert.equal(t.gtag.length, 1);
  assert.deepEqual(c.dataLayer.filter((a) => a[0] === 'config').map((a) => a[1]), ['G-TEST000001']);
  await ctx.close();
});

test('failed submit: no lead events, no conversion queued', { skip }, async () => {
  const { ctx, page, leadPosts, errors } = await open({ cfg: FAKE, lead: { status: 502, body: { ok: false, error: 'test' } } });
  await page.goto(`${BASE}/go/solar-savings/`, { waitUntil: 'networkidle' });
  await fillAndSend(page);
  await page.locator('form[data-lead-form] [data-error]').waitFor({ state: 'visible' });
  assert.equal(leadPosts.length, 1);
  assert.match(page.url(), /\/go\/solar-savings\/$/);
  assertNoLeadEvents(await calls(page), 'failed submit');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('killua_last_lead')), null);
  await ctx.close();
  assert.deepEqual(errors, []);
});

test('200 without ok: true counts as failed', { skip }, async () => {
  const { ctx, page } = await open({ cfg: FAKE, lead: { status: 200, body: { ok: false } } });
  await page.goto(`${BASE}/go/solar-savings/`, { waitUntil: 'networkidle' });
  await fillAndSend(page);
  await page.locator('form[data-lead-form] [data-error]').waitFor({ state: 'visible' });
  assertNoLeadEvents(await calls(page), '200 with ok:false');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('killua_last_lead')), null);
  await ctx.close();
});

test('successful submit: GA4 generate_lead, Ads conversion and Meta Lead fire once, same event id', { skip }, async () => {
  const { ctx, page, leadPosts, errors } = await open({ cfg: FAKE });
  await page.goto(`${BASE}/go/solar-savings/`, { waitUntil: 'networkidle' });
  assertNoLeadEvents(await calls(page), 'ad page load');
  await fillAndSend(page);
  await page.waitForURL(/\/thank-you\/\?service=solar_installation/, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  assert.equal(leadPosts.length, 1);
  const eventId = leadPosts[0].event_id;
  assert.match(eventId, /^[0-9a-f-]{36}$/);

  const e = leadEvents(await calls(page));
  assert.equal(e.generateLead.length, 1, 'GA4 generate_lead should fire once');
  assert.equal(e.generateLead[0][2].service, 'solar_installation');
  assert.equal(e.generateLead[0][2].event_id, eventId);
  assert.equal(e.adsConversion.length, 1, 'Google Ads conversion should fire once');
  assert.equal(e.adsConversion[0][2].send_to, 'AW-000000001/TestLeadLabel');
  assert.equal(e.adsConversion[0][2].transaction_id, eventId);
  assert.equal(e.metaLead.length, 1, 'Meta Lead should fire once');
  assert.deepEqual(e.metaLead[0][3], { eventID: eventId }, 'Meta Lead must carry the server event id for de-duplication');

  // A reload of the thank-you page does not count the lead again.
  await page.reload({ waitUntil: 'networkidle' });
  assertNoLeadEvents(await calls(page), 'thank-you reload');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('successful submit with no Ads label: GA4 and Meta fire, no half-configured Ads conversion', { skip }, async () => {
  const { ctx, page } = await open({ cfg: { ...FAKE, gadsLeadLabel: '' } });
  await page.goto(`${BASE}/go/solar-savings/`, { waitUntil: 'networkidle' });
  await fillAndSend(page);
  await page.waitForURL(/\/thank-you\//, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  const e = leadEvents(await calls(page));
  assert.equal(e.generateLead.length, 1);
  assert.equal(e.metaLead.length, 1);
  assert.equal(e.adsConversion.length, 0);
  await ctx.close();
});
