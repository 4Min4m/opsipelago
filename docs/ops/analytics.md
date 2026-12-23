# Analytics (visitor counter)

Step 134 (brief §4.14, decision D5). Opsipelago counts visits and a fixed list of events with
[GoatCounter](https://www.goatcounter.com): no cookies, no personal data, nothing a learner types. The Privacy page
lists the same events (it reads them from `src/counterEvents.ts`).

## How it works

- **Our own sender** (`src/counter.ts`), no GoatCounter script: each hit is one request to the `/count` endpoint
  in `COUNTER_URL` (`src/config/site.ts`), sent with `navigator.sendBeacon` (a `fetch` with `keepalive` as the
  fallback). The Content-Security-Policy allows that one origin in `connect-src` and `img-src`, and no script from
  another host (`scripts/lib/headers.ts`).
- **Parameters** (GoatCounter's documented, stable set, [help/pixel](https://www.goatcounter.com/help/pixel)):

  | Parameter | What we send |
  |---|---|
  | `p` | the page, reduced to its kind and lesson (`/lessons/linux-basics`), or the event name |
  | `t` | the page title, or the event's fixed title |
  | `e` | `true` for an event |
  | `r` | first page of a visit only: the referring **site** (origin, no path); nothing for our own pages |
  | `q` | first page of a visit only: the campaign tags of the address, and nothing else from it |
  | `b` | `153` when the browser is driven by WebDriver (GoatCounter's bot flag; such hits are dropped) |
  | `rnd` | a random cache buster |

  We send no screen size.
- **When it runs:** production builds only, and not with Do Not Track, Global Privacy Control or the opt-out
  (Privacy page and Profile → Settings). The opt-out is read before every hit: it applies at once.
- **Event titles** are a separate chunk (`src/counterEvents.ts`), fetched only when counting is on, so the first
  load does not carry them.

## Events

A name may carry one `:part`, always one of the app's own ids (`eventPath` drops anything that is not a plain
lower-case id, so free text can never be sent).

| Event | Sent when | `:part` |
|---|---|---|
| `first-visit-notice-dismissed` | "Got it" (or "Back up now") on the first-visit notice | — |
| `path-selected` | a career path is picked by hand (header select, map chips) | the roadmap id |
| `mission-started` | the first mission ever is opened (once per visit, while no mission is done) | `first` |
| `mission-completed` | any mission is completed | `first` for the first one, `milestone-10/50/100` at those counts |
| `boss-won` | a boss fight is won | — |
| `exam-started` | a practice exam or exam simulator starts (not a resumed sitting) | the exam id |
| `exam-finished` | it is scored | the exam id |
| `card-created` | the share sheet opens with an achievement card | `tier-1`…`tier-4` |
| `card-shared` | the card goes somewhere | `linkedin`, `x`, `bluesky`, `reddit`, `mastodon`, `telegram`, `whatsapp`, `download`, `copy-text`, `copy-link`, `device` |
| `progress-exported` | a backup file is downloaded | — |
| `progress-imported` | a backup file is imported | — |
| `progress-transferred` | progress arrives through a move link | — |
| `mistake-reported` | "Report a mistake" opens the email or the GitHub issue | — |
| `theme-changed` | the theme is changed by hand | — |

In GoatCounter's dashboard, events appear among the pages with their title; `mission-completed:first` against
`/` page views is the "visitors who finish a first mission" figure.

## Campaign tagging on inbound links

GoatCounter reads the campaign from `utm_campaign` (or `campaign`) and the source from `utm_source`, `ref`, `src`
or `source` ([help/campaigns](https://www.goatcounter.com/help/campaigns)); campaigns are created on first sight.
Tag every link we post ourselves, for example:

```
https://<site>/?utm_campaign=launch&utm_source=mastodon
https://<site>/paths/sre?utm_campaign=launch&utm_source=reddit
```

Use lower-case, short names: `launch`, `newsletter-2027-01`; sources: `linkedin`, `mastodon`, `reddit`,
`hackernews`, `github`. Share links made by the app (achievement cards) are not tagged: a learner's share is not
our campaign.

Once the first page is counted, the tags leave the address bar (step 200), so a bookmark or a copied address does not
carry them on. The page itself is counted without them, so tagged and untagged visits are one line in the dashboard.

## Adding an event

1. Add it to `EVENTS` in `src/counterEvents.ts` (name, fixed title, and `param` if it has a `:part`).
2. Call `countEvent('<name>', id?)` where it happens (UI code only).
3. `src/counter.test.ts` fails until the list and the call sites agree; the Privacy page lists it by itself.

## Checks

- `src/counter.test.ts`: the list, the call sites, ids only, campaign filtering, referrer reduction, the URL.
- `e2e/counter.e2e.ts`: the hits a visit sends (answered by Playwright, never reaching GoatCounter), the opt-out
  applying at once, the Privacy page's list. Every other e2e test is opted out by the shared fixture.
- If counting stops (GoatCounter down or changed): nothing in the app depends on it; see `RUNBOOK.md`.
