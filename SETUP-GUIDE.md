# Three Pillars Legal: client portal setup guide

**Live address:** https://clients.3pillarslegal.com
**For:** the developer setting up the portal, and the partner who approves each step.
**Stack:** Supabase (database, sign-in, file storage), Netlify (hosting and server functions), Flutterwave (payments), Anthropic API (AI first drafts) and Resend (email notifications).

Items marked **[VERIFY]** could not be confirmed from the provider's own documentation when this guide was written. Check each one before relying on it.

---

## 0. What's in this package

```
public/                     The portal people see
  index.html                Page shell (header, panes, footer)
  styles.css                Graphite & Laterite design, day and night themes
  config.js                 Supabase URL and public key   ← you edit this
  api.js                    Talks to Supabase and the server functions
  app.js                    The client portal and firm desk
  chase-core.js             Client reminder rules, shared with the scheduled job (section 15)
  reviews.js                Review tables on the firm desk
  kyc.js                    Client identity check and the firm's due diligence review
  vendor/                   pdf.js and mammoth (read PDF and Word text in the browser)
netlify/functions/          Server code (holds the secret keys)
  _lib.js                   Shared helpers: who is calling, audit log
  _playbooks.js             Drafting instructions for each matter type
  draft-background.js       Writes the AI first draft (runs up to 15 min)
  review-background.js      Fills review tables, one AI call per document
  _review.js                Review prompt, and the check that every quote is in the document
  create-payment.js         Opens Flutterwave checkout
  confirm-payment.js        Verifies a payment when the client returns
  flutterwave-webhook.js    Flutterwave's server-to-server confirmation
  _payments.js              Verifies with Flutterwave, then marks a matter paid
  notify.js                 Email alerts (they never contain confidential detail)
  zoom-meeting.js           Creates and cancels the Zoom meeting for a booked video call
  _ai.js                    AI first line: prompts, tier 3 rules, automatic pause, rate limits (section 13)
  ai-assistant.js           Client assistant: answers from the client's own file, or passes to a lawyer
  ai-intake.js              Intake assistant on New enquiry
  ai-update.js              Turns a lawyer's notes into a draft progress update
  triage-background.js      AI first pass on every new enquiry, for the lawyer
  retainer-invoices.mjs     Scheduled daily: raises retainer invoices on their billing day (section 14)
  chase-clients.mjs         Scheduled weekdays 09:00 Lagos: sends the day's client reminders (section 15)
  chase-run.js              "Send today's reminders" button on the firm desk (staff only)
  _chase.js                 Loads what the reminder rules need, posts and emails the reminders, logs them
  doc-check-background.js   AI first look at a document a client uploads, for the lawyer (section 15)
  _asks.js                  Ask the firm: AI triage into lanes, matching emails and phone numbers to clients (section 19)
  ask-triage-background.js  Sorts each new Ask the firm request and works out its cost card (section 19)
  ask-facts.js              Suggests client profile points when a lawyer signs off a request (section 19)
  inbound-email.js          Receives Ask the firm requests by email (section 19)
  whatsapp-webhook.js       Receives Ask the firm requests by WhatsApp (section 19)
  _opinion.js               Ask your legal question: how a question is sorted (section 20)
  ai-opinion.js             Sorts a question for a written opinion and records the sort for the price check (section 20)
  _email.js                 Shared email layout and sending
supabase/schema.sql         Database, security rules, storage bucket
supabase/reviews.sql        Review tables (run after schema.sql)
supabase/kyc.sql            Client due diligence / identity check (run after reviews.sql)
supabase/portal-v2.sql      Billing, general enquiries, progress updates and the AI log
supabase/portal-v2.1.sql    Reminders, document requests, the AI document check, quick services
supabase/portal-v2.12.sql   Two-step sign-in for the firm desk
supabase/portal-v2.15.sql   VAT stored on every invoice; Ask the firm for retainer clients
supabase/portal-v2.16.sql   Ask your legal question: written legal opinions at a fixed price
supabase/portal-v2.17.sql   Nigerian public holidays are not working days (run last)
netlify.toml                Build settings, scheduled jobs and security headers
package.json                Server dependencies (supabase-js 2.45.4; mammoth 1.8.0 reads Word files for the document check)
```

**How it fits together:** the browser only ever holds the *public* Supabase key. Row-level security in the database decides what each person can see. Clients see only their own matters and never see drafts, conflict notes or the review checklist. Anything involving a secret (Flutterwave, Anthropic, Resend, the Supabase service key) runs in a Netlify function.

---

## 1. Decide first (the partner)

| Decision | Why it matters |
|---|---|
| **Supabase region** | Client data is stored there. It decides what goes in section 7 of the privacy notice (international transfers under ss.41–43 NDPA 2023). There is no Nigerian region, so any choice is a cross-border transfer. Record the safeguard you rely on. |
| **Who are the lawyers and partners** | Only accounts you promote can see the firm desk. Only a *partner* can sign off a matter or change settings. |
| **Settings values** | Firm's registered address, complaints/privacy email, refund terms on early termination. The engagement letter cannot be sent until all three are filled in. |
| **Sender address for emails** | For example `portal@3pillarslegal.com`. It must be on a domain you can add DNS records to. |

---

## 2. Supabase

1. Create a new project at supabase.com in the region you chose.
2. **SQL Editor → New query →** paste all of `supabase/schema.sql` → **Run**. It creates every table, the security rules, the private `matter-files` bucket (20 MB limit) and live updates. Run it once, on a new project only.
   Then do the same with `supabase/reviews.sql`. It adds the review tables and a second private bucket, `review-files`, both visible to lawyers and partners only.
   Then `supabase/kyc.sql`. It adds the identity-check tables, a third private bucket, `kyc-files` (one folder per client), and a rule that stops an engagement letter being sent before due diligence is approved.
   Then `supabase/portal-v2.sql`. It adds invoices and retainers, general enquiries, progress updates, the AI log and the AI settings. Run it once; it starts the client assistant **switched off** (section 13).
   Then `supabase/portal-v2.1.sql`. It adds document requests, the reminder log, the AI document check and the quick-service price list (section 15). Client reminders start **switched on**.
   Then `supabase/portal-v2.12.sql`. From then on a lawyer or partner reaches the firm desk only after two-step sign-in (section 17).
   Then `supabase/portal-v2.15.sql`. It stores VAT separately on every invoice and adds Ask the firm for retainer clients (section 19). It is safe to run again.
   Then `supabase/portal-v2.16.sql`. It adds Ask your legal question (section 20). It is safe to run again.
   Then `supabase/portal-v2.17.sql`. Nigerian public holidays stop counting as working days (section 21). It is safe to run again.
