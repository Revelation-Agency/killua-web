/**
 * POST /api/lead : the one server endpoint every Killua form posts to.
 *
 * Validates the lead, forwards it to ONE webhook (KILLUA_LEAD_WEBHOOK_URL,
 * Lane 2's n8n front door, or a test catcher until that exists), then, only if
 * the visitor allowed advertising, sends the same lead to the Meta Conversions
 * API and TikTok Events API with the browser's event_id so the platforms
 * de-duplicate it against the pixel.
 *
 * Environment (Vercel project settings, never committed):
 *   GHL_TOKEN + GHL_LOCATION_ID   Killua's GoHighLevel sub-account; the lead is
 *                                 upserted as a contact tagged "website-lead",
 *                                 which starts Killua's new-lead workflow
 *   KILLUA_LEAD_WEBHOOK_URL       optional second copy (n8n or a catcher)
 * At least one of the two must accept the lead, or the visitor is told it
 * did not go through.
 *   KILLUA_LEAD_WEBHOOK_SECRET    optional; HMAC-SHA256 of the body in X-Killua-Signature
 *   PUBLIC_META_PIXEL_ID + META_CAPI_TOKEN          optional; Meta server events
 *   META_TEST_EVENT_CODE, META_GRAPH_VERSION        optional
 *   PUBLIC_TIKTOK_PIXEL_ID + TIKTOK_EVENTS_TOKEN    optional; TikTok server events
 *   TIKTOK_TEST_EVENT_CODE                          optional
 *
 * Lives in /api so Vercel runs it as a function beside the static Astro build;
 * the site itself stays fully static.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';

const SERVICES = [
  'solar_installation',
  'battery_storage',
  'solar_repair',
  'roof_replacement',
  'roof_repair',
  'roof_inspection',
  'ev_charger',
];
const ENUMS = {
  service: SERVICES,
  homeowner: ['yes', 'no'],
  monthly_bill: ['', 'under_150', '150_250', '250_400', '400_plus', 'not_sure'],
  roof_age: ['', 'under_10', '10_20', '20_plus', 'not_sure'],
  panel_location: ['', 'garage', 'outside', 'other', 'not_sure'],
  best_time_to_call: ['', 'morning', 'afternoon', 'evening', 'anytime'],
  ad_consent: ['granted', 'denied'],
};

/** The webhook contract, in order. Anything else the browser sends is dropped. */
export const CONTRACT = [
  'lead_id', 'event_id', 'received_at', 'submitted_at', 'form_started_at',
  'source', 'form_id', 'environment', 'test',
  'service', 'first_name', 'last_name', 'phone', 'email',
  'street', 'city', 'state', 'zip', 'homeowner',
  'monthly_bill', 'roof_age', 'problem_description', 'ev_make', 'panel_location',
  'best_time_to_call', 'notes',
  'consent_calls_texts', 'consent_text', 'consent_privacy_url', 'consent_texting_url',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'gclid', 'fbclid', 'ttclid', 'landing_page', 'referrer', 'page_url',
  'ad_consent', 'ip', 'user_agent',
];

/**
 * The consent sentence every lead form shows, recorded server-side so the
 * consent record never depends on what a browser chose to send. verify-site.mjs
 * fails the build if the page wording and this copy ever drift apart.
 */
export const CONSENT_SENTENCE =
  'I agree to receive calls and text messages from Killua Home at the number I gave, about my estimate, appointments and project, including messages sent by automated technology. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Consent is not a condition of purchase.';
