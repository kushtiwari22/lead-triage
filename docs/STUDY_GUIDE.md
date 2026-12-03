# Understand LeadDesk in two days

## Your 30-second explanation

"LeadDesk accepts messy business inquiries from a form, a CSV file, or an API. A language model extracts useful fields. My backend validates those fields, checks the email domain and company website using live requests, and applies fixed rules. Clear business leads qualify automatically; uncertain cases go to a human review queue. Qualified or approved leads are delivered to a configurable webhook. SQLite stores the data and every important processing step."

## The flow to remember

```text
Text / CSV row / public webhook
        |
Validate input and check duplicates
        |
Save the original message in the database
        |
Groq extracts JSON -> backend validates and grounds the facts
        |
Live email DNS + company website check
        |
Deterministic routing
    /            |              \
Qualified     Needs review     Rejected
    |         edit + approve
    |             |
    +------ outbound webhook

Every stage writes an audit entry.
```

## Day 1: inputs, extraction, checks (about 4 hours)

1. **45 minutes: JavaScript basics.** An object groups named values; an array is a list. `null` means missing. `async` functions return promises; `await` waits without blocking all other requests. `try/catch` handles failure. Read `worker/validation.js` slowly.
2. **45 minutes: HTTP and APIs.** A GET reads, a POST submits. JSON is the text format for structured data. Status 201 means created, 200 means success/existing duplicate, 202 means a duplicate is still processing, 400 means bad input. Read `worker/index.js`; find `/api/ingest`. Try the README curl command.
3. **45 minutes: the AI step.** Read `worker/extraction.js`. A system prompt defines extraction rules. The raw message is supplied as data. A JSON schema describes keys and types. Independent JavaScript validation checks the answer again. Missing facts become null. Two failed attempts lead to a safe review fallback. The secret is available only in backend environment variables.
4. **45 minutes: live checks.** Read `worker/enrichment.js`. A domain is the part after `@`. MX records name mail servers; address records show that a domain resolves. A null MX says the domain accepts no email. An HTTP website request returns a status and HTML title. A timeout stops a slow request. These checks do not prove that an individual inbox exists.
5. **60 minutes: follow one lead.** Use a sample. Open its details and expand every trace event. Compare the original message, extracted JSON, live checks and final reason. Explain why a Gmail inquiry needs review and spam is rejected.

## Day 2: storage, decisions, delivery (about 4 hours)

1. **45 minutes: SQL.** A table stores rows. `INSERT` adds, `SELECT` reads, `UPDATE` changes. `WHERE` chooses matching rows. Bound `?` parameters keep values separate from SQL code. Read `db/schema.ts` for the table layout, then `worker/store.js` for the queries. D1 is hosted SQLite. SQL.js provides real SQLite locally.
2. **45 minutes: routing.** Read `routeLead` in `worker/validation.js`. Learn the order: failed extraction -> review; spam/irrelevant -> reject; support -> review; confidence below .75 -> review; missing email -> review; personal email -> review; failed checks -> review; verified sales/partnership -> qualify. Human approval is a separate explicit action.
3. **45 minutes: duplicates and CSV.** Read `ingest` in `worker/pipeline.js` and `worker/csv.js`. A SHA-256 fingerprint is a repeatable identifier derived from the text. A unique database constraint prevents two simultaneous submissions creating two leads. CSV rows run one at a time, with persisted progress and per-row errors. A lease is a temporary claim that expires after an interrupted request.
4. **45 minutes: outbound delivery.** A webhook is an HTTP POST sent to another system when an event happens. Read `deliverWebhook`. Only qualified/approved leads are sent. Failed delivery does not lose the lead. Retry is manual. A stable Idempotency-Key helps the receiving system avoid duplicates after uncertain network outcomes. Outbound settings are shared because this is an open evaluation workspace.
5. **60 minutes: rehearse.** Follow the demo below, read DECISIONS.md, and explain each decision using your own words. Run `npm test`. Pick one test and explain the failure it prevents.

## Five-minute submission demo

1. Open the public URL without logging in. Explain the overview counters.
2. Try Business, process it, and inspect its live checks. A blocked company website can correctly send it to review; explain its routing reason.
3. Try Incomplete. Edit the fields and approve. Configure your own webhook receiver first if you want to show successful delivery.
4. Submit the same message again. Show that the lead ID stays the same and a duplicate audit event appears.
5. Upload the sample CSV. Show each row's result and the persisted upload history.
6. Send the curl request. Show the API response and new dashboard entry.
7. Filter the dashboard, export CSV, and open the downloaded file.
8. In details, show the original message, extracted JSON, routing reason, timestamps and outbound status.

## Questions you should be ready to answer

**Why not let the model decide qualification?** The model interprets text. Backend rules make routing repeatable, inspectable, and easy to change.

**Why validate JSON if the provider promises structured output?** Valid shape is only one layer. The backend still checks ranges, missing-field consistency, usable domains, and whether facts occur in the input.

**What if Groq is down?** We save first, retry once, then use a clearly labeled fallback and route to review. No fabricated enrichment is used.

**What is confidence?** A model-provided extraction reliability estimate. It is an imperfect signal, so qualification also needs contact information and live checks.

**Why SQLite?** This is a small assignment with straightforward rows and queries. It persists data without a separate database server to operate.

**Why a database unique constraint?** Checking then inserting in separate steps can race. The database rejects a second identical fingerprint atomically.

**Why process CSV slowly?** Free APIs have request and token limits. Serial processing and a shared request reservation are simple to understand. Provider limits can still be reached, and those outcomes are surfaced honestly.

**Why does processing pause if the tab closes?** The browser drives one backend request per row. The database retains progress, so Resume continues it. A durable background queue is the next improvement, not a hidden feature claim.

**Is delivery exactly once?** No network client can guarantee that after an ambiguous timeout. We prevent simultaneous local deliveries and use an idempotency key; the receiver must deduplicate too.

**How do you prevent SSRF?** Restrict protocols/ports, reject IP literals, verify that DNS answers are public, and validate redirects. A separate pinned egress proxy is a stronger future defense against DNS rebinding.

**What does a real failure look like?** Read the resolver failure in DECISIONS.md. You can also disconnect a webhook receiver, see FAILED delivery, restore it, and retry.

**What would you change for production?** Durable background jobs, stronger shared request/token budgets, protected administrative settings, signed webhook requests, retention controls and hardened outbound networking.

## File map

| File | What to learn |
|---|---|
| `web/index.html` | Page structure and forms |
| `web/style.css` | Appearance and responsive layout |
| `web/app.js` | Browser events, fetch requests, dashboard rendering |
| `worker/index.js` | API endpoints and HTTP errors |
| `worker/validation.js` | Input/schema validation and routing rules |
| `worker/extraction.js` | Prompt, Groq call, retries and fallback |
| `worker/enrichment.js` | Live DNS/HTTP checks and URL protection |
| `worker/pipeline.js` | Save -> extract -> enrich -> route -> deliver |
| `worker/csv.js` | CSV parsing, batch progression and export |
| `worker/store.js` | Small database helpers and rate reservations |
| `db/schema.ts` | Database layout for migration generation |
| `tests/pipeline.test.js` | Failure cases verified by automated tests |

Study the business flow first. You do not need to memorize the CSS, build helpers, or SQLite adapter to explain the application.