3. **Authentication → Providers → Email:** make sure Email is enabled.
4. **Authentication → Email Templates → Magic Link.** Replace the body so it sends a six-digit code instead of a link. Supabase's documentation says to edit the Magic Link template and include `{{ .Token }}`. Suggested wording:

   ```html
   <h2>Your Three Pillars Legal sign-in code</h2>
   <p>Enter this code to sign in to your client portal:</p>
   <p style="font-size:28px;letter-spacing:6px"><b>{{ .Token }}</b></p>
   <p>If you didn't ask for this, you can ignore this email.</p>
   ```
5. **Authentication → URL Configuration:** set **Site URL** to `https://clients.3pillarslegal.com`.
6. **Authentication → SMTP:** Supabase's built-in email sender is for testing only. Connect a custom SMTP sender so sign-in codes reach clients. Resend offers SMTP, so you can reuse the account from step 5.
7. **Project Settings → API:** copy the **Project URL** and the **anon public** key into `public/config.js`. Keep the **service_role** key for Netlify only, and never put it in `public/`.
8. **Make yourself partner.** Sign in to the portal once (this creates your account), then run in the SQL Editor:

   ```sql
   update public.profiles set role = 'partner', full_name = 'Beverley Agbakoba-Onyejianya'
   where email = 'YOUR-EMAIL@3pillarslegal.com';
   ```
   Use `role = 'lawyer'` for associates. Lawyers can do everything except sign off and change settings.
9. **Backups:** confirm that daily backups are on for your plan. Before launch, test one restore.

---

## 3. Netlify

1. Put this folder in a private GitHub repository. In Netlify choose **Add new site → Import from Git** and pick the repository. `netlify.toml` already sets the publish folder (`public`) and the functions folder.
2. **Site configuration → Environment variables.** Add the following:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | Project URL from Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (secret) |
| `ANTHROPIC_API_KEY` | From console.anthropic.com (secret) |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` (optional; this is the default) |
| `ANTHROPIC_VERSION` | `2026-10-21` (optional; this is the default) |
| `FLW_SECRET_KEY` | Flutterwave secret key (start with the **test** key) |
| `FLW_WEBHOOK_HASH` | The secret hash you set in Flutterwave (step 4) |
| `FLW_WEBHOOK_HEADER` | `verif-hash` unless Flutterwave shows a different header name **[VERIFY]** |
| `RESEND_API_KEY` | From Resend (secret) |
| `FROM_EMAIL` | `Three Pillars Legal <portal@3pillarslegal.com>` |
| `FIRM_NOTIFY_EMAIL` | The inbox that hears about new requests, messages and bookings |
| `SITE_URL` | `https://clients.3pillarslegal.com` (no trailing slash) |
| `ZOOM_ACCOUNT_ID` | From the firm's Zoom Server-to-Server OAuth app (section 12) |
| `ZOOM_CLIENT_ID` | From the same app |
| `ZOOM_CLIENT_SECRET` | From the same app (secret) |
| `ZOOM_HOST_USER` | Email of the Zoom user who hosts client calls, e.g. the partner's Zoom login |
| `INTERNAL_FUNCTION_SECRET` | A random string of at least 32 characters (secret). Lets the payment code start the AI first draft when a fee is paid. Generate one with a password manager. |
| `INBOUND_EMAIL_SECRET` | Version 2.15. A random string of at least 32 characters (secret). Your email provider sends it with every inbound email (section 19). Leave unset until email requests are switched on; the function then refuses everything. |
| `WHATSAPP_VERIFY_TOKEN` | Version 2.15. Any random string you also type into Meta's webhook settings (section 19). |
| `WHATSAPP_APP_SECRET` | Version 2.15. The App Secret of the firm's Meta app (secret). Every WhatsApp message is checked against it before it is read (section 19). |
| `CHASE_SENDER_ID` | Optional. The profile id that client reminders are posted from. Leave it unset to use the partner account (section 15). |

3. **Background functions.** AI drafting and review tables run as Netlify *background functions* (`draft-background.js`, `review-background.js`). It can run for up to 15 minutes; ordinary functions time out after about 10 seconds, which is too short for a full draft. Background functions may not be included on every Netlify plan. Check the current plan page before you pick a plan **[VERIFY]**. Without them, "Generate AI first draft" and "Run review" will fail, but everything else will work. One review run handles up to about 200 documents; if a run hits the 15-minute limit, the unfinished documents show "stopped" after 20 minutes and can be re-run.
4. **Domain.** Go to **Domain management → Add a domain** and enter `clients.3pillarslegal.com`. At the company that runs DNS for 3pillarslegal.com, add the record Netlify shows you. For a subdomain this is normally a **CNAME** from `clients` to your site's `*.netlify.app` address. Copy the exact target from the Netlify screen **[VERIFY]**. Netlify then issues the HTTPS certificate automatically. The main website at 3pillarslegal.com is not affected.
5. Add a link on the main website, for example **Client login → https://clients.3pillarslegal.com**.

---

## 4. Flutterwave

1. Complete business verification (KYC) for Three Pillars Legal Services. Choose a settlement bank account. Your separation of client money from office money is a matter of firm accounting. The portal records each fee as "client money until delivery" and moves it to "earned" on delivery. Your accountant should mirror that in the books.
2. Start in **test mode** with the test secret key, then switch to the live key at launch.
3. **Settings → Webhooks:** set the URL to
   `https://clients.3pillarslegal.com/.netlify/functions/flutterwave-webhook`
   and set a **secret hash**. Put the same value in `FLW_WEBHOOK_HASH`.
4. Choose the payment methods clients will see (card, bank transfer, USSD and others) in the Flutterwave dashboard. The portal does not restrict them.
5. **How payments are trusted:** the portal never relies on the browser saying "paid". When the client returns, and again when the webhook arrives, the server asks Flutterwave's verify endpoint. It checks that the status is successful and that the currency and amount match the quote before marking the matter paid. Running the check twice is harmless.

---

## 5. Resend (email)

1. Add the domain `3pillarslegal.com` (or a subdomain such as `mail.3pillarslegal.com`) in Resend.
2. Add the DNS records Resend lists (SPF and DKIM; DMARC is recommended) at your DNS provider, and wait until Resend shows **Verified**.
3. Create an API key and put it in `RESEND_API_KEY`.

Notification emails say only that something is waiting and ask the person to sign in. They never contain matter details, drafts or documents.

---

## 6. Anthropic (AI first drafts and review tables)

1. Create an organisation at console.anthropic.com in the firm's name, add billing, and create an API key.
2. **Before any real client matter is drafted,** check the commercial terms on two points:
   - that API inputs and outputs are **not used for training**;
   - how long they are **retained**, and whether you qualify for zero data retention.
   Record what you find in the privacy notice (sections on AI and processors) and in your record of processing.
