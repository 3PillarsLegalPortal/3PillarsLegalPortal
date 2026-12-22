// Client reminders ("chasing"): the rules, shared by the firm desk (browser) and the scheduled job (server),
// so both always agree on what is due. Fixed wording; no AI writes reminders.
// Rules: working days (Mon–Fri, Lagos time). First reminder 2 working days after it became the client's turn,
// then every 3 working days, at most 3. Unanswered questions: from 3 days, at most 2. Invoices: 3 fixed points
// (3 days before due, on the due date, 7 days late). Calls: the day before. Then a lawyer follows up in person.
(function (root) {
  const RULE = { first: 2, every: 3, max: 3 };
  const TZ = "Africa/Lagos";
  const lower = (s) => String(s || "").trim().toLowerCase();
  const lagosYMD = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: TZ });
  const lagosDow = (d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Date(d).toLocaleDateString("en-GB", { timeZone: TZ, weekday: "short" }));
  // Nigerian public holidays (YYYY-MM-DD, Lagos dates) from the 'holidays' setting; they are not working days.
  let HOLIDAYS = new Set();
  const setHolidays = (dates) => { HOLIDAYS = new Set((dates || []).map(String)); };
  const isHolidayDate = (d) => HOLIDAYS.has(lagosYMD(d));
  function workdaysSince(iso, now) {
    const t = Date.parse(iso); if (!t) return 0;
    now = now || Date.now();
    let n = 0;
    for (let d = new Date(t); lagosYMD(d) < lagosYMD(now) && n < 400;) { d = new Date(d.getTime() + 864e5); const w = lagosDow(d); if (w >= 1 && w <= 5 && !isHolidayDate(d)) n++; }
    return n;
  }
  const isWorkday = (now) => { const w = lagosDow(now || Date.now()); return w >= 1 && w <= 5 && !isHolidayDate(now || Date.now()); };
  const money = (amt, cur) => {
    const n = Number(amt);
    try { return new Intl.NumberFormat(cur === "GBP" ? "en-GB" : "en-NG", { style: "currency", currency: cur || "NGN", minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n); }
    catch (_) { return `${cur || "NGN"} ${amt}`; }
  };
  const day = (iso) => iso ? new Date(String(iso).length === 10 ? iso + "T12:00:00Z" : iso).toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }) : "";
  const shortDay = (iso) => iso ? new Date(String(iso).length === 10 ? iso + "T12:00:00Z" : iso).toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "short" }) : "";
  const time = (iso) => new Date(iso).toLocaleString("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const firstName = (n) => { const f = String(n || "").trim().split(/\s+/)[0] || ""; return f.includes("@") ? "" : f; };
  const NEEDS_ID = ["none", "draft", "returned", "expired"];

  // d: { matters, invoices, bookings, kycState(email) -> state, labelOf(type) -> label, now }
  // Matters carry: id, ref, email, client, type, stage, quote, engagement, payment, sof, triage, messages[{from,at}],
  // conflictClearedAt, createdAt, chasePaused, docRequests[{id,title,note,dueAt,status,askedAt}].
  function items(d) {
    const out = [], now = d.now || Date.now();
    const add = (o) => out.push({ rule: RULE, ...o, clientEmail: lower(o.clientEmail) });
    for (const m of d.matters || []) {
      if (!m.email) continue;
      const base = { clientEmail: m.email, clientName: m.client, matterId: m.id, ref: m.ref || "", paused: !!m.chasePaused };
      const lab = String(d.labelOf(m.type) || "matter").toLowerCase();
      for (const r of (m.docRequests || []).filter(r => r.status === "open"))
        add({ ...base, key: `doc:${m.id}:${r.id}`, kind: "doc", since: r.askedAt, label: `Upload: ${r.title} (${m.ref}${r.dueAt ? `, needed by ${shortDay(r.dueAt)}` : ""})`, mail: `send us a document your lawyer asked for (${m.ref})` });
      if (m.stage === "quoted" && !(m.engagement && m.engagement.signedAt) && m.quote && m.quote.sentAt)
        add({ ...base, key: `sign:${m.id}`, kind: "sign", since: m.quote.sentAt, label: `Sign your engagement letter for your ${lab} (${m.ref})`, mail: `sign your engagement letter (${m.ref})` });
      if (m.stage === "quoted" && m.engagement && m.engagement.signedAt && !(m.payment && m.payment.status === "paid"))
        add({ ...base, key: `pay:${m.id}`, kind: "pay", since: m.engagement.signedAt, label: `Pay the fixed fee of ${money(m.quote.amount, m.quote.currency)} for your ${lab} (${m.ref}) so work can start`, mail: `pay the fixed fee so work can start (${m.ref})` });
      if (m.stage === "quote" && m.sof && m.sof.requestedAt && !m.sof.approvedAt && (!m.sof.submittedAt || m.sof.returnedAt))
        add({ ...base, key: `sof:${m.id}:${m.sof.returnedAt || m.sof.requestedAt}`, kind: "sof", since: m.sof.returnedAt || m.sof.requestedAt, label: `Tell us where the funds for ${m.ref} come from`, mail: `complete a short source-of-funds question (${m.ref})` });
      const t = m.triage;
      if (t && t.questionsSentAt && !["declined", "delivered"].includes(m.stage) && !(m.messages || []).some(x => x.from === "client" && x.at > t.questionsSentAt))
        add({ ...base, key: `questions:${m.id}`, kind: "questions", since: t.questionsSentAt, rule: { first: 3, every: 3, max: 2 }, label: `Answer your lawyer's questions about your ${lab} (${m.ref}), so we can send your quote`, mail: `answer a few questions from your lawyer (${m.ref})` });
    }
    // Identity check: once per client, while a matter waits on it.
    const seen = new Set();
    for (const m of (d.matters || []).filter(m => m.stage === "quote" && m.email)) {
      const em = lower(m.email); if (seen.has(em)) continue;
      const s = d.kycState(em);
      if (!NEEDS_ID.includes(s)) continue;
      seen.add(em);
      add({ clientEmail: m.email, clientName: m.client, matterId: m.id, ref: m.ref || "", paused: !!m.chasePaused, key: `kyc:${em}:${s}`, kind: "kyc", since: m.conflictClearedAt || m.createdAt,
        label: s === "expired" ? "Re-confirm your identity details (they have expired)" : s === "returned" ? "Update your identity details (your lawyer asked for changes)" : "Confirm your identity, so we can send your engagement letter", mail: "complete the identity check" });
    }
    // Invoices: three fixed points, not the working-day cadence.
    for (const i of (d.invoices || []).filter(i => i.status === "due" && i.dueAt)) {
      const m = (d.matters || []).find(x => x.id === i.matterId);
      const due = Date.parse(i.dueAt), D = 864e5, label = `Pay invoice ${i.no}: ${i.description}, ${money(i.amount, i.currency)}`;
      const base = { clientEmail: i.clientEmail, clientName: i.clientName, matterId: i.matterId || null, ref: i.no, paused: !!(m && m.chasePaused), kind: "invoice", once: true };
      if (now >= due - 3 * D && now < due) add({ ...base, key: `inv:${i.id}:soon`, since: i.issuedAt, label: `${label}, due ${day(i.dueAt)}`, mail: `invoice ${i.no} is due on ${day(i.dueAt)}` });
      if (now >= due && now < due + 7 * D) add({ ...base, key: `inv:${i.id}:due`, since: i.issuedAt, label: `${label}, due now`, mail: `invoice ${i.no} is due` });
      if (now >= due + 7 * D) add({ ...base, key: `inv:${i.id}:late`, since: i.dueAt, label: `${label}, now overdue`, mail: `invoice ${i.no} is overdue`, lastOne: true });
    }
    // Calls: a reminder the day before.
    for (const b of (d.bookings || []).filter(b => b.status === "booked" && Date.parse(b.at) > now)) {
      if (lagosYMD(now + 864e5) === lagosYMD(b.at))
        add({ clientEmail: b.clientEmail, clientName: b.clientName, matterId: null, ref: "", paused: false, kind: "call", once: true, key: `call:${b.id}`, since: b.createdAt || b.at,
          label: `Your ${String(b.mode || "call").toLowerCase()} with Three Pillars Legal is tomorrow, ${time(b.at)} Lagos time`, mail: `your call with us is tomorrow, ${time(b.at)} Lagos time` });
    }
    return out;
  }

  // d also carries: chasers [{ clientEmail, at, kind: "sent"|"stop", keys: [..] }], on (reminders switched on)
  // status: due | waiting | sent | escalated (not responding) | paused
  function state(d) {
    const now = d.now || Date.now();
    const log = d.chasers || [];
    const stopped = new Set(log.filter(c => c.kind === "stop").flatMap(c => c.keys || []));
    return items(d).filter(it => !stopped.has(it.key)).map(it => {
      const sent = log.filter(c => c.kind === "sent" && (c.keys || []).includes(it.key)).map(c => c.at).sort();
      const last = sent[sent.length - 1] || null;
      let status;
      if (it.once) status = sent.length ? (it.lastOne && workdaysSince(last, now) >= 5 ? "escalated" : "sent") : "due";
      else if (sent.length >= it.rule.max) status = workdaysSince(last, now) >= it.rule.every ? "escalated" : "sent";
      else if (workdaysSince(it.since, now) < it.rule.first) status = "waiting";
      else status = !last || workdaysSince(last, now) >= it.rule.every ? "due" : "sent";
      if (status === "due" && (it.paused || d.on === false)) status = "paused";
      return { ...it, sent, last, status };
    });
  }

  // One message per client per run, grouped from the items that are due.
  function batches(st, sentTodayEmails) {
    const by = {};
    for (const i of st.filter(i => i.status === "due")) {
      if (sentTodayEmails && sentTodayEmails.has(i.clientEmail)) continue;   // one message per client per day
      (by[i.clientEmail] = by[i.clientEmail] || []).push(i);
    }
    return Object.entries(by).map(([email, list]) => ({ email, name: list[0].clientName || email, items: list }));
  }

  function text(name, list) {
    const first = firstName(name);
    return ["Automatic reminder from Three Pillars Legal", "",
      `${first ? "Hello " + first + ", a" : "A"} quick reminder of ${list.length === 1 ? "something" : list.length + " things"} we need from you:`,
      ...list.map(i => `• ${i.label}.`), "",
      `You can do ${list.length === 1 ? "this" : "each of these"} here in the portal. If anything has changed, or you have a question, just reply to this message and a lawyer will answer.`].join("\n");
  }

  const api = { RULE, items, state, batches, text, workdaysSince, isWorkday, lagosYMD, money, setHolidays };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CHASE = api;
})(typeof window !== "undefined" ? window : globalThis);
