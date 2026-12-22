# Three Pillars Legal: client portal

The client portal and firm desk for **clients.3pillarslegal.com**.

- **Clients:** sign in with an email code, choose a fixed-price quick service or describe their matter to the intake assistant, e-sign the engagement letter, pay fixed fees and invoices through Flutterwave, follow progress updates, ask the AI assistant about their own file, message the firm, book calls and manage their data.
- **Retainer clients:** Ask the firm: send any question or task, see what it costs before work starts, follow the monthly hours used, and get a completion card when a lawyer signs off.
- **Lawyers:** AI first pass on every enquiry, conflict check, fixed-fee quote, AI first draft started on payment, AI-drafted progress updates, four-point review checklist, partner sign-off and delivery, invoices and retainers, AI review tables, document requests with an AI first look at every client upload, automatic client reminders, and an AI quality page that logs and measures every AI answer (see the firm's AI policy).

Version 2.18 · 12 December 2026 (2.18: a Start here page shows new visitors the three ways to work with the firm, with a retainer finder that recommends a tier and shows the monthly fee. 2.17: 2.17: Nigerian public holidays no longer count as working days for due dates, call booking and client reminders; the firm keeps the list, including moon-dependent Muslim holidays, in Settings. 2.16.1: Ask your legal question added to the menu and the client overview. 2.16: Ask your legal question: written legal opinions, checked for scope and priced as simple or complex before the client commits, drafted by AI and signed off by a lawyer). Previous: version 2.15 · 12 December 2026 (Ask the firm for retainer clients: requests by portal, email or WhatsApp, AI sorting into lanes, a cost card before work starts, a monthly hours meter, a completion card and a client profile; retainer tiers; VAT stored on every invoice). Previous: version 2.14 · 8 December 2026 (enquiries are public: anyone can start one without an account and confirms their email only before the assistant reads it or it is sent; matters, billing and messages stay private to signed-in clients). Previous: version 2.13 · 8 December 2026 (two-step sign-in for the firm desk: emailed code plus an authenticator app, enforced by the database; partners can reset a colleague's). Previous: version 2.12 · 8 December 2026 (public fixed-price services page at /#services, with a Start link for each service; visitors answer the questions first and sign in only when they send). Previous: version 2.11 · 5 December 2026 (recorded welcome from the Founding Partner, with a written caption, works on iPhone and iPad; cookie, refund and acceptable use policies added; website and app policies at a flat ₦100,000 or US$100; Day, Night and Auto switch; calmer, lighter interface; privacy notice updated).

Start with **SETUP-GUIDE.md**.

```
public/              static site (Netlify publish folder)
netlify/functions/   server functions holding the secret keys
supabase/*.sql       database, row-level security, storage (run in the order in SETUP-GUIDE.md)
```

Local preview: `npm install`, then `npx netlify dev`. This needs the environment variables listed in SETUP-GUIDE.md.