3. The drafting instructions are in `netlify/functions/_playbooks.js`. Every draft:
   - puts unknown facts in [SQUARE BRACKETS];
   - marks every statute it mentions with [VERIFY];
   - cites no case law;
   - ends with notes for the reviewing lawyer.

   No draft reaches a client until a partner ticks the four-point checklist and signs off. The database enforces this as well as the screen.

---

## 7. Review tables (firm desk → Reviews)

**What they do.** A lawyer uploads a batch of contracts (PDF, Word or text) and picks the questions: there are ready-made sets for player contracts, sponsorship agreements, NDAs and commercial contracts, or you can start blank. The AI fills a grid with one row per document and one column per question. Each answer comes with:
- the exact words it relied on;
- the clause or page where they appear;
- a confidence level.

**How answers are checked.**
- The server compares every quote with the document text. A quote that isn't in the document is flagged **Quote not found**, even if only one figure differs. Typical causes are a mis-transcribed or invented figure, or a passage the AI tidied up instead of copying exactly.
- Clicking an answer shows the quote highlighted in the surrounding document text. The lawyer then ticks **I've checked this against the document**. The database records who ticked it and when, and only the server can change an answer.
- The grid exports to CSV, which opens in Excel, including the quote, the quote check and the checked mark for every answer.

**Limits.**
- Text is read in the browser, so scanned PDFs show **No readable text** until they've been through OCR (text recognition).
- Very long documents are cut at 300,000 characters and marked **Long: partly reviewed**.

**Privacy and cost.**
- Review documents usually contain other people's personal data: players, counterparties, staff. Add this processing to the record of processing and the DPIA.
- Delete reviews when the work is done. Deleting a review removes its documents from storage.
- Document text goes to the Anthropic API only when someone presses **Run review**, under the terms checked in section 6.
- Each document is one API call, charged by its length. Large batches cost more, so watch usage in the Anthropic console.

---

## 8. Client due diligence (identity check)

**Why it's there.** Chapter 2 of the Rules of Professional Conduct for Legal Practitioners 2023 requires lawyers to:
- identify their clients;
- screen them against sanctions lists;
- treat politically exposed persons as a risk factor;
- assess the risk of each matter;
- obtain the source of funds where the risk is high;
- keep records for at least five years.

Whether the Money Laundering (Prevention and Prohibition) Act 2022 also applies to lawyers is disputed in the courts: compare *Abu Arome v CBN* (FHC, 2024) with *Agunkwu v First Bank* (Imo State HC, 2025). The portal is built to the RPC standard either way. Checked against the Rules as gazetted (Official Gazette No. 103, 6 June 2023; in force 1 January 2024): Chapter 2 runs from Rule 55 to Rule 72; Rule 58 sets the five-year record period; Rule 60 covers sanctions screening against the UN Consolidated List and the Nigerian Sanctions List; Rules 62 to 65 set the risk factors, including politically exposed persons (Rule 64).

**How it works.**
1. When the conflict check is cleared, the client is emailed and asked to confirm their identity in the portal.
   - Individuals give:
     - date of birth;
     - nationality;
     - address;
     - occupation;
     - photo ID;
     - proof of address.
   - Organisations give:
     - CAC details and documents;
     - directors;
     - beneficial owners holding 5% or more, with ID for each (the s.868 CAMA 2020 threshold);
     - the ID of the person instructing.
   - Every client answers a question about prominent public positions and signs a declaration.
2. A lawyer checks the documents, screens the client, directors and owners against the UN Security Council Consolidated List and the Nigeria Sanctions List (NIGSAC), and rates the matter's risk as low, medium or high, with a reason.
3. **High risk:** the client is asked where the funds come from and uploads evidence. Get a sworn declaration where the rules call for one.
4. **A partner approves.** Only then can the engagement letter and quote be sent. The database enforces this as well as the screen.
5. The identity confirmation is reused for the client's later matters for **12 months**. That period is a firm policy I chose, not a legal rule; change `interval '12 months'` in `kyc.sql` if you want a different one. Each new matter still gets its own risk rating.
6. **Possible sanctions match:** the lawyer presses "Possible sanctions match". This blocks the client until a partner deals with it. The portal does not freeze assets or file reports. Rule 60(4) requires the Firm to freeze the person's funds and assets at once and without prior notice, report to the NBA Anti-Money Laundering Committee, and file a suspicious transaction report through the Committee for the NFIU. Your AML policy should say who does each step.

**Privacy.**
- Identity documents sit in a private bucket. Clients can see only their own; staff can see all.
- Clients cannot change a record once it is submitted or approved.
- Section 2 of the privacy notice now lists what is collected, and section 8 the five-year minimum retention.
- Deleting identity records after the retention period is a manual task for now. Put it in the firm's records policy.

---

## 9. Launch checklist

**Before the first real client**
- [ ] Settings filled in on the firm desk: address, complaints email and refund terms.
- [ ] Call hours checked in Settings. The database starts with Monday to Friday, 10:00 to 13:00 Lagos time, 30-minute calls, so clients can book from day one. Untick every day to pause bookings.
- [ ] Privacy notice (updated 5 December 2026 for version 2.1: AI tools, document check, reminders, named processors and where they hold data). Placeholders still to complete: Supabase region, where Zoom processes the firm's meeting data, UK representative (if appointed), retention period and response period. Update `NOTICE_VERSION` when the final text is approved.
- [ ] `NOTICE_VERSION` and `LETTER_VERSION` at the top of `public/app.js` updated to the final dates.
- [ ] Engagement letter template reviewed line by line.
- [ ] The points below verified.
- [ ] Full test run in Flutterwave test mode: request → conflict check → quote → sign → pay → draft → sign-off → deliver.
- [ ] Every lawyer and partner account set up with a strong email password and two-step verification on that mailbox, because a sign-in code is only as safe as the inbox it goes to.
- [ ] Every lawyer and partner has set up two-step sign-in for the firm desk (section 17), ideally on two devices.
- [ ] Independent penetration test, or at least a security review of `schema.sql` and the functions.
- [ ] Data protection impact assessment completed (s.28 NDPA 2023), given AI processing and possible sensitive data.
- [ ] Breach response plan written, including the regulator notification deadline.
- [ ] Anti-money laundering policy written: who screens, who approves, how sanctions matches are handled, and how long identity records are kept (see section 8).
- [ ] A test client taken through the identity check: individual and organisation, low and high risk.
- [ ] AI first line (section 13): `INTERNAL_FUNCTION_SECRET` set; a test enquiry shows an AI first pass on the firm desk; a test payment in Flutterwave test mode starts the first draft; the client assistant stays **off** until the three conditions in section 13 are met.
- [ ] Billing (section 14): raise a test invoice, pay it in Flutterwave test mode, check the receipt; set up a test retainer with today's billing day and check the scheduled run raises one invoice, not two.
- [ ] Reminders, document requests and quick services (section 15): ask a test client for a document, upload it as the client, check the receipt and the AI first look; run the reminders from the Netlify Functions page (**Run now**) and check one message and one email per client; send a test NDA quick service in naira and in dollars and check the quote and the letter show the fee, VAT and total.
- [ ] Zoom test (section 12): book a video call as a test client, check the "Join on Zoom" button appears and the meeting shows in the host's Zoom account, then cancel and check the meeting is gone from Zoom.

