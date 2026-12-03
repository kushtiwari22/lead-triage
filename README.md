# LeadDesk - Lead Intake & Triage

A small, explainable implementation of the Messy Lead Intake & Triage Pipeline assignment.

**Application:** https://lead-triage-kushagra.archedfjord64.chatgpt.site

**Public repository:** https://github.com/kushtiwari22/lead-triage

**Public ingestion API:** `POST https://lead-triage-kushagra.archedfjord64.chatgpt.site/api/ingest`

No login is required. This is a shared evaluation workspace; use sample data.

## What it does

- Accept a pasted inquiry with a source and three clickable presets.
- Upload CSV with `source,raw_text` and optional `external_id`; see each row's progress/errors and resume uploads.
- Receive leads through a public JSON webhook.
- Extract fields using Groq (`openai/gpt-oss-20b`), validate strictly, and preserve failed extraction for review.
- Check live email DNS/MX and company website HTTP status/title, with timeouts and alternate DNS resolution.
- Apply deterministic routing, inspect/edit review leads, approve or reject them.
- Deliver qualified/approved leads to a configured webhook, inspect status and retry failures.
- Store leads, batches, settings and audit events in persistent SQLite (D1).
- Filter/search, inspect full execution traces, and export the active view to CSV.

## Try the public API

Run this in Bash, Git Bash, or a terminal supporting backslash line continuations:

```bash
curl -i -X POST 'https://lead-triage-kushagra.archedfjord64.chatgpt.site/api/ingest' \
  -H 'Content-Type: application/json' \
  -d '{"source":"email","raw_text":"Hi, I am Sam from Cloudflare (cloudflare.com). Need invoice automation ASAP. Budget $8k. Contact sam@cloudflare.com"}'
```

PowerShell equivalent:

```powershell
$lead = @{
  source = 'email'
  raw_text = 'Hi, I am Sam from Cloudflare (cloudflare.com). Need invoice automation ASAP. Budget $8k. Contact sam@cloudflare.com'
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'https://lead-triage-kushagra.archedfjord64.chatgpt.site/api/ingest' -ContentType 'application/json' -Body $lead
```

The response includes `lead_id`, `status`, `extracted`, `enrichment`, and `routing_reason`, plus metadata. New leads return 201. Duplicates return 200; a duplicate still processing returns 202 and can be read from `/api/leads/<lead_id>`. Missing/empty/non-string `raw_text` returns a clear 400 JSON error.

## Run and verify locally

Requires Node.js 20 or later. Deployment does not require the evaluator to do this.

```bash
npm ci
cp .env.example .dev.vars
# Put your Groq key in .dev.vars (never commit it).
npm run build
npm test
npm run dev
```

Open `http://127.0.0.1:8787`. On Windows, use `Copy-Item .env.example .dev.vars` instead of `cp` if needed. Local data is stored in ignored `.local/leads.sqlite`. Production data is separate. Restart/rebuild after source changes. The development server rereads `.dev.vars` on each request.

`npm run check:live` uses your actual Groq key and real network lookups on sample messages. Automated `npm test` uses controlled external responses with a real in-memory SQLite database; it checks errors and does not spend API quota.

## Architecture

```text
Browser (HTML + CSS + JavaScript)
                 |
         JavaScript Worker API
          /       |        \
     Groq API  DNS/HTTPS   SQLite D1
                 |
        Qualified/approved lead
                 |
          Outbound webhook
```

There are no deployed application dependencies. Four development dependencies provide bundling, local SQLite, and migration generation. Backend code is grouped by purpose under `worker/`. See [the study guide](docs/STUDY_GUIDE.md) for a two-day reading plan and interview questions, and [DECISIONS.md](DECISIONS.md) for the trade-offs.

## Routing

| Status | Rule |
|---|---|
| REJECTED | Valid extraction identifies SPAM/UNKNOWN or input contains no actionable business request. |
| AUTO_QUALIFIED | SALES/PARTNERSHIP, confidence >= .75, email present, no failed live checks, non-personal email, and verified business email domain or live company website. |
| NEEDS_REVIEW | Extraction failure, low confidence, missing contact, personal email, support, or failed/unverified enrichment. |
| APPROVED | A reviewer edits/verifies a review lead and explicitly approves it. |

