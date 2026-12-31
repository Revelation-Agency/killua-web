# killua-web

The public web property for **Killua Energy Inc.** (Fresno, California). Two things
live in this drawer and are kept strictly apart:

1. **The A2P 10DLC compliance pages** for the four brands (`/solar/`, `/roofing/`,
   `/recruiting/`, `/maintenance/` and their privacy, terms and sms pages) plus the
   company one-pager, which moved from `/` to `/company/`. Everything below the next
   heading is about these. `npm run verify` guards them and they are byte-identical to
   what was filed.
2. **The Killua Energy marketing site and ad landing pages** (added October 2026): home,
   service pages, about, contact, a website privacy policy, `/thank-you/`, and the six
   `/go/` ad pages. They have their own layout (`src/layouts/Site.astro`), stylesheet
   (`src/styles/site.css`) and data (`src/data/site.ts`), a multi-step lead form, a
   cookie banner, and ad tags that load only after consent. None of that is ever loaded
   on a compliance page.

### Marketing site at a glance

| Piece | Where |
|---|---|
| Copy and facts | `src/data/site.ts` (no reviews, counts, offers or warranty terms until Killua confirms them) |
| Lead form | `src/components/site/LeadForm.astro` + `src/scripts/lead-form.ts` |
| Lead endpoint | `api/lead.js` (Vercel function) → one webhook, `KILLUA_LEAD_WEBHOOK_URL` |
| Cookie consent and ad tags | `src/scripts/consent.ts`; IDs from `PUBLIC_*` env vars, see `.env.example` |
| Motion | `src/scripts/motion.ts` (GSAP, ScrollTrigger, SplitText, Lenis), `scene.ts` (the roofline drawing). `/go/` pages load none of it. |
| React Bits | `src/components/react-bits/` (SpotlightCard, LightRays), MIT + Commons Clause: fine on this site, never resell |

### Tracking settings

Set these in Vercel (Project Settings, Environment Variables, Production) and redeploy.
They are read at build time; a blank one means that tag never loads and nothing errors.
All tags load through the cookie banner (`src/scripts/consent.ts`): analytics consent for
GA4, advertising consent for Google Ads and Meta, and a Global Privacy Control signal keeps
advertising off. Lead events fire only after `/api/lead` answers ok, once, on `/thank-you/`.