**Legal points on the engagement letter (checked November 2026)**
- [ ] **Arbitration, clause 10.4.** The Lagos Multi-Door Courthouse accepts arbitrations (on a Notice of Arbitration or a Submission Agreement) and keeps a panel of arbitrators, but its website names no arbitration rules of its own. Confirm with its registry, or have the clause name the rules. (Not confirmed: whether the Arbitration Rules in the First Schedule to the Arbitration and Mediation Act 2023 apply by default.)
- [x] **Taxation of fees.** Under ss.16 to 18 Legal Practitioners Act, a client who applies within one month of a bill is entitled to have it taxed by the court, and no fee action can start until taxation ends. Clause 10.5 now says: "Nothing in this clause affects any right you have under the Legal Practitioners Act to have the Firm's charges taxed."
- [x] **E-signature.** s.17 Cybercrimes Act 2015 (amended in 2024) makes electronic signatures binding, and s.93 Evidence Act 2011 lets them be proved in any manner. The excluded documents (wills, family-law and court documents, and similar) do not include engagement letters. Keep the signed PDF, time stamp and fingerprint. (s.17 exclusions taken from secondary sources; the official text could not be fetched.)
- [ ] **Client money, clause 3.** Rule 23(2) RPC 2023 forbids mixing client money with the Firm's own. Because clause 3 treats upfront fees as client money until delivery, Flutterwave should settle into a separate client account, with the fee moved to the Firm's account on delivery.
- [x] **Breach deadline.** s.40(2) NDPA 2023 and GAID 2025 article 7(p): notify the Commission within 72 hours of becoming aware of a breach likely to put people at risk. Tell affected people immediately where the risk is high (s.40(3)). This applies to every controller, not only those of major importance.

---

## 10. Day-to-day

- **Clients** sign in at clients.3pillarslegal.com with their email and a six-digit code. They can:
  - start requests;
  - sign the engagement letter;
  - pay through Flutterwave;
  - upload documents and message their lawyer;
  - book calls;
  - manage their data choices.
- They can also pay invoices, ask the AI assistant about their own matters, and write to the firm in General enquiries.
- **Lawyers** sign in at the same address and are taken straight to the firm desk.
- **Every week** (the AI policy proposes every answer for the first three months): open **AI quality** on the firm desk and mark each AI answer and first pass.
- **Adding a lawyer:** they sign in once, then a partner runs the `update profiles` command in section 2 with `role = 'lawyer'`.
- **Audit trail:** every staff action and every client signature is recorded with a timestamp in the matter's audit trail.

---

## 11. Security notes for the developer

- Row-level security is on for every table. Clients reach other people's data only through `SECURITY DEFINER` functions, and each of those checks ownership first.
- Only a partner can move a matter to "signed", even through a direct database update. A trigger enforces this.
- Clients cannot change their own role. A trigger enforces this too.
- Files sit in a private bucket in one folder per matter, and are opened through signed links that expire after 60 seconds.
- Review tables, review documents and the `review-files` bucket are staff-only. A trigger stops lawyers from changing an AI answer or quote; they can only set or clear their own checked mark.
- pdf.js and mammoth are served from `/vendor`, so they run under the same strict Content Security Policy. pdf.js is told not to evaluate code (`isEvalSupported: false`).
- `netlify.toml` sets a strict Content Security Policy, HSTS, `X-Frame-Options: DENY` and related headers. If you add a new script source, add it to the policy.
- Never commit secret keys. Only `public/config.js` holds keys, and those two are public by design.
- Invoices, retainers and the AI log can't be written directly from the browser. Every change goes through a database function that checks the caller's role; moving client money to the firm (`earn_invoice`) is partner-only.
- The client assistant reads a client's facts on the server, with every query filtered to that client's id and matters. Clients can read their own assistant answers, never the AI first passes on their enquiries.
- `draft-background.js` accepts a call without a signed-in lawyer only when it carries `INTERNAL_FUNCTION_SECRET`, compared in constant time. It never overwrites a draft a lawyer has already started.
- AI calls are rate-limited per person (assistant 20 an hour, intake 10, update drafts 60). The `ai_usage` table holds only counts, no content.
- Version 2.1: `doc_requests` change only through `ask_document`, `set_doc_request` (staff) and the upload trigger, which ignores a request from another matter. `file_checks` (the AI first look) and `chasers` (the reminder log) are readable by staff only. `matter_files.receipt` is written by the server only; the database drops any receipt sent from the browser. A client can start one document check, on their own upload, within 15 minutes of uploading it (20 an hour at most); staff can re-run checks. `chase-run.js` is staff-only. Quick-service prices come from the `quick` settings row, never from the browser.

---

## 12. Zoom (video calls)

When a client books a **video call**, the portal creates a Zoom meeting on the firm's Zoom account and shows the client a **Join on Zoom** button under *Your upcoming calls*. Cancelling the call, by the client or the firm, deletes the Zoom meeting. Phone calls are unaffected.

**How it works.** `netlify/functions/zoom-meeting.js` uses a Zoom *Server-to-Server OAuth* app. It asks Zoom for a token (`POST https://zoom.us/oauth/token`, grant type `account_credentials`; tokens last one hour), then creates the meeting with `POST /v2/users/{ZOOM_HOST_USER}/meetings`. The join link is saved on the booking, where only that client and firm staff can read it. If Zoom is down, the booking still stands: the client sees "We'll send your Zoom link before the call", and a lawyer can press **Create Zoom link** on the call in the firm desk.

**Privacy choices built in.** The meeting is titled "Three Pillars Legal call" with no client name or topic, because titles show in the host's Zoom account and calendar. Waiting room on, join-before-host off, no automatic recording. Emails say the link is in the portal rather than carrying it.

