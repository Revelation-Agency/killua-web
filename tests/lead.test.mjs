import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { CONSENT_SENTENCE } from '../api/lead.js';

const GHL_UPSERT_URL = 'https://services.leadconnectorhq.com/contacts/upsert';
const GHL_NOTES_PREFIX = 'https://services.leadconnectorhq.com/contacts/';
const TEST_WEBHOOK_URL = 'https://hooks.killuahome.test/lead-intake';

const ENV_KEYS = [
  'GHL_TOKEN',
  'GHL_LOCATION_ID',
  'KILLUA_LEAD_WEBHOOK_URL',
  'KILLUA_LEAD_WEBHOOK_SECRET',
  'PUBLIC_META_PIXEL_ID',
  'META_CAPI_TOKEN',
  'META_TEST_EVENT_CODE',
  'META_GRAPH_VERSION',
  'PUBLIC_TIKTOK_PIXEL_ID',
  'TIKTOK_EVENTS_TOKEN',
  'TIKTOK_TEST_EVENT_CODE',
  'VERCEL_ENV',
];

function useCleanEnv(t, overrides = {}) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

function jsonResponse(status, body = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetchRoutes(t, routes) {
  const calls = [];
  const fn = t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const rawBody = init.body ? String(init.body) : '';
    let parsedBody = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    const call = { url, method: init.method || 'GET', headers: init.headers || {}, rawBody, body: parsedBody };
    calls.push(call);
    for (const [matcher, responder] of routes) {
      const matched = typeof matcher === 'string' ? url === matcher : matcher(url, call);
      if (matched) return responder(call);
    }
    throw new Error(`Unexpected outbound fetch in test: ${call.method} ${url}`);
  });
  return { calls, fn };
}

function baseLead(overrides = {}) {
  return {
    form_id: 'quote-home',
    event_id: '11111111-2222-4333-8444-555555555555',
    service: 'solar_installation',
    monthly_bill: '250_400',
    homeowner: 'yes',
    first_name: 'Elena',
    last_name: 'Ramirez',
    phone: '(559) 691-4028',
    email: 'elena.ramirez@killuahome.test',
    street: '742 Evergreen Ave',
    city: 'Fresno',
    state: 'CA',
    zip: '93727',
    consent_calls_texts: true,
    page_url: 'https://www.killuahome.com/',
    ...overrides,
  };
}

async function postLead(body, headers = {}) {
  const req = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'www.killuahome.com',
      origin: 'https://www.killuahome.com',
      ...headers,
    },
    body,
  };
  const resHeaders = {};
  const res = {
    statusCode: 200,
    jsonBody: null,
    rawBody: '',
    headers: resHeaders,
    setHeader(name, value) {
      resHeaders[name.toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      resHeaders['content-type'] = 'application/json';
      this.jsonBody = obj;
      this.rawBody = JSON.stringify(obj);
      return this;
    },
    end(chunk = '') {
      this.rawBody = String(chunk);
      return this;
    },
  };
  await handler(req, res);
  return res;
}

test('GHL ok + webhook missing returns 200', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
  });
  const errMock = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const { calls } = mockFetchRoutes(t, [
    [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_ok_1' } })],
    [`${GHL_NOTES_PREFIX}cnt_ok_1/notes`, () => jsonResponse(201, { note: { id: 'note_ok_1' } })],
  ]);

  const res = await postLead(baseLead());

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, {
    ok: true,
    lead_id: '11111111-2222-4333-8444-555555555555',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, GHL_UPSERT_URL);
  assert.equal(calls[0].headers.version, '2021-07-28');
  assert.equal(calls[0].body.locationId, 'loc-unit-test');
  assert.equal(calls[0].body.phone, '+15596914028');
  assert.equal(calls[1].url, `${GHL_NOTES_PREFIX}cnt_ok_1/notes`);
  assert.equal(errMock.mock.callCount(), 0);
});

