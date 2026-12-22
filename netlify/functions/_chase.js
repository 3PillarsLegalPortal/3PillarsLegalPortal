// Client reminders on the server: loads what the rules need (service role), works out what is due with the
// same rules the firm desk uses (public/chase-core.js), posts one message per client in General enquiries,
// emails them a sign-in nudge with no confidential detail, and logs it.
const CHASE = require("../../public/chase-core.js");
const { admin, audit } = require("./_lib");
const { wrap, send, esc } = require("./_email");
const { PLAYBOOKS } = require("./_playbooks");

const KYC_VALID_MONTHS = 12;   // keep in step with public/kyc.js
const lower = (s) => String(s || "").trim().toLowerCase();
const labelOf = (k) => (PLAYBOOKS[k] || {}).label || "matter";

function kycStateOf(rec) {
  if (!rec || !rec.status) return "none";
  if (rec.status === "approved") {
    const d = new Date(rec.approved_at); d.setMonth(d.getMonth() + KYC_VALID_MONTHS);
    return d.getTime() < Date.now() ? "expired" : "approved";
  }
  return rec.status;
}

async function load() {
  const since = new Date(Date.now() - 120 * 864e5).toISOString();
  const open = ["intake", "quote", "quoted", "drafting", "review", "signed"];
  const [mR, iR, pR, kR, invR, bR, cR, sR] = await Promise.all([
    admin.from("matters").select("id, ref, client_id, client_name, email, type, stage, quote, engagement, payment, sof, chase_paused, created_at").in("stage", open),
    admin.from("matter_internal").select("matter_id, triage"),
    admin.from("profiles").select("id, email, full_name, role"),
    admin.from("kyc").select("client_id, status, approved_at"),
    admin.from("invoices").select("id, no, client_id, matter_id, description, amount, currency, status, due_at, issued_at").eq("status", "due"),
    admin.from("bookings").select("id, client_id, client_name, client_email, starts_at, mode, status, created_at").eq("status", "booked").gt("starts_at", new Date().toISOString()),
    admin.from("chasers").select("client_id, kind, keys, created_at").gte("created_at", since),
    admin.from("settings").select("value").eq("key", "chasing").maybeSingle()
  ]);
  for (const r of [mR, iR, pR, kR, invR, bR, cR]) if (r.error) throw r.error;
  const ms = mR.data || [];
  const ids = ms.map(m => m.id);
  const [msgR, drR, auR] = ids.length ? await Promise.all([
    admin.from("messages").select("matter_id, sender_side, created_at").in("matter_id", ids).eq("sender_side", "client"),
    admin.from("doc_requests").select("id, matter_id, title, note, due_on, status, asked_at").in("matter_id", ids).eq("status", "open"),
    admin.from("audit_log").select("matter_id, action, created_at").in("matter_id", ids).ilike("action", "%conflict check cleared%")
  ]) : [{ data: [] }, { data: [] }, { data: [] }];
  const prof = Object.fromEntries((pR.data || []).map(p => [p.id, p]));
  const emailOf = (id) => lower((prof[id] || {}).email);
  const nameOf = (id) => (prof[id] || {}).full_name || "";
  const tri = Object.fromEntries((iR.data || []).map(i => [i.matter_id, i.triage]));
  const kyc = Object.fromEntries((kR.data || []).map(k => [emailOf(k.client_id), k]));
  const matters = ms.map(m => ({
    id: m.id, ref: m.ref, clientId: m.client_id, email: lower(m.email), client: m.client_name, type: m.type, stage: m.stage,
    quote: m.quote, engagement: m.engagement, payment: m.payment, sof: m.sof, triage: tri[m.id] || null, chasePaused: !!m.chase_paused, createdAt: m.created_at,
    messages: (msgR.data || []).filter(x => x.matter_id === m.id).map(x => ({ from: "client", at: x.created_at })),
    conflictClearedAt: ((auR.data || []).filter(a => a.matter_id === m.id).map(a => a.created_at).sort()[0]) || null,
    docRequests: (drR.data || []).filter(r => r.matter_id === m.id).map(r => ({ id: r.id, title: r.title, note: r.note, dueAt: r.due_on || "", status: r.status, askedAt: r.asked_at }))
  }));
  const invoices = (invR.data || []).map(i => ({ id: i.id, no: i.no, clientEmail: emailOf(i.client_id), clientName: nameOf(i.client_id), matterId: i.matter_id, description: i.description,
    amount: Number(i.amount), currency: i.currency, status: i.status, dueAt: i.due_at, issuedAt: i.issued_at }));
  const bookings = (bR.data || []).map(b => ({ id: b.id, clientEmail: lower(b.client_email), clientName: b.client_name, at: b.starts_at, mode: b.mode, status: b.status, createdAt: b.created_at }));
  const chasers = (cR.data || []).map(c => ({ clientEmail: emailOf(c.client_id), kind: c.kind, keys: c.keys || [], at: c.created_at }));
  const on = !sR.data || !sR.data.value || sR.data.value.on !== false;
  const idByEmail = {};
  for (const p of pR.data || []) idByEmail[lower(p.email)] = p.id;
  return { data: { matters, invoices, bookings, chasers, on, kycState: (em) => kycStateOf(kyc[lower(em)]), labelOf }, idByEmail, profiles: pR.data || [] };
}