**Set-up (needs someone with admin rights on the firm's Zoom account):**
1. Sign in at marketplace.zoom.us with the firm's Zoom account. Choose **Develop → Build App → Server-to-Server OAuth app** and name it "Three Pillars client portal".
2. From **App credentials**, copy the Account ID, Client ID and Client Secret into the Netlify variables `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET`.
3. Under **Information**, fill in the developer name and email (Zoom requires them to activate the app).
4. Under **Scopes**, add the scopes to create and delete meetings for users on the account. Zoom's error messages name `meeting:write:meeting:admin` for creating; search **Add Scopes** for the matching *delete meeting* admin scope **[VERIFY the exact names on the Scopes screen]**. Add nothing else.
5. **Activate** the app. Set `ZOOM_HOST_USER` to the email of the Zoom user who should host the calls.
6. Run the Zoom test in the launch checklist.

**Plan.** On Zoom's free Basic plan, meetings stop at 40 minutes. The default 30-minute calls fit, but a paid licence for the host avoids the limit if calls run long **[VERIFY current Zoom plans before buying]**. Zoom's developer pages don't say whether Server-to-Server apps need a paid plan; check when you create the app.

**Data protection.** Zoom becomes a processor of client personal data (name in the waiting room, call metadata). Add Zoom to the processors list in the privacy notice, and check Zoom's data processing terms and where its data is stored.

---

## 13. AI first line (the firm's AI policy, tiers 1 to 3)

The portal follows the firm's AI policy (Claude Doc "Three Pillars Legal AI Policy"). Keep the two in step: if the policy changes, change `netlify/functions/_ai.js`.

| What | Tier | Who finishes it | Where |
|---|---|---|---|
| Intake assistant on New enquiry | Client confirms | The client edits and sends it | `ai-intake.js` |
| AI first pass on every new enquiry: summary, urgency, names for the conflict check, what's needed to quote, draft follow-up questions | 2 | A lawyer; questions go to the client only when a lawyer sends them | `triage-background.js` |
| First draft when the fee is paid | 2 | A lawyer edits; a partner signs off | `draft-background.js` |
| Plain-English progress updates from a lawyer's notes | 2 | A lawyer publishes | `ai-update.js` |
| Client assistant: factual questions about the client's own matters, fees, invoices, documents and calls | 1 | The AI, reviewed afterwards in **AI quality** | `ai-assistant.js` |
| Advice, disputes, deadlines, complaints, distress, a request for a person, or anything the AI is unsure about | 3 | A lawyer, in General enquiries. These questions never reach the AI. | `_ai.js` (`T3_RULES`) |

**The client assistant starts switched off.** The AI policy says to switch it on only after:
1. the professional indemnity insurer has confirmed in writing that AI-assisted work is covered;
2. a data privacy impact assessment covers it (s.28 NDPA 2023);
3. a partner has checked the legal basis in the policy (Legal Practitioners Act ss.2(1) and 22(1)(a); RPC 2023 r.3) and the official NBA-SLP AI guidelines.

While it is off, clients can still type a question: it goes straight to a lawyer in General enquiries. A partner switches it on under **AI quality → Switch back on**.

**Automatic pause.** The server pauses the assistant after any answer a lawyer marks *Should have handed over*, or when answer accuracy or handover accuracy falls below 95% once at least 20 answers have been reviewed in the last 30 days. It stays paused until a partner switches it back on; only answers after that count.

**Records.** Every assistant question and answer, and every first pass, is saved in `ai_log` with what it relied on and how long it took. Keep them as part of the matter file for the firm's retention period **[VERIFY the retention period against the firm's schedule and RPC r.58]**.

**Data.** The assistant sends Anthropic only the asking client's own file facts and question. The intake assistant sends the client's description, which is not saved. Check Anthropic's commercial terms on training and retention (section 6) before switching anything on.

---

## 14. Billing: invoices and retainers