const ROOFING = ['roof_replacement', 'roof_repair', 'roof_inspection'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LONG = { problem_description: 1200, notes: 1500, consent_text: 1000, landing_page: 600, referrer: 600, page_url: 600 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const str = (v, max = 300) =>
  (typeof v === 'string' ? v : v == null ? '' : String(v))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);

function normalisePhone(v) {
  let d = str(v, 40).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length === 10 ? `+1${d}` : '';
}

export function cleanLead(body) {
  const lead = {};
  for (const k of CONTRACT) lead[k] = str(body[k], LONG[k] ?? 300);
  lead.phone = normalisePhone(body.phone);
  lead.email = lead.email.toLowerCase();
  lead.state = lead.state.toUpperCase();
  lead.consent_calls_texts = body.consent_calls_texts === true || body.consent_calls_texts === 'yes';
  lead.ad_consent = body.ad_consent === 'granted' ? 'granted' : 'denied';
  return lead;
}

export function validateLead(lead) {
  const bad = [];
  for (const k of ['first_name', 'last_name', 'street', 'city']) if (!lead[k]) bad.push(k);
  if (!lead.phone) bad.push('phone');
  if (!EMAIL.test(lead.email)) bad.push('email');
  if (!/^[A-Z]{2}$/.test(lead.state)) bad.push('state');
  if (!/^\d{5}$/.test(lead.zip)) bad.push('zip');
  for (const [k, allowed] of Object.entries(ENUMS)) if (!allowed.includes(lead[k])) bad.push(k);
  if (!lead.consent_calls_texts) bad.push('consent_calls_texts');
  // The one follow-up question each service asks.
  const need = {
    solar_installation: 'monthly_bill',
    battery_storage: 'monthly_bill',
    roof_replacement: 'roof_age',
    roof_inspection: 'roof_age',
    solar_repair: 'problem_description',
    roof_repair: 'problem_description',
    ev_charger: 'panel_location',
  }[lead.service];
  if (need && lead[need].length < (need === 'problem_description' ? 4 : 1)) bad.push(need);
  return bad;
}

/** Lane 2's test conventions: name TEST, +killuatest email, 555-01xx numbers. */
export function isTestLead(lead) {
  return (
    /^test$/i.test(lead.first_name) ||
    /\+killuatest@/i.test(lead.email) ||
    /@example\.(com|org|net)$/i.test(lead.email) ||
    /^\+1\d{3}55501\d{2}$/.test(lead.phone)
  );
}

const sha = (v) => (v ? createHash('sha256').update(v).digest('hex') : undefined);

async function withTimeout(promise, ms) {
  let t;
  try {
    return await Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error('timeout')), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function metaCapi(lead, extra) {
  const pixel = process.env.PUBLIC_META_PIXEL_ID;
  const token = process.env.META_CAPI_TOKEN;
  if (!pixel || !token || lead.ad_consent !== 'granted') return 'skipped';
  const v = process.env.META_GRAPH_VERSION || 'v23.0';
  const body = {
    data: [
      {
        event_name: 'Lead',
        event_time: Math.floor(Date.now() / 1000),
        event_id: lead.event_id,
        action_source: 'website',
        event_source_url: lead.page_url,
        user_data: {
          // No phone, hashed or not: the texting programs promise that mobile
          // numbers are never shared with third parties for marketing.
          em: [sha(lead.email)],
          fn: [sha(lead.first_name.toLowerCase())],
          ln: [sha(lead.last_name.toLowerCase())],
          ct: [sha(lead.city.toLowerCase().replace(/\s+/g, ''))],
          st: [sha(lead.state.toLowerCase())],
          zp: [sha(lead.zip)],
          country: [sha('us')],
          client_ip_address: lead.ip || undefined,
          client_user_agent: lead.user_agent || undefined,
          fbc: extra.fbc || undefined,
          fbp: extra.fbp || undefined,
        },
        custom_data: { content_category: lead.service },
      },
    ],
  };
  if (process.env.META_TEST_EVENT_CODE) body.test_event_code = process.env.META_TEST_EVENT_CODE;
  const r = await fetch(`https://graph.facebook.com/${v}/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.ok ? 'sent' : `error ${r.status}`;
}

async function tiktokEvents(lead, extra) {
  const pixel = process.env.PUBLIC_TIKTOK_PIXEL_ID;
  const token = process.env.TIKTOK_EVENTS_TOKEN;
  if (!pixel || !token || lead.ad_consent !== 'granted') return 'skipped';
  const body = {
    event_source: 'web',
    event_source_id: pixel,
    data: [
      {
        event: 'SubmitForm',
        event_time: Math.floor(Date.now() / 1000),
        event_id: lead.event_id,
        user: {
          email: sha(lead.email),
          ip: lead.ip || undefined,
          user_agent: lead.user_agent || undefined,
          ttclid: lead.ttclid || undefined,
          ttp: extra.ttp || undefined,
        },
        page: { url: lead.page_url, referrer: lead.referrer || undefined },
        properties: { content_type: 'product', content_id: lead.service },
      },
    ],
  };
  if (process.env.TIKTOK_TEST_EVENT_CODE) body.test_event_code = process.env.TIKTOK_TEST_EVENT_CODE;
  const r = await fetch('https://business-api.tiktok.com/open_api/v1.3/event/track/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Access-Token': token },
    body: JSON.stringify(body),
  });
  return r.ok ? 'sent' : `error ${r.status}`;
}

const GHL = 'https://services.leadconnectorhq.com';

/** The lead as Killua's GoHighLevel sees it: one contact, tagged, with a note. */
async function ghlDeliver(lead) {
  const token = process.env.GHL_TOKEN;
  const locationId = process.env.GHL_LOCATION_ID;
  if (!token || !locationId) return 'skipped';
  const headers = {
    authorization: `Bearer ${token}`,
    version: '2021-07-28',
    'content-type': 'application/json',
    accept: 'application/json',
  };
  const tags = ['website-lead', `service:${lead.service}`];
  if (lead.source === 'website_ad_page') tags.push('website-ad-page');
  if (lead.test) tags.push('test-lead');
  const r = await fetch(`${GHL}/contacts/upsert`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      locationId,
      firstName: lead.first_name,
      lastName: lead.last_name,
      email: lead.email,
      phone: lead.phone,
      address1: lead.street,
      city: lead.city,
      state: lead.state,
      postalCode: lead.zip,
      country: 'US',
      source: lead.source === 'website_ad_page' ? 'Killua Home website (ad page)' : 'Killua Home website',
      tags,
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error(`ghl upsert ${r.status}`);
  const id = (await r.json().catch(() => ({})))?.contact?.id;
  if (!id) throw new Error('ghl upsert: no contact id');
  const lines = [
    `Website lead ${lead.lead_id}${lead.test ? ' (TEST)' : ''}`,
    `Service: ${lead.service}`,
    `Homeowner: ${lead.homeowner}`,
    lead.monthly_bill && `Monthly bill: ${lead.monthly_bill}`,
    lead.roof_age && `Roof age: ${lead.roof_age}`,
    lead.panel_location && `Panel: ${lead.panel_location}`,
    lead.ev_make && `EV: ${lead.ev_make}`,
    lead.problem_description && `Problem: ${lead.problem_description}`,
    lead.best_time_to_call && `Best time to call: ${lead.best_time_to_call}`,
    lead.notes && `Notes: ${lead.notes}`,
    `Page: ${lead.page_url || lead.landing_page}`,
    (lead.utm_source || lead.utm_campaign) && `UTM: ${[lead.utm_source, lead.utm_medium, lead.utm_campaign].filter(Boolean).join(' / ')}`,
    `Consent to calls and texts: yes, ${lead.received_at}`,
    `Consent wording: ${lead.consent_text}`,
  ].filter(Boolean);
  // The contact is already in; a failed note is logged, never a lost lead.
  await fetch(`${GHL}/contacts/${id}/notes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body: lines.join('\n') }),
    signal: AbortSignal.timeout(5000),
  })
    .then((nr) => {
      if (!nr.ok) throw new Error(`ghl note ${nr.status}`);
    })
    .catch((e) => console.error('ghl note failed', lead.lead_id, String(e)));
  return `contact ${id}`;
}