test('GHL 401 + webhook ok returns 200 and logs the GHL failure', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
    KILLUA_LEAD_WEBHOOK_URL: TEST_WEBHOOK_URL,
  });
  const errMock = t.mock.method(console, 'error', () => {});
  const logMock = t.mock.method(console, 'log', () => {});

  const { calls } = mockFetchRoutes(t, [
    [GHL_UPSERT_URL, () => jsonResponse(401, { message: 'Invalid token' })],
    [TEST_WEBHOOK_URL, () => jsonResponse(200, { ok: true })],
  ]);

  const res = await postLead(baseLead());

  assert.equal(res.statusCode, 200);
  assert.equal(res.jsonBody?.ok, true);
  assert.equal(calls.length, 2);
  assert.ok(calls.some((c) => c.url === TEST_WEBHOOK_URL));

  assert.equal(errMock.mock.callCount(), 1);
  const errArgs = errMock.mock.calls[0].arguments;
  assert.equal(errArgs[0], 'lead forward failed');
  assert.equal(errArgs[1], 'ghl');
  assert.equal(errArgs[2], '11111111-2222-4333-8444-555555555555');
  assert.match(String(errArgs[3]), /ghl upsert 401/);

  const allLogged = [...errMock.mock.calls, ...logMock.mock.calls]
    .flatMap((c) => c.arguments.map(String))
    .join(' ');
  assert.ok(!allLogged.includes('unit-test-stub'), 'credential value must never be logged');
});

test('both GHL and webhook failing returns 502', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
    KILLUA_LEAD_WEBHOOK_URL: TEST_WEBHOOK_URL,
  });
  const errMock = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  mockFetchRoutes(t, [
    [GHL_UPSERT_URL, () => jsonResponse(401, { message: 'Unauthorized' })],
    [TEST_WEBHOOK_URL, () => jsonResponse(404, { message: 'Not Found' })],
  ]);

  const res = await postLead(baseLead());

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.jsonBody, { ok: false, error: 'could not deliver lead' });
  assert.equal(errMock.mock.callCount(), 2);
  const failedTargets = errMock.mock.calls.map((c) => c.arguments[1]).sort();
  assert.deepEqual(failedTargets, ['ghl', 'webhook']);
});