- **Fixed fees** are still paid through the matter, after the engagement letter is signed.
- **Invoices** (agreed extra work, disbursements) are raised on the firm desk under **Billing**. The database gives each its number (`3PL-INV-YYYY-NNN`) and the client gets an email. Clients pay on Flutterwave's page; the server verifies the payment before marking the invoice paid.
- **Client money.** A paid invoice is held as client money until a partner presses **Mark earned** (Rule 23(2) RPC 2023). Flutterwave should settle into the client account.
- **Retainers.** Set one up only once the client has signed retainer terms. `retainer-invoices.mjs` runs every day at 07:00 Lagos time and raises that month's invoice on the billing day (1 to 28). The database allows one retainer invoice per month, so a re-run or the manual button can't bill twice. Scheduled functions run only on the published site, not on previews, and have a 30-second limit (Netlify's documentation).

---

## 15. Client reminders, document requests, the AI document check and quick services (version 2.1)

Run `supabase/portal-v2.1.sql` after `portal-v2.sql`. Then `npm install` (it adds `mammoth`), and deploy.

**Client reminders.** Reminders cover only things the client has to do: a document a lawyer asked for, the engagement letter, the fixed fee, the source-of-funds question, the identity check, follow-up questions, invoices and next-day calls.
- **Timing.** They go out on working days (Monday to Friday, Lagos time). The first reminder is sent 2 working days after it becomes the client's turn, then every 3 working days, up to 3 reminders. Follow-up questions get up to 2 reminders, starting after 3 days. Invoices are reminded 3 days before the due date, on the due date, and 7 days late. Calls are reminded the day before.
- **Not responding.** After the last reminder, the desk shows the client under **Reminders → Not responding**, so that a lawyer can call or write personally.
- **What the client gets.** One message per client per day, in their General enquiries. Wording is fixed: no AI writes reminders. The client also gets an email that names the matter reference but no details, and asks them to sign in.
- **Schedule.** `chase-clients.mjs` runs at `0 8 * * 1-5`. Netlify runs schedules in UTC, so this is 09:00 Lagos time; Lagos (WAT, UTC+1) has no daylight saving. According to Netlify's documentation, scheduled functions run only on published deploys, can't be called by URL, and stop after 30 seconds. To test one, use **Run now** on the Functions page. The **Send today's reminders** button on the desk calls `chase-run.js` instead. The same once-a-day rule applies, so pressing it after the 09:00 run sends nothing twice.
- **Sender.** Reminders are posted in the name of the partner account. To use another account, set `CHASE_SENDER_ID` in Netlify to that profile's id.
- **Pausing and stopping.** Pause one matter with the **Automatic reminders** tick box. Stop one item with **Stop reminders**. Switch everything off under **Settings → Client reminders**.

**Document requests.**
- A lawyer asks for a named document from inside the matter. The client is told at once in Messages, and an upload button for it appears on their matter page.
- The database marks the request received when the client uploads against it, and records this in the audit log. A request can only be answered by an upload on the same matter.

**AI check on uploaded documents (AI policy tier 2).**
- Every client upload starts `doc-check-background.js`. PDFs and images go to the Anthropic API as they are, so scans are read too. Word files are converted to text first.
- Anthropic's documentation limits images to 10 MB once encoded. Larger images are skipped with a note to the lawyer. The portal's own 20 MB upload limit keeps PDFs well under Anthropic's request-size limit.
- The lawyer sees the AI first look in `file_checks`, which only lawyers and partners can read: document type, whether it matches the request, parties, dates, points to look at first, and anything that seems missing.
- The client sees only a factual receipt: pages, readable or not, and whether it looks like what was asked for. Only the server writes the receipt.
- Each check is logged in AI quality as **Document check**, so lawyers can mark it.
- This sends client documents to Anthropic, so the DPIA and the privacy notice must cover it before launch.

**Quick services (fixed price, ready within 24 hours of payment).**
- **Prices.** The price list is the `quick` row in `settings`, set by the Founding Partner on 5 December 2026:
  - NDA ₦150,000 / US$100
  - IP assignment ₦350,000 / US$350
  - Consultancy agreement ₦250,000 / US$250
  - Terms of use ₦100,000 / US$100
  - Privacy notice ₦100,000 / US$100
  - Cookie policy ₦100,000 / US$100
  - Refund and returns policy ₦100,000 / US$100
  - Acceptable use policy ₦100,000 / US$100
  - Founders agreement ₦250,000 / US$200
- **VAT.** VAT at 7.5% is added to every price, in both currencies.
- **What's included.** One round of revisions, and one round of negotiation with the other side if the client asks.
- **How the price is set.** The client chooses a service and currency. The server (`create_request`) works out the fee, VAT and total from the price list and never takes a price from the browser.
- **Checks and quote.** Conflict and identity checks still come first. The lawyer's quote is filled in and locked at the price. **Not standard: quote normally** drops the matter out of the fixed price and tells the client.
- **The 24 hours** run from verified payment. The desk shows the due time on the matter and in the queue.
- **Changing a price.** Edit the `quick` row in the Supabase table editor. (If `portal-v2.1.sql` was already run before 5 December 2026, set terms and privacy to 100000 / 100 there and add the cookies, refunds and aup entries from the file: website and app policies are a flat ₦100,000 or US$100. A service missing from the row is refused.) New requests use the new price; matters already sent keep theirs.
- **Flutterwave.** Dollar payments need USD enabled on the Flutterwave account. **[VERIFY]** with Flutterwave before taking a dollar payment.

**Recorded welcome (version 2.10).** When a client opens the portal, it plays the Founding Partner's recorded welcome, `public/welcome.mp3`, once per browser session. If the browser holds the sound back, it plays on the client's first tap. A speaker button beside the greeting replays it, and clients can switch it off in the sidebar or the footer. The firm desk stays silent. If `welcome.mp3` is missing, nothing shows and nothing plays, so the portal works without it. The earlier robotic browser voice has been removed.

## 16. Public fixed-price services page (version 2.12)

No new tables, functions or environment variables. Upload the new `public/` folder.

- `https://clients.3pillarslegal.com/#services` lists the nine fixed-price services with the price, VAT and total, in naira or US dollars. Anyone can open it without an account.
- Each service has its own link that opens its questions straight away: `/#start-nda`, `/#start-ip`, `/#start-consulting`, `/#start-founders`, `/#start-terms`, `/#start-privacy`, `/#start-cookies`, `/#start-refunds`, `/#start-aup`.
- A visitor who is not signed in answers the questions first. At the next step the portal asks for their email and the 6-digit code. Their answers are kept, and the request continues from the "About you" step after sign-in. Nothing is saved to the database until they press Send, which still requires sign-in, so row-level security is unchanged.
- The answers are held only in the open browser tab. If the visitor closes the tab before signing in, they start again.
- Prices on this page come from the same `QUICK` list as before. The server still prices every request from the `quick` row in `settings`, so if you change a price, change it in both places (see section 15).
- Link to it from the main website, for example a "Fixed-price documents" button pointing to `https://clients.3pillarslegal.com/#services`.

Test after deploying: in a private window, open `/#start-nda`, answer the questions, press Continue, sign in with a test email, check the answers are still there, and send. The request should show in the firm desk with the NDA price and the answers.

## 17. Two-step sign-in for the firm desk (version 2.13)

Firm accounts now need two things to open the firm desk: the six-digit code emailed to them, then a six-digit code from an authenticator app on their phone (Google Authenticator, Microsoft Authenticator, 1Password or similar). Clients are not affected: they still sign in with the emailed code only.

**To deploy**
1. **Supabase → Authentication → Multi-Factor:** check that TOTP (authenticator app) enrolment and verification are enabled. Supabase states TOTP is free and on by default, but confirm it on the project.
2. **SQL Editor:** run `supabase/portal-v2.12.sql`. It changes `is_staff()` and `is_partner()` so a lawyer or partner counts as staff only when their session has passed the second step (the token's `aal` claim is `aal2`). Every staff rule and staff-only function already uses those two checks, so the rule applies everywhere at once. It also adds `reset_two_step()` for partners.
3. Upload the new `public/` folder and the updated `netlify/functions/_lib.js` and `ai-assistant.js`, and deploy. The server functions apply the same rule: staff actions need a two-step session.

**First sign-in after the update.** Each lawyer or partner signs in with the emailed code as usual. The portal then shows "Set up two-step sign-in" with a QR code. They scan it with their authenticator app (or, on the same phone, tap "Open in authenticator app" or type the key), enter the code it shows, and the firm desk opens. From then on, every new sign-in asks for the authenticator code after the emailed one. Until the second step is done, the account sees nothing except its own profile; the database refuses everything else.

**Lost or changed phone**
- *A lawyer, or a second partner:* a partner opens **Settings → Two-step sign-in** and presses **Reset two-step sign-in** next to their name. They set it up again at their next sign-in. The reset is written to the audit log.
- *The only partner (Beverley):* nobody in the portal can reset the only partner, by design. The developer runs this in the Supabase SQL Editor, after confirming the request with Beverley by phone or in person:
  ```sql
  delete from auth.mfa_factors
  where user_id = (select id from auth.users where email = 'beverley@…');   -- her sign-in email
  ```
  Then she signs in and sets it up again.
- To avoid needing the developer, set the authenticator app up on a second device at the same time (scan the same QR code with both), or use an app that keeps an encrypted backup, such as 1Password or Microsoft Authenticator with cloud backup.

**Test after deploying.** Sign in with a staff account: you should get the set-up screen, not the firm desk. Enter a wrong code: refused. Enter the right one: the firm desk opens. Sign out and back in: it asks for the authenticator code. A client account should go straight to the client portal as before.

## 18. Public enquiries, private client dashboard (version 2.14)

No database changes. Upload the new `public/` folder.

- **Public (no account):** New enquiry (`/#client-new`), Fixed-price services (`/#services` and the `/#start-…` links), the privacy notice (Your data), and the sign-in page. Signed-out visitors see only these in the menu, plus "Client sign-in".
- **Private (signed-in clients only):** Overview, Matters, Billing and Messages. These are hidden from the menu until sign-in, and the database only ever returns a client's own records (unchanged).
- **When the email check happens:** a visitor writes their enquiry first. When they press "Organise my request" or "Skip and fill in the form", the portal asks them to confirm their email with the six-digit code. What they wrote is kept, and the assistant then runs automatically. The AI assistant and saving a request still need a signed-in account, so nothing is read by the AI or stored before the email is confirmed.
- **Book a call** still asks for the email code first, because it reserves a real slot in the diary.
- Link the main website's "Contact us" or "Make an enquiry" button to `https://clients.3pillarslegal.com/#client-new`.

Test after deploying: in a private window, open `/#client-new`, write a few sentences, press "Organise my request", sign in with a test email, and check the assistant's summary appears without retyping.

## 19. Ask the firm for retainer clients, and VAT on every invoice (version 2.15)

**What it does.** A client on a monthly retainer gets an **Ask the firm** page. They type a question or task (or email it, or send it on WhatsApp). The portal sorts it into one of four lanes (instant, drafted for review, lawyer-led, outside the retainer), estimates the lawyer hours and shows a **cost card** before any work starts:
- *Included:* the hours fit in what is left of the month's allowance. Work starts.
- *Over your monthly hours* or *Outside your retainer:* a lawyer prices it. The client sees the quote (fee + VAT) and presses **Accept and start**, which raises the invoice. Nothing starts without that acceptance.

When a lawyer signs off, the client gets a **completion card** (summary, changes, items reviewed, hours used, turnaround), the **hours meter** updates, and the points the lawyer ticks are added to the client's profile, which the client can see. Every request is reviewed by a lawyer before anything goes back to the client. The AI only sorts and suggests; it never replies to the client.

Retainers now carry a **tier** and **monthly hours**: Essential (5), Growth (15), General Counsel (30). The firm can change the hours on any retainer when it is set up. Hours run by Lagos calendar month. Retainers can now be in naira, US dollars or pounds.

**VAT.** Invoices now store the amount before VAT, the VAT and the rate, as well as the total. VAT is added to fees at the rate in the quick-services settings (7.5%); disbursements carry no VAT. Firm staff enter amounts before VAT everywhere.

**To deploy**
1. **SQL Editor:** run `supabase/portal-v2.15.sql`. It adds the VAT columns, the `asks`, `client_facts` and `inbound_unmatched` tables with their security rules, and the functions that do the work. It replaces `create_retainer` with a version that takes a tier and hours. It is safe to run more than once.
2. Upload the new `public/` folder (including `config.js`) and the `netlify/functions/` folder, and deploy.
3. Test in the portal first: set up a retainer for a test client, sign in as that client, send a request, and check the cost card appears within a minute. On the firm desk, open **Ask the firm**, send a quote on a test request, accept it as the client, and check the invoice shows the VAT.

Portal requests work as soon as steps 1 and 2 are done. Email and WhatsApp are optional and can be switched on later.

**Email requests (optional).** Any email service that can forward incoming mail to a web address as JSON will work; Postmark's inbound processing is one. The function accepts Postmark's format, or a simple `{ from, subject, text, messageId }`.
1. Set up an address such as `requests@3pillarslegal.com` with the provider's inbound processing. Follow the provider's current instructions for the DNS (MX) records.
2. Set the inbound webhook URL to `https://clients.3pillarslegal.com/.netlify/functions/inbound-email` and make it send a custom header `x-inbound-secret` with the value of `INBOUND_EMAIL_SECRET`. **[VERIFY]** that your provider can add a custom header; if it cannot, tell me and I will switch the check to a secret in the URL.
3. In `public/config.js`, set `askEmail: "requests@3pillarslegal.com"` so retainer clients see the address.
4. The sender is matched to a client by the email address on their portal account. Anything else (unknown sender, or no retainer) is held under **Ask the firm → Unknown senders** for the firm to assign or dismiss. Quoted history below the new message is cut off.
5. *Know the limit:* the "From" address of an email can be forged. Matching an address only files the request; a lawyer still reviews everything before work starts. Before acting on anything sensitive that arrived by email (payments, signatures, instructions to a third party), confirm it with the client another way.

**WhatsApp requests (optional).** This uses the WhatsApp Business Platform (Cloud API) from Meta.
1. In Meta for Developers, create an app with the WhatsApp product and register the firm's business number. Meta's business verification and display-name approval can take days, so start early. Meta charges per message a business *delivers* to a user. The portal only receives messages and never sends any, so it should not run up Meta message charges. Meta's pricing page says it changed some service and utility message pricing on 1 August and 1 October 2026: **[VERIFY]** the current page before going live, and again if the firm later starts replying on WhatsApp.
2. Webhook: callback URL `https://clients.3pillarslegal.com/.netlify/functions/whatsapp-webhook`, verify token = `WHATSAPP_VERIFY_TOKEN`. Subscribe to the **messages** field.
3. Copy the app's **App Secret** into `WHATSAPP_APP_SECRET`. Every message is checked against it before it is read; anything unsigned is refused.
4. In `public/config.js`, set `askWhatsApp` to the business number as clients should see it, for example `"+234 …"`.
5. The sender's number is matched to the phone number on the client's portal profile (Nigerian numbers starting 0 and +234 are treated as the same). If no client, or more than one client, has that number, the message is held under **Unknown senders**. Only text messages are taken for now; voice notes, photos and documents are not yet read (they are ignored, so ask clients to send files through the portal).
6. The portal never replies on WhatsApp. The client sees the cost card and the completion card in the portal.

**Test after deploying.** Send a test email from a client's address and from an unknown address: the first appears in the queue and is sorted within a minute; the second appears under Unknown senders. Do the same on WhatsApp. If a request stays at "Being sorted", open it and press **Run triage again**; if it still does not sort, check the function log for `ask-triage-background` (usually the Anthropic key or the AI settings).

**Not in this version:** voice notes, attachments by email or WhatsApp, and replies on WhatsApp.

## 20. Ask your legal question: written legal opinions (version 2.16)

**What it does.** **Ask your legal question** sits in the side menu (for anyone without a retainer), and as a banner on the client overview, the sign-in page, the New enquiry page and the Fixed-price services page. The page explains what people can ask (Nigerian law in the firm's areas, and the rules of sports bodies), what they get, and what the firm cannot take on. The person picks an area, writes the question and the background in general terms, names the other people involved (for the conflict check), and says how many pages of documents there are, who will rely on the opinion and whether they need it sooner.

They confirm their email first; then the server sorts the question:
- **Outside the firm's areas, or turning on foreign law:** the reply is *"Unfortunately, we do not practise in this area, and we recommend that you find a lawyer competent in that area"* (or the foreign-law version). Nothing can be sent.
- **Simple or complex:** the fixed price, VAT and turnaround appear at once. The person continues through the usual steps; the firm runs the conflict and identity checks and sends the engagement letter at that price, which cannot be changed in the browser. Once signed and paid, the AI prepares the first draft (the "opinion" playbook in `_playbooks.js`) and a lawyer does the second pass and signs it off. The firm desk shows the due date in working days.
- **Bigger than one opinion, or flagged** (unclear, high stakes, urgent, or for a bank, investor or regulator to rely on): it goes to a lawyer, who quotes in the usual way before anything is payable. The same happens whenever the AI is unavailable, so a question is never priced automatically without it.

**Prices** are in the `quick` settings row, under `opinion_simple` and `opinion_complex` (naira, US dollars, and `days` for the turnaround in working days). They were added as RECOMMENDED prices (simple ₦500,000 or US$400 in 3 working days; complex ₦1,500,000 or US$1,200 in 7 working days, + VAT). **Confirm or change them before launch**: edit the row in Supabase, and the same figures in `QUICK` in `public/app.js` (which the page displays).

**Why the price can't be tampered with.** The `ai-opinion` function records each sort in `opinion_sorts`. `create_request` only accepts an opinion price that matches a sort the server made for the same person in the last 24 hours, and each sort can be used once. A person can only read their own sorts; only the server writes them.

**To deploy**
1. **SQL Editor:** run `supabase/portal-v2.16.sql` (after `portal-v2.15.sql`).
2. Upload the new `public/` folder and `netlify/functions/` folder, and deploy. No new environment variables: it uses `ANTHROPIC_API_KEY`.
3. Test: as a test client, ask a sports question (priced), a family-law question (declined) and one marked for a bank to rely on (goes to a lawyer). On the firm desk, check the matter shows the fixed price, the engagement letter scope, and, once a test payment is made, a due date in working days.

**Know the limits.**
- Working days are Monday to Friday, without Nigerian public holidays (section 21).
- The conflict check, identity check and engagement letter stay with a lawyer, as for every matter.
- People are limited to 10 price checks an hour.

## 21. Nigerian public holidays are not working days (version 2.17)

**What it does.** Nigerian public holidays no longer count as working days anywhere in the portal:
- due dates counted in working days (written legal opinions);
- call booking: clients cannot book a call on a public holiday;
- client reminders: the scheduled reminders do not go out on a public holiday, and holidays are not counted when working out when a reminder is due.

**Keeping the list up to date.** The list is in **Settings → Public holidays** on the firm desk (partners only, because it changes the 'holidays' setting). It starts with the holidays from 25 December 2026 to 28 December 2027.
- Holidays under the Public Holidays Act (New Year's Day, Good Friday, Easter Monday, Workers' Day, Democracy Day, Independence Day, Christmas Day and Boxing Day) are listed as confirmed.
- Muslim holidays (Eid-el-Fitr, Eid-el-Kabir, Eid-el-Maulud) depend on the sighting of the moon. They start as **Tentative** on the most likely date. When the Federal Government (Ministry of Interior) announces the dates, press **Confirm**, or **Remove** the tentative day and **Add** the announced one.
- When a holiday falls on a weekend, the Government usually declares the next working day a holiday. Those days are listed as tentative too.
- The President can also declare a special public holiday at short notice. Add it with **Add holiday**.
- A tentative day counts as a holiday until it is confirmed or removed, so due dates err on the side of the client. Three weeks before a tentative day, a reminder appears at the top of the list.
- Add the next year's holidays before the end of the year.

**To deploy.** Run `supabase/portal-v2.17.sql` (after `portal-v2.16.sql`), then deploy the new `public/` and `netlify/functions/` folders. Running the SQL again never overwrites a list the firm has edited.

**Check after deploying.** In Settings, confirm the list shows. As a test client, open Book a call and check that 25 and 28 December 2026 are not offered.

## 22. Start here: the front door (version 2.18)

**What it does.** A first-time visitor who opens the portal (with no page in the address) lands on **Start here**, which sets out three paths:
1. **One-off work:** fixed-price documents, Ask your legal question (written opinions), or "Something else" for a quoted fixed fee.
2. **Monthly retainer (fractional general counsel):** "Find my retainer and fee" asks who the retainer is for (a start-up, an established business, or a group of companies with the number of active and dormant companies), how often they need help, what they mostly need, and whether the business is foreign-owned or foreign-funded. It recommends a tier, shows all tiers with the monthly fee, VAT and hours, and lets the client request one.
3. **Talk it through first:** book a call.

A signed-in client who opens the portal goes straight to their overview. **Start here** stays in the side menu for anyone without a retainer, and the "New enquiry" button opens it.

**Retainer fees shown** (before VAT; RECOMMENDED, awaiting the Founding Partner's confirmation; edit `RET_TIERS` and `RET_SUB` in `public/app.js` to change them):
- Essential: ₦1,000,000 or US$750 a month, 5 hours.
- Growth: ₦3,000,000 or US$2,500 a month, 15 hours.
- General Counsel: ₦6,000,000 or US$4,500 a month, 30 hours.
- Groups: each active company besides the parent adds ₦1,000,000 or US$750 and 5 hours to a shared pool. Groups start at Growth. Dormant or holding companies pay a yearly company secretarial fee, quoted with the engagement letter.
- US dollar fees are shown only to foreign-owned or foreign-funded businesses.
Other allowances (response times, document and review counts, meetings) are not shown until they are confirmed.

**What happens to a retainer request.** It arrives as an ordinary enquiry of the type "Monthly retainer", with the client's answers and the fee they saw in the instructions. Run the conflict and identity checks as usual. At the quote step the firm desk does not offer a fixed-fee quote: send the retainer engagement letter, then set up the retainer in **Billing** with the same tier, hours and monthly fee.

**To deploy.** No SQL. Deploy the new `public/` folder.

**Before going live.** If the retainer fees are published on the public portal, check them against Rule 39 of the Rules of Professional Conduct 2023 (advertising), as for the other public prices.