// senderId: the staff member who pressed the button, or (for the schedule) CHASE_SENDER_ID or the first partner.
// Nigerian public holidays (the 'holidays' setting, kept on the firm desk) are not working days.
async function loadHolidays() {
  const { data } = await admin.from("settings").select("value").eq("key", "holidays").maybeSingle();
  const days = data && data.value && Array.isArray(data.value.days) ? data.value.days : [];
  CHASE.setHolidays(days.map(x => x && x.date).filter(Boolean));
}

async function run({ senderId, byName, manual }) {
  const now = Date.now();
  await loadHolidays();
  if (!manual && !CHASE.isWorkday(now)) return { sent: 0, reason: "Not a working day or a public holiday" };
  const { data, idByEmail, profiles } = await load();
  if (!data.on) return { sent: 0, reason: "Reminders are switched off" };
  const sender = senderId || process.env.CHASE_SENDER_ID || ((profiles.filter(p => p.role === "partner")[0]) || {}).id;
  if (!sender) return { sent: 0, reason: "No partner account to send from" };
  const today = CHASE.lagosYMD(now);
  const sentToday = new Set(data.chasers.filter(c => c.kind === "sent" && CHASE.lagosYMD(c.at) === today).map(c => c.clientEmail));
  const st = CHASE.state({ ...data, now });
  let sent = 0;
  for (const b of CHASE.batches(st, sentToday)) {
    const clientId = idByEmail[b.email];
    if (!clientId) continue;
    const { error } = await admin.from("general_messages").insert({ client_id: clientId, sender_id: sender, sender_side: "firm", body: CHASE.text(b.name, b.items).slice(0, 5000) });
    if (error) continue;
    const channels = ["portal"];
    try {
      const n = b.items.length;
      await send(b.email, "A reminder from Three Pillars Legal", wrap("We need something from you.",
        [`There ${n === 1 ? "is one thing" : `are ${n} things`} waiting for you in the client portal:`, b.items.map(i => "&bull; " + esc(i.mail)).join("<br>"), "Sign in to see the details. If anything has changed, reply to the reminder in the portal and a lawyer will answer."],
        "Sign in to the portal"));
      channels.push("email");
    } catch (_) {}
    await admin.from("chasers").insert({ client_id: clientId, kind: "sent", keys: b.items.map(i => i.key),
      items: b.items.map(i => ({ key: i.key, label: i.label, matterId: i.matterId || null, ref: i.ref || "" })), channels, by_name: byName || "Automatic", sent_by: senderId || null });
    for (const mid of [...new Set(b.items.map(i => i.matterId).filter(Boolean))]) await audit(mid, senderId || null, `Automatic reminder sent to the client (${channels.join(" and ")})`);
    sent++;
  }
  return { sent };
}

module.exports = { run, load, CHASE };