`PROCESSING` is a temporary visible execution state. Failed extraction always goes to review, even if the conservative fallback has UNKNOWN intent. Manual review reruns enrichment on the edited fields. Review actions use an atomic state change to avoid simultaneous approval.

## CSV and free-tier behavior

Download [examples/leads.csv](examples/leads.csv), or the sample CSV from the dashboard. Maximum: 100 rows and 500 KB. Headers are case-insensitive; a UTF-8 BOM, quoted commas, escaped quotes and multiline values are supported. Invalid rows are recorded separately. An unterminated quote makes the remainder of that record ambiguous; earlier records still run.

The browser processes one row at a time, while the backend reserves globally spaced Groq request slots (default 10 seconds). This is intentionally conservative, not a guarantee against every provider token quota. A 50-row file can take several minutes. Close/pause the tab and resume from Recent uploads. Failed provider calls produce reviewable leads instead of losing rows. There is no claim of unattended background processing.

## Outbound webhook

Open Webhook settings and paste a public receiver URL such as a webhook.site endpoint. Qualified/approved leads POST structured JSON with `event: lead.qualified` and a stable `Idempotency-Key: lead:<id>`. Slack and Discord get native text envelopes. HTTP failures/timeouts appear in the trace; use Retry webhook after fixing the destination. A missing destination is shown as NOT_CONFIGURED. Saving a destination does not replay old leads automatically: retry them explicitly.

Delivery is at-least-once after ambiguous network failures; the receiver should honor the idempotency key. The application prevents concurrent delivery attempts and skips already delivered leads. Outbound redirects are refused.

## Deployment and configuration

The included `.openai/hosting.json` identifies the Sites deployment and D1 `DB` binding. The build bundles UI assets and the Worker into `dist/server/index.js`; schema migrations live in `drizzle/` and are applied during publication. Sites provisions D1; a separate Render/Supabase account is unnecessary for this deployment. Data lives in D1, not an ephemeral filesystem.

Configure these server environment values through hosting secrets, then deploy the saved version:

| Name | Purpose |
|---|---|
| `GROQ_API_KEY` | Secret; never delivered to the browser. |
| `GROQ_MODEL` | Default `openai/gpt-oss-20b`. |
| `LLM_INTERVAL_MS` | Shared spacing between provider calls; default 10000, minimum 3000. |

For schema changes, edit `db/schema.ts`, run `npm run db:generate`, inspect/commit generated migrations, then build/publish. Never edit an already applied migration. Local SQLite uses the same migration SQL.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Database availability and whether an LLM secret is configured. |
| POST | `/api/ingest` | Ingest `{source,raw_text,external_id?}`. |
| GET | `/api/leads?status=NEEDS_REVIEW&q=clinic&offset=0` | Filter/search; 50 leads per page. |
| GET | `/api/leads/:id` | Lead and full audit trace. |
| POST | `/api/leads/:id/review` | `{action:"approve" or "reject",extracted:{...}}`. |
| POST | `/api/leads/:id/retry-extraction` | Rerun extraction for review/interrupted leads. |
| POST | `/api/leads/:id/retry-webhook` | Retry delivery for qualified/approved leads. |
| GET/POST | `/api/settings` | Read/set `{webhook_url}`. |
| POST | `/api/batches` | Upload `{filename,csv}`. |
| GET | `/api/batches` | Recent uploads. |
| GET | `/api/batches/:id` | Row progress/errors. |
| POST | `/api/batches/:id/process` | Lease/process at most one row. |
| GET | `/api/export?status=NEEDS_REVIEW&q=clinic` | Export current filter/search, up to 5000 leads. |

Server-to-server webhook callers need no cookies or login. Browser writes are same-origin; cross-origin browser requests are intentionally blocked. Domain verification establishes infrastructure rather than an individual inbox. Website refusal/timeouts are visible review reasons rather than fabricated success.

## Technical references

[Groq structured output](https://console.groq.com/docs/structured-outputs), [Groq rate limits](https://console.groq.com/docs/rate-limits), [Cloudflare D1](https://developers.cloudflare.com/d1/), [Google DNS JSON API](https://developers.google.com/speed/public-dns/docs/doh/json).