| Setting | What goes in it |
|---|---|
| `PUBLIC_GA4_ID` | GA4 measurement ID (`G-…`). Turns on GA4 page views and the `generate_lead` event. |
| `PUBLIC_GOOGLE_ADS_ID` | Google Ads conversion ID (`AW-…`). Loads the Ads tag. |
| `PUBLIC_GOOGLE_ADS_LEAD_LABEL` | Conversion label of the Ads "lead" action (the part after the `/` in `send_to`). Needs `PUBLIC_GOOGLE_ADS_ID`. |
| `PUBLIC_META_PIXEL_ID` | Meta pixel ID. Turns on PageView and the `Lead` event (same event id as the server's Conversions API send, so Meta de-duplicates). |
| `PUBLIC_TIKTOK_PIXEL_ID` | TikTok pixel ID. Turns on page views and `SubmitForm` on a lead. |

`npm run build && npm run test:tracking` checks all of this in a real browser, offline,
with made-up IDs (needs global Playwright).

Checks, all run by `.github/workflows/slop.yml` on every push:

```bash
npm run build
npm run verify          # A2P pages unchanged and compliant
npm run verify:site     # marketing pages: claims, consent box, tracking fields, no tags before consent
npm run slop            # SlopMonster copy score, 5/5 required on every page and creative/*.md
npm run verify:leads    # walks every form in a phone-sized browser through api/lead.js (needs global Playwright)
```

The marketing pages link to the texting terms at `/solar/sms/` and `/roofing/sms/`.
Before the marketing site goes on the same live domain as the A2P pages, note that the
division privacy policies say the site uses no tracking pixels; see the Lane 1 report.

---

The rest of this file describes the compliance pages.

Static, no database, no environment variables, no third party scripts.

## Why this repo exists

Killua Solar's A2P 10DLC campaign was **rejected** by the carrier reviewer. The brand
passed; the campaign failed. The core problem was that the Privacy Policy and Terms
URLs on the submission pointed at GoHighLevel lead-capture forms rather than at real
policy pages, and the opt-in language was not compliant. Roofing, Recruiting and
Maintenance had not been submitted yet and would have hit the same wall.

This repo is the fix: one real, verifiable website that all four A2P submissions can
point at. It is a **compliance property**, not a marketing site. The marketing site
lives separately at killuaenergy.com (WordPress) and is not touched by this repo.

### Rules this site is built to satisfy

These are carrier and TCR requirements, not style preferences. Each one was a failure
point on the rejected submission. `npm run verify` enforces all of them against the
build output.

1. **No placeholder tokens anywhere.** The rejected form shipped a live
   `[BUSINESS NAME]` string. One unreplaced token is an automatic reject.
2. **Consent is collected by the registered widget, or not at all.** The consent a
   reviewer sees must be the consent the carrier holds on file, so the opt-in surface
   is the GHL A2P compliance widget bound to that sub-account's registration. This repo
   ships no consent UI of its own, and a brand with no widget yet shows a provisioning
   notice rather than a substitute form.
3. **Privacy Policy and Terms are real standalone policy pages.** Not forms, not
   redirects, not a page whose main content is a lead-capture widget.
4. **The mandatory no-sharing clause appears verbatim** in all eight privacy and
   terms pages.
5. **Every SMS page carries all five disclosures**: message types, message
   frequency, "Message and data rates may apply", STOP to opt out, HELP for help.
   Plus "Consent is not a condition of purchase."
6. **The widget is the only consent-collecting surface on the page.** There is no
   newsletter box, no hero quote form, no second widget.
7. **Audience matches the site.** The rejected submission said Killua texts
   "homeowners" while the marketing site read as entirely commercial. Killua serves
   **both residential and commercial**, and every page says so consistently.
8. **No em dashes in body copy.**

There is deliberately **no lead capture anywhere on this site**, including the four
`/sms/` pages, where the only consent surface is the registered widget. Contact is phone
and email only. That keeps every other page trivially compliant and avoids the "only
consent-collecting form on the page" trap entirely.

## Route map

17 pages. Every route ends in a trailing slash and is emitted as
`<route>/index.html`.

| Route | Page |
|---|---|
| `/` | Company one-pager, all four divisions |
| `/solar/` | Killua Solar overview |
| `/solar/privacy/` | Killua Solar Privacy Policy |
| `/solar/terms/` | Killua Solar Terms of Service |
| `/solar/sms/` | Killua Solar opt-in page (the A2P opt-in URL) |
| `/roofing/` … | same four pages |
| `/recruiting/` … | same four pages |
| `/maintenance/` … | same four pages |

## Local development

```bash
npm install
npm run dev        # http://localhost:4321
```

```bash
npm run build      # static output to dist/
npm run verify     # run the compliance checks against dist/
npm run preview    # serve the built dist/ locally
```

Always run `npm run build` before `npm run verify`; the verifier reads `dist/`, not
the source.

## Deploying

Vercel, static build, no environment variables required.

| Setting | Value |
|---|---|
| Framework preset | Astro |
| Build command | `npm run build` |
| Output directory | `dist` |
| Install command | `npm install` |
| Node version | 20 or newer |

## Where to change things

Everything a reviewer can read comes from one file: **`src/data/company.ts`**. Nothing
is hardcoded in a page template. That is deliberate, because the same facts have to
match across 17 pages and the A2P submission forms.

### Effective date

One string, at the top of `src/data/company.ts`:

```ts
effectiveDate: 'July 29, 2026',
```

Change it once and all eight Privacy Policy and Terms of Service pages re-date, along
with the footer line on every page.

### The opt-in surface

There is no form in this repo and no endpoint to configure. The opt-in surface is
GoHighLevel's A2P compliance chat widget, because its consent language is bound to the
sub-account's carrier registration record, and that binding is what the `MESSAGE_FLOW`
rejection code grades. A hand-built form cannot make that claim.

Each brand carries a `chatWidgetId` in the `brands` array in `src/data/company.ts`:

```ts
chatWidgetId: '6a57c430c6e06ac8e8e87c37',   // Solar, live
chatWidgetId: null,                          // pending registration
```

The id is generated by GoHighLevel during that sub-account's A2P 10DLC registration. A
widget hand-created in Sites > Chat Widget will **not** do: it carries a generic consent
line with no brand identification, no message frequency, no "consent is not a condition
of purchase" and no STOP/HELP.

**`null` renders a provisioning notice and no consent surface at all.** That is
deliberate. A reviewer must never see a consent surface the carrier registration does
not describe. Do not substitute a hand-built form to fill the gap; the verifier fails
the build if any `/sms/` page ships its own `<form>`, `tel` input or checkbox.

The widget mounts as a launcher in the lower right, so `OptInWidget.astro` also
reproduces its consent wording on the page as quoted text, for a reviewer who never
opens the panel. **If you change the consent text in GoHighLevel, update that
blockquote to match.** A gap between the two is the defect this whole repo exists to
close.

Do **not** replace the widget with an `api.leadconnectorhq.com/widget/form/...` iframe.
That is a GHL lead-capture form and embedding one is part of what got the original
campaign rejected. The verifier now hard-fails on the literal string
`api.leadconnectorhq.com` and on `<iframe` anywhere in the build.

### Runtime note

The widget is third-party JavaScript. On `/sms/` pages with a live widget it loads from
`widgets.leadconnectorhq.com`, `services.leadconnectorhq.com` and
`stcdn.leadconnectorhq.com`, pulls a web font from `fonts.bunny.net`, writes session
keys to `localStorage`, and opens a session against
`services.msgsndr.com/attribution_service`. Pages without a live widget make zero
external requests and set no storage.

The verifier inspects static HTML, so it cannot see any of that runtime behavior. Keep
it in mind when reading the "zero external asset references" check, and when reviewing
the Privacy Policy language about third party trackers.

## Project structure

```
src/
  data/company.ts            all company facts, brands, disclosures, consent text
  layouts/Base.astro         html shell, per-page title and description
  components/
    SiteHeader.astro         company nav plus per-brand sub-nav
    SiteFooter.astro         every brand's policy links on every page
    ContactBlock.astro       address, phone, email
    ServiceArea.astro        559 / 209 / 661
    SmsDisclosureTable.astro the eight-row program disclosure table
    NoSharingClause.astro    the mandatory clause, as a distinct callout
    OptInWidget.astro        the GHL A2P compliance widget, or a pending notice
  pages/
    index.astro              /
    [brand]/index.astro      /<brand>/
    [brand]/privacy.astro    /<brand>/privacy/
    [brand]/terms.astro      /<brand>/terms/
    [brand]/sms.astro        /<brand>/sms/
scripts/
  verify-compliance.mjs      the pre-push checklist, as executable assertions
```

## A2P submission URLs

Replace `<base>` with the deployed domain.

| Brand | Website URL | Privacy Policy URL | Terms URL | Opt-in URL |
|---|---|---|---|---|
| Killua Solar | `<base>/solar/` | `<base>/solar/privacy/` | `<base>/solar/terms/` | `<base>/solar/sms/` |
| Killua Roofing | `<base>/roofing/` | `<base>/roofing/privacy/` | `<base>/roofing/terms/` | `<base>/roofing/sms/` |
| Killua Recruiting | `<base>/recruiting/` | `<base>/recruiting/privacy/` | `<base>/recruiting/terms/` | `<base>/recruiting/sms/` |
| Killua Maintenance | `<base>/maintenance/` | `<base>/maintenance/privacy/` | `<base>/maintenance/terms/` | `<base>/maintenance/sms/` |

## The call cockpit at /cockpit/

`public/cockpit/index.html` is the page the Nexa receptionist team opens while a
Killua lead is on the line: route the call, read the script, take consent,
capture four details, book, and log the outcome that stops Killua chasing the
same person twice. Built from the 28 August Nexa call with Garrett Robins.

It rides on this repo purely because this is the drawer already wired to Vercel.
It is **not** part of the A2P submission and is fenced off from it:

- It is a raw file under `public/`, so Astro copies it through untouched and it
  never enters `src/pages/`. The 17 compliance routes are unchanged.
- `verify-compliance.mjs` lists it in `INTERNAL_ROUTES`, excludes it from the
  compliance page count, and then asserts two things about it that no compliance
  page has to prove: it carries `noindex`, and no compliance page links to it. A
  carrier reviewer cannot walk from a policy page into an internal tool.
- It makes zero external requests. The Killua bolt and wordmark, and the display
  face, are embedded in the file. Nothing loads from Google or any CDN, so the
  page opens instantly on a call and adds no third-party host to this domain.

Three layouts, switchable from the top bar, over one shared set of data, so Nexa
can pick the shape their agents like without changing what GoHighLevel receives.
Booking links and the outcome webhook are pasted per browser via the gear icon
and are deliberately not committed here.

Consent is the only thing booking waits on. The qualification questions are a
prompt, not a barrier: whatever the caller will give is enough, anything still
blank is named under the form as a nudge, and the appointment can be made
regardless. The call is billed by the minute and an agent should never be
arguing with a form to get one on the calendar.

`npm run build && npm run verify:cockpit` walks a whole call in a real browser
and fails if any gate breaks. Playwright is not a dependency of this repo, on
purpose: it would put a browser download inside the Vercel build. Install it
globally to run that check.

## Out of scope for this repo

The GoHighLevel A2P submissions themselves, the WordPress site at killuaenergy.com,
and the WAVV dialer setup.