async function webhookDeliver(payload, headers) {
  const url = process.env.KILLUA_LEAD_WEBHOOK_URL;
  if (!url) return 'skipped';
  const r = await fetch(url, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(`webhook ${r.status}`);
  return 'sent';
}

/** A plain page for the no-JavaScript form, for every way a send can fail. */
function page(res, status) {
  const [title, text] =
    status === 422
      ? ['A few details are missing', 'Please go back and check the form, including the consent box.']
      : ['That did not go through', 'Your request did not reach us. Please go back and try again in a minute.'];
  res.setHeader('content-type', 'text/html; charset=utf-8');
  return res
    .status(status)
    .end(
      `<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title>` +
        '<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">' +
        `<h1>${title}</h1><p>${text}</p>` +
        '<p><a href="javascript:history.back()">Go back</a> or call <a href="tel:+15596914028">(559) 691-4028</a>.</p>'
    );
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    const text = body.toString();
    if (text.length > 20000) return null;
    const form = String(req.headers['content-type'] || '').includes('application/x-www-form-urlencoded');
    try {
      body = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text);
    } catch {
      return null;
    }
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method not allowed' });
  }
  const isForm = String(req.headers['content-type'] || '').includes('application/x-www-form-urlencoded');
  const host = str(req.headers['x-forwarded-host'] || req.headers.host || 'killua-web-eta.vercel.app', 200);
  // Browsers send Origin on every form POST. Another site posting here is refused.
  let originHost = '';
  try {
    originHost = req.headers.origin ? new URL(req.headers.origin).host : '';
  } catch {
    originHost = 'invalid';
  }
  if (originHost && originHost !== host) return res.status(403).json({ ok: false, error: 'cross-site post' });
  const body = parseBody(req);
  if (!body) return res.status(400).json({ ok: false, error: 'bad request' });

  // Honeypot: bots fill the hidden field. Tell them it worked and keep nothing.
  if (str(body.company_website)) return res.status(200).json({ ok: true, lead_id: randomUUID() });

  const lead = cleanLead(body);
  const bad = validateLead(lead);
  // The no-JavaScript form gets a readable page, not raw JSON.
  if (bad.length && isForm) return page(res, 422);
  if (bad.length) return res.status(422).json({ ok: false, error: 'invalid', fields: bad });

  const ghlReady = Boolean(process.env.GHL_TOKEN && process.env.GHL_LOCATION_ID);
  if (!ghlReady && !process.env.KILLUA_LEAD_WEBHOOK_URL) {
    return isForm ? page(res, 503) : res.status(503).json({ ok: false, error: 'lead webhook not configured' });
  }

  // One id per submission, reused by the browser on a retry, so a lead that
  // reached the webhook just before a timeout can be de-duplicated downstream.
  lead.event_id = UUID.test(lead.event_id) ? lead.event_id.toLowerCase() : randomUUID();
  lead.lead_id = lead.event_id;
  // A browser Global Privacy Control signal overrides whatever the page sent.
  if (req.headers['sec-gpc'] === '1') lead.ad_consent = 'denied';
  const origin = `${/^(127\.0\.0\.1|localhost)(:|$)/.test(host) ? 'http' : 'https'}://${host}`;
  lead.consent_text = `${CONSENT_SENTENCE} See our Privacy Policy and texting terms.`;
  lead.consent_privacy_url = `${origin}/privacy/`;
  lead.consent_texting_url = `${origin}/${ROOFING.includes(lead.service) ? 'roofing' : 'solar'}/sms/`;
  lead.received_at = new Date().toISOString();
  lead.ip = str(String(req.headers['x-forwarded-for'] || '').split(',')[0], 64);
  lead.user_agent = str(req.headers['user-agent'], 400);
  lead.source = lead.form_id.startsWith('go-') ? 'website_ad_page' : 'website';
  lead.environment = process.env.VERCEL_ENV || 'local';
  lead.test = isTestLead(lead);

  // Server-side ad events need more than the page's say-so: the request must
  // come from this site's own pages and carry the cookie the banner sets when
  // advertising is allowed. Decided before the payload, so the webhook record
  // and the ad platforms always agree.
  const cookieAds = /(?:^|;\s*)killua_ads=1(?:;|$)/.test(String(req.headers.cookie || ''));
  if (!(originHost === host && cookieAds)) lead.ad_consent = 'denied';

  const payload = JSON.stringify(Object.fromEntries(CONTRACT.map((k) => [k, lead[k]])));
  const headers = { 'content-type': 'application/json', 'user-agent': 'killua-web/lead' };
  if (process.env.KILLUA_LEAD_WEBHOOK_SECRET) {
    headers['x-killua-signature'] = createHmac('sha256', process.env.KILLUA_LEAD_WEBHOOK_SECRET).update(payload).digest('hex');
  }

  // Both copies go at once. The lead counts as delivered if either one took it.
  const [ghl, hook] = await Promise.allSettled([ghlDeliver(lead), webhookDeliver(payload, headers)]);
  const took = (s) => s.status === 'fulfilled' && s.value !== 'skipped';
  for (const [name, s] of [['ghl', ghl], ['webhook', hook]]) {
    if (s.status === 'rejected') console.error('lead forward failed', name, lead.lead_id, String(s.reason));
  }
  if (!took(ghl) && !took(hook)) {
    return isForm ? page(res, 502) : res.status(502).json({ ok: false, error: 'could not deliver lead' });
  }

  const extra = { fbp: str(body.fbp, 200), fbc: str(body.fbc, 400), ttp: str(body.ttp, 200) };
  const [meta, tiktok] = await Promise.allSettled([
    withTimeout(metaCapi(lead, extra), 2500),
    withTimeout(tiktokEvents(lead, extra), 2500),
  ]);
  const status = (s) => (s.status === 'fulfilled' ? s.value : `error ${s.reason?.message || ''}`.trim());
  console.log('lead delivered', lead.lead_id, lead.service, lead.test ? 'test' : 'real', 'ghl', status(ghl), 'webhook', status(hook), 'meta', status(meta), 'tiktok', status(tiktok));

  if (isForm) {
    res.setHeader('Location', `/thank-you/?service=${encodeURIComponent(lead.service)}`);
    return res.status(303).end();
  }
  return res.status(200).json({ ok: true, lead_id: lead.lead_id });
}