test('neither GHL nor webhook configured returns 503 without calling fetch', async (t) => {
  useCleanEnv(t, {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const { calls } = mockFetchRoutes(t, []);

  const res = await postLead(baseLead());

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.jsonBody, { ok: false, error: 'lead webhook not configured' });
  assert.equal(calls.length, 0);
});

test('test-lead detection adds test-lead tag for TEST name, +killuatest@, @example.com/.org/.net, and 555-01xx phones', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const cases = [
    ['real homeowner lead', {}, false],
    ['555 phone outside 01xx range', { phone: '(559) 555-0242' }, false],
    ['first name TEST', { first_name: 'TEST' }, true],
    ['first name test (lowercase)', { first_name: 'test' }, true],
    ['+killuatest@ email', { email: 'elena+killuatest@killuahome.test' }, true],
    ['@example.com email', { email: 'elena@example.com' }, true],
    ['@example.org email', { email: 'elena@example.org' }, true],
    ['@example.net email', { email: 'elena@example.net' }, true],
    ['555-0100 phone', { phone: '(559) 555-0100' }, true],
    ['555-0142 phone', { phone: '209-555-0142' }, true],
    ['555-0199 phone with +1', { phone: '+16615550199' }, true],
  ];

  for (const [label, overrides, shouldBeTest] of cases) {
    await t.test(label, async (st) => {
      const { calls } = mockFetchRoutes(st, [
        [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_tag' } })],
        [`${GHL_NOTES_PREFIX}cnt_tag/notes`, () => jsonResponse(201, { note: { id: 'note_tag' } })],
      ]);

      const res = await postLead(baseLead(overrides));
      assert.equal(res.statusCode, 200);
      const tags = calls[0].body.tags;
      assert.ok(tags.includes('website-lead'));
      assert.ok(tags.includes('service:solar_installation'));
      assert.equal(tags.includes('test-lead'), shouldBeTest, `${label}: unexpected test-lead tag in ${JSON.stringify(tags)}`);
    });
  }
});

test('ad-page leads get website-ad-page tag and source "Killua Home website (ad page)"', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const { calls } = mockFetchRoutes(t, [
    [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_ad' } })],
    [`${GHL_NOTES_PREFIX}cnt_ad/notes`, () => jsonResponse(201, { note: { id: 'note_ad' } })],
  ]);

  const adRes = await postLead(baseLead({ form_id: 'go-solar-savings' }));
  assert.equal(adRes.statusCode, 200);
  assert.equal(calls[0].body.source, 'Killua Home website (ad page)');
  assert.ok(calls[0].body.tags.includes('website-ad-page'));
  assert.ok(calls[0].body.tags.includes('website-lead'));

  const siteRes = await postLead(baseLead({ form_id: 'quote-contact' }));
  assert.equal(siteRes.statusCode, 200);
  assert.equal(calls[2].body.source, 'Killua Home website');
  assert.ok(!calls[2].body.tags.includes('website-ad-page'));
});

test('GHL note includes the consent text and received time', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
    KILLUA_LEAD_WEBHOOK_URL: TEST_WEBHOOK_URL,
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  const { calls } = mockFetchRoutes(t, [
    [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_note_body' } })],
    [`${GHL_NOTES_PREFIX}cnt_note_body/notes`, () => jsonResponse(201, { note: { id: 'note_body_1' } })],
    [TEST_WEBHOOK_URL, () => jsonResponse(200, { ok: true })],
  ]);

  const before = Date.now();
  const res = await postLead(baseLead());
  const after = Date.now();

  assert.equal(res.statusCode, 200);
  const noteCall = calls.find((c) => c.url === `${GHL_NOTES_PREFIX}cnt_note_body/notes`);
  const hookCall = calls.find((c) => c.url === TEST_WEBHOOK_URL);
  assert.ok(noteCall, 'expected GHL note request');
  assert.ok(hookCall, 'expected webhook request');

  const noteText = noteCall.body.body;
  assert.ok(
    noteText.includes(`Consent wording: ${CONSENT_SENTENCE} See our Privacy Policy and texting terms.`),
    `note missing server consent wording:\n${noteText}`
  );

  const timeMatch = noteText.match(/Consent to calls and texts: yes, (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/);
  assert.ok(timeMatch, `note missing ISO received_at timestamp:\n${noteText}`);
  const receivedMs = Date.parse(timeMatch[1]);
  assert.ok(receivedMs >= before && receivedMs <= after, 'received_at timestamp outside request window');
  assert.equal(timeMatch[1], hookCall.body.received_at);
});

test('GHL note failure (HTTP error or network error) logs error and does not fail the lead', async (t) => {
  useCleanEnv(t, {
    GHL_TOKEN: 'unit-test-stub',
    GHL_LOCATION_ID: 'loc-unit-test',
  });
  t.mock.method(console, 'log', () => {});

  await t.test('note HTTP 500 still returns 200 and logs ghl note failed', async (st) => {
    const errMock = st.mock.method(console, 'error', () => {});
    mockFetchRoutes(st, [
      [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_note_500' } })],
      [`${GHL_NOTES_PREFIX}cnt_note_500/notes`, () => jsonResponse(500, { message: 'Internal Server Error' })],
    ]);

    const res = await postLead(baseLead());
    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonBody?.ok, true);
    assert.equal(errMock.mock.callCount(), 1);
    assert.equal(errMock.mock.calls[0].arguments[0], 'ghl note failed');
    assert.equal(errMock.mock.calls[0].arguments[1], '11111111-2222-4333-8444-555555555555');
    assert.match(String(errMock.mock.calls[0].arguments[2]), /ghl note 500/);
  });

  await t.test('note network rejection still returns 200 and logs ghl note failed', async (st) => {
    const errMock = st.mock.method(console, 'error', () => {});
    mockFetchRoutes(st, [
      [GHL_UPSERT_URL, () => jsonResponse(200, { contact: { id: 'cnt_note_net' } })],
      [`${GHL_NOTES_PREFIX}cnt_note_net/notes`, () => Promise.reject(new Error('socket hang up'))],
    ]);

    const res = await postLead(baseLead());
    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonBody?.ok, true);
    assert.equal(errMock.mock.callCount(), 1);
    assert.equal(errMock.mock.calls[0].arguments[0], 'ghl note failed');
    assert.equal(errMock.mock.calls[0].arguments[1], '11111111-2222-4333-8444-555555555555');
    assert.match(String(errMock.mock.calls[0].arguments[2]), /socket hang up/);
  });
});
