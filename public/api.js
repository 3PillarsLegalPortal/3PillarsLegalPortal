// Data layer: Supabase auth, database, storage and the portal's server functions.
// It hands the interface plain objects in the same shape the design was built around.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";

const sb = createClient(window.TP_CONFIG.supabaseUrl, window.TP_CONFIG.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
});

let session = null, profile = null, profilesById = {};
// Firm accounts need two-step sign-in: the emailed code, then a code from an authenticator app.
// The database only treats a lawyer or partner as staff once the session is at "aal2" (version 2.12).
function jwtClaim(k) {
  try { const p = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); return JSON.parse(atob(p + "=".repeat((4 - p.length % 4) % 4)))[k]; }
  catch (_) { return null; }
}
const isStaffRole = () => !!profile && ["lawyer", "partner"].includes(profile.role);
const mfaDone = () => !!session && jwtClaim("aal") === "aal2";
const isStaff = () => isStaffRole() && mfaDone();
const isPartner = () => isStaff() && profile.role === "partner";
const needsMfa = () => isStaffRole() && !mfaDone();

async function fn(name, body) {
  const res = await fetch(`/.netlify/functions/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Bearer " + (session ? session.access_token : "") },
    body: JSON.stringify(body || {})
  });
  let out = {};
  try { out = await res.json(); } catch (_) {}
  if (!res.ok && res.status !== 202) throw Object.assign(new Error(out.error || out.reason || "Request failed"), { status: res.status, body: out });
  return out;
}
const fail = (error) => { if (error) throw error; };
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join(""));

/* ---------- Auth ---------- */
async function init() {
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (session) await loadProfile();
  sb.auth.onAuthStateChange(async (_evt, s) => { session = s; if (s) await loadProfile(); else profile = null; });
  return { session, profile };
}
async function loadProfile() {
  const { data } = await sb.from("profiles").select("*").eq("id", session.user.id).single();
  profile = data || null;
  return profile;
}
async function sendCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  fail(error);
}
async function verifyCode(email, token) {
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  fail(error);
  session = data.session;
  await loadProfile();
  return profile;
}
async function signOut() { await sb.auth.signOut(); session = null; profile = null; }

/* ---------- Two-step sign-in (firm accounts) ---------- */
async function mfaStart() {
  const { data, error } = await sb.auth.mfa.listFactors(); fail(error);
  const all = (data && data.all) || [];
  const verified = all.filter(f => f.factor_type === "totp" && f.status === "verified");
  if (verified.length) return { mode: "verify", factorId: verified[0].id };
  for (const f of all.filter(f => f.status !== "verified")) { try { await sb.auth.mfa.unenroll({ factorId: f.id }); } catch (_) {} }
  const en = await sb.auth.mfa.enroll({ factorType: "totp", issuer: "Three Pillars Legal", friendlyName: "Firm desk " + new Date().toISOString().slice(0, 16) });
  fail(en.error);
  const qr = String((en.data.totp && en.data.totp.qr_code) || "");
  return { mode: "enrol", factorId: en.data.id, qr: qr.startsWith("data:") ? qr : "data:image/svg+xml;utf-8," + encodeURIComponent(qr), secret: en.data.totp.secret, uri: en.data.totp.uri };
}
async function mfaVerify(factorId, code) {
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code }); fail(error);
  const { data } = await sb.auth.getSession();
  session = data.session;
  await loadProfile();
  return isStaff();
}

/* ---------- Loading ---------- */
const mapMatter = (r, internal, deliverable) => ({
  id: r.id, ref: r.ref, client: r.client_name, clientId: r.client_id, organisation: r.organisation, orgRegNo: r.org_reg_no || "", orgJurisdiction: r.org_jurisdiction || "", email: r.email, phone: r.phone,
  type: r.type, parties: r.parties || [], summary: r.summary, stage: r.stage,
  quote: r.quote, engagement: r.engagement, payment: r.payment, consents: r.consents,
  signedBy: r.signed_by, signedByName: r.signed_by_name || nameOf(r.signed_by), signedAt: r.signed_at, deliveredAt: r.delivered_at, intakeAI: !!r.intake_ai,
  readClientAt: r.read_client_at, readFirmAt: r.read_firm_at, createdAt: r.created_at,
  conflict: internal ? internal.conflict : null, checklist: internal ? internal.checklist : {},
  draft: internal ? internal.draft : (deliverable ? deliverable.body : ""),
  draftSource: internal ? internal.draft_source : "", draftStatus: internal ? internal.draft_status : "idle", draftError: internal ? internal.draft_error : "",
  draftAuto: internal ? !!internal.draft_auto : false, triage: internal ? internal.triage || null : null, triageStatus: internal ? internal.triage_status || "idle" : "idle",
  chasePaused: !!r.chase_paused, quick: r.quick || null, opinion: r.opinion || null,
  deliverable: deliverable || null, messages: [], files: [], log: [], updates: [], docRequests: []
});

async function loadAll() {
  if (!session) return { matters: [], clients: {}, requests: [], bookings: [], settings: {}, profilesById: {}, reviews: emptyReviews(), kyc: {}, invoices: [], retainers: [], threads: {}, ailog: [], chasers: [], asks: [], profiles: {}, unmatched: [] };
  const staff = isStaff();
  const q = (t) => sb.from(t).select("*");
  const [mR, msgR, fR, dR, bR, rqR, sR, kR, kfR, uR, gtR, gmR, invR, retR, aiR, drR] = await Promise.all([
    q("matters").order("created_at", { ascending: false }), q("messages").order("created_at"), q("matter_files").order("created_at"),
    q("deliverables"), q("bookings").order("starts_at"), q("data_requests").order("created_at"), q("settings"),
    q("kyc"), q("kyc_files").order("created_at"),
    q("matter_updates").order("created_at"), q("general_threads"), q("general_messages").order("created_at"),
    q("invoices").order("issued_at", { ascending: false }), q("retainers").order("started_at"),
    // The AI log grows: the desk needs the last 30 days for its measures, a client only their own answers.
    sb.from("ai_log").select("*").gte("created_at", new Date(Date.now() - 45 * 864e5).toISOString()).order("created_at", { ascending: false }).limit(1000),
    q("doc_requests").order("created_at")
  ]);
  [mR, msgR, fR, dR, bR, rqR, sR, uR, gtR, gmR, invR, retR, aiR].forEach(r => fail(r.error));
  const [akR, cfR, unR] = await Promise.all([q("asks").order("created_at", { ascending: false }).limit(500), q("client_facts").order("created_at"),
    staff ? sb.from("inbound_unmatched").select("*").is("resolved_at", null).order("received_at", { ascending: false }).limit(100) : Promise.resolve({ data: [] })]);
  let internals = {}, audit = [], profs = [], reviews = emptyReviews(), chaseRows = [], checks = {};
  if (staff) {
    const [iR, aR, pR, rvR, rdR, rcR, chR, fcR] = await Promise.all([q("matter_internal"), q("audit_log").order("created_at"), q("profiles"),
      q("reviews").order("created_at", { ascending: false }),
      sb.from("review_docs").select("id,review_id,name,path,mime,size_bytes,chars,truncated,status,error,status_at,created_at").order("created_at"),
      q("review_cells"),
      // Reminder log: the last 120 days is enough for every rule (3 reminders, 3 working days apart).
      sb.from("chasers").select("*").gte("created_at", new Date(Date.now() - 120 * 864e5).toISOString()).order("created_at"),
      q("file_checks")]);
    [iR, aR, pR].forEach(r => fail(r.error));
    if (!chR.error) chaseRows = chR.data;
    if (!fcR.error) for (const c of fcR.data) checks[c.file_id] = c;
    if (!rvR.error && !rdR.error && !rcR.error) reviews = [rvR.data, rdR.data, rcR.data];
    for (const i of iR.data) internals[i.matter_id] = i;
    audit = aR.data; profs = pR.data;
  } else profs = profile ? [profile] : [];
  profilesById = {}; for (const p of profs) profilesById[p.id] = p;
  if (Array.isArray(reviews)) reviews = mapReviews(...reviews);
  const kycFiles = kfR.error ? [] : kfR.data.map(f => ({ id: f.id, clientId: f.client_id, matterId: f.matter_id, kind: f.kind, name: f.name, type: f.mime, size: f.size_bytes, path: f.path, at: f.created_at }));
  const kyc = mapKyc(kR.error ? [] : kR.data, kycFiles);
  const deliv = {}; for (const d of dR.data) deliv[d.matter_id] = d;
  const matters = mR.data.map(r => mapMatter(r, staff ? internals[r.id] : null, deliv[r.id]));
  const byId = Object.fromEntries(matters.map(m => [m.id, m]));
  for (const x of msgR.data) if (byId[x.matter_id]) byId[x.matter_id].messages.push({ id: x.id, at: x.created_at, from: x.sender_side, by: x.sender_id, text: x.body });
  for (const x of fR.data) if (byId[x.matter_id]) {
    const c = checks[x.id];
    byId[x.matter_id].files.push({ id: x.id, name: x.name, type: x.mime, size: x.size_bytes, at: x.created_at, from: x.side, path: x.path, requestId: x.request_id || null, receipt: x.receipt || null,
      check: c ? { status: c.status, reason: c.reason, ...(c.result || {}), at: (c.result && c.result.at) || c.updated_at } : null });
  }
  if (!drR.error) for (const r of drR.data) if (byId[r.matter_id]) byId[r.matter_id].docRequests.push({ id: r.id, title: r.title, note: r.note, dueAt: r.due_on || "", status: r.status,
    askedAt: r.asked_at, askedBy: r.asked_by_name, receivedAt: r.received_at, receivedBy: r.received_by_name, fileId: r.file_id });
  for (const x of audit) if (byId[x.matter_id]) byId[x.matter_id].log.push({ at: x.created_at, by: x.actor_id || "system", action: x.action });
  for (const u of uR.data) if (byId[u.matter_id]) byId[u.matter_id].updates.push({ id: u.id, at: u.created_at, by: u.author_id, byName: u.author_name || nameOf(u.author_id) || "Your lawyer", text: u.body, ai: u.ai, edited: u.edited, next: u.next_step || "", eta: u.eta || "" });
  const clients = {};
  for (const p of profs) if (p.role === "client") clients[p.email.toLowerCase()] = { id: p.id, email: p.email.toLowerCase(), name: p.full_name, organisation: p.organisation, updates: p.updates, updatesAt: p.updates_at };
  const requests = rqR.data.map(r => ({ id: r.id, clientId: r.client_id, clientEmail: (profilesById[r.client_id] || {}).email || "", clientName: (profilesById[r.client_id] || {}).full_name || "", type: r.type, details: r.details, status: r.status, createdAt: r.created_at, completedAt: r.completed_at, log: [] }));
  const bookings = bR.data.map(b => ({ id: b.id, at: b.starts_at, length: b.length_min, mode: b.mode, phone: b.phone, topic: b.topic, clientEmail: b.client_email, clientName: b.client_name, clientId: b.client_id, status: b.status, zoomJoinUrl: b.zoom_join_url || "", zoomStatus: b.zoom_status || "none", createdAt: b.created_at, log: [] }));
  const settings = {}; for (const s of sR.data) settings[s.key] = s.value;
  // People are looked up by email in the interface.
  const who = (id) => profilesById[id] || (profile && profile.id === id ? profile : null) || {};
  const emailOf = (id) => String(who(id).email || "").toLowerCase();
  const nameFor = (id) => who(id).full_name || who(id).email || "";
  const threads = {};
  for (const t of gtR.data) { const em = emailOf(t.client_id); if (em) threads[em] = { id: t.client_id, clientId: t.client_id, clientEmail: em, clientName: nameFor(t.client_id), messages: [], readClientAt: t.read_client_at, readFirmAt: t.read_firm_at, lastAt: t.last_at }; }
  for (const g of gmR.data) { const t = threads[emailOf(g.client_id)]; if (t) t.messages.push({ id: g.id, at: g.created_at, from: g.sender_side, by: g.sender_id, text: g.body, viaAI: g.via_ai }); }
  const invoices = invR.data.map(i => ({ id: i.id, no: i.no, clientId: i.client_id, clientEmail: emailOf(i.client_id), clientName: nameFor(i.client_id), matterId: i.matter_id, kind: i.kind, description: i.description,
    amount: Number(i.amount), net: i.net != null ? Number(i.net) : null, vat: i.vat != null ? Number(i.vat) : null, currency: i.currency, issuedAt: i.issued_at, dueAt: i.due_at, status: i.status, paidAt: i.paid_at, method: i.method, reference: i.reference, allocation: i.allocation, earnedAt: i.earned_at,
    period: i.period, retainerId: i.retainer_id, log: [] }));
  const retainers = retR.data.map(r => ({ id: r.id, clientId: r.client_id, clientEmail: emailOf(r.client_id), clientName: nameFor(r.client_id), title: r.title, amount: Number(r.amount), currency: r.currency, day: r.bill_day, scope: r.scope, tier: r.tier || null, hours: r.hours != null ? Number(r.hours) : null, status: r.status, startedAt: r.started_at, log: [] }));
  const refOf = Object.fromEntries(mR.data.map(r => [r.id, r.ref]));
  const ailog = aiR.data.map(e => ({ id: e.id, kind: e.kind, clientEmail: emailOf(e.client_id), clientName: nameFor(e.client_id), matterId: e.matter_id, matterRef: refOf[e.matter_id] || "", at: e.created_at,
    question: e.question, answer: e.answer, tier: e.tier, reason: e.reason, sources: e.sources || [], handedOver: e.handed_over, decidedBy: e.decided_by, ms: e.ms, escalatedAt: e.escalated_at,
    review: e.review ? { ...e.review, byName: nameOf(e.review.by) } : null }));
  for (const m of matters) {
    const raw = mR.data.find(r => r.id === m.id);
    m.sof = raw && raw.sof ? { ...raw.sof, files: kycFiles.filter(f => f.matterId === m.id && f.kind === "sof") } : null;
    const risk = staff && internals[m.id] ? internals[m.id].risk : null;
    m.risk = risk ? { ...risk, approvedByName: nameOf(risk.approvedBy) } : null;
  }
  const chasers = chaseRows.map(c => ({ id: c.id, clientId: c.client_id, clientEmail: emailOf(c.client_id), clientName: nameFor(c.client_id), kind: c.kind, keys: c.keys || [], items: c.items || [],
    channels: c.channels || [], by: c.by_name, at: c.created_at }));
  // Ask the firm (portal-v2.15.sql): requests, the client profile points, and messages from unknown senders.
  const asks = (akR.error ? [] : akR.data).map(a => ({ id: a.id, clientId: a.client_id, clientEmail: emailOf(a.client_id), clientName: nameFor(a.client_id), channel: a.channel, text: a.body,
    title: a.title || String(a.body).split(/\s+/).slice(0, 8).join(" "), lane: a.lane, estHours: Number(a.est_hours) || 0, flags: a.flags || [], plan: a.plan || "", triagedBy: a.triaged_by,
    cost: a.cost || {}, status: a.status, declineReason: a.decline_reason, acceptedAt: a.accepted_at, completedAt: a.completed_at, completion: a.completion, createdAt: a.created_at, invoiceId: a.invoice_id, log: [] }));
  const profiles = {};
  for (const f of (cfR.error ? [] : cfR.data)) { const em = emailOf(f.client_id); if (!em) continue; (profiles[em] = profiles[em] || { clientId: f.client_id, facts: [] }).facts.push({ id: f.id, text: f.fact, at: f.created_at, by: f.created_by_name, from: f.ask_id }); }
  const unmatched = (unR.error ? [] : (unR.data || [])).map(u => ({ id: u.id, channel: u.channel, sender: u.sender, text: u.body, at: u.received_at }));
  return { matters, clients, requests, bookings, settings, profilesById, reviews, kyc, invoices, retainers, threads, ailog, chasers, asks, profiles, unmatched };
}

/* ---------- Client due diligence (see supabase/kyc.sql) ---------- */
const nameOf = (id) => id && profilesById[id] ? (profilesById[id].full_name || profilesById[id].email) : "";
// Keyed by the client's email so the interface can look a record up from a matter.
function mapKyc(rows, files) {
  const out = {};
  const own = (cid) => files.filter(f => f.clientId === cid && !f.matterId);
  for (const k of rows) {
    const p = profilesById[k.client_id]; if (!p) continue;
    out[String(p.email).toLowerCase()] = { clientId: k.client_id, type: k.type, details: k.details || {}, status: k.status, review: k.review || {},
      submittedAt: k.submitted_at, returnedAt: k.returned_at, returnReason: k.return_reason, approvedAt: k.approved_at, approvedByName: nameOf(k.approved_by), files: own(k.client_id) };
  }
  // Documents uploaded before the first save still show.
  for (const f of files) { const p = profilesById[f.clientId]; const key = p && String(p.email).toLowerCase(); if (key && !f.matterId && !out[key]) out[key] = { clientId: f.clientId, status: null, details: {}, review: {}, files: own(f.clientId) }; }
  return out;
}
async function saveKyc(type, details, submit) { await rpc("save_kyc", { p_type: type, p_details: details, p_submit: !!submit }); if (submit) notify("kyc_submitted", {}); }
async function uploadKycFile(kind, file, matterId) {
  const safe = file.name.replace(/[^\w.\- ]+/g, "_").slice(-100);
  const path = `${session.user.id}/${newId()}-${safe}`;
  fail((await sb.storage.from("kyc-files").upload(path, file, { contentType: file.type, upsert: false })).error);
  const { error } = await sb.from("kyc_files").insert({ client_id: session.user.id, matter_id: matterId || null, kind, name: file.name.slice(0, 160), path, mime: file.type, size_bytes: file.size });
  if (error) { await sb.storage.from("kyc-files").remove([path]); throw error; }
}
async function removeKycFile(f) {
  fail((await sb.from("kyc_files").delete().eq("id", f.id)).error);
  await sb.storage.from("kyc-files").remove([f.path]);
}
async function kycFileUrl(path) {
  const { data, error } = await sb.storage.from("kyc-files").createSignedUrl(path, 60);
  fail(error);
  return data.signedUrl;
}
async function saveRisk(matterId, rating, reasons, review) { await rpc("save_risk", { p_matter: matterId, p_rating: rating, p_reasons: reasons, p_review: review }); }
async function submitSof(matterId, text) { await rpc("submit_sof", { p_matter: matterId, p_text: text }); notify("kyc_submitted", {}); }
async function returnKyc(clientId, reason) { await rpc("return_kyc", { p_client: clientId, p_reason: reason }); notify("kyc_returned", { clientId }); }
async function returnSof(matterId, clientId, reason) { await rpc("return_sof", { p_matter: matterId, p_reason: reason }); notify("kyc_returned", { clientId }); }
async function reportSanctionsMatch(clientId) { await rpc("report_sanctions_match", { p_client: clientId }); }
async function approveDueDiligence(matterId, rating, reasons, review) { await rpc("approve_due_diligence", { p_matter: matterId, p_rating: rating, p_reasons: reasons, p_review: review || {} }); }

/* ---------- Review tables (staff only) ---------- */
function emptyReviews() { return { list: [], docs: {}, cells: {} }; }
const STALL_MS = 20 * 60 * 1000;   // a run that hasn't moved in 20 minutes has stopped
function mapReviews(rv, rd, rc) {
  const out = emptyReviews();
  out.list = rv.map(r => ({ id: r.id, title: r.title, matterId: r.matter_id, preset: r.preset, columns: r.columns || [], createdAt: r.created_at, createdBy: r.created_by }));
  for (const r of out.list) { out.docs[r.id] = []; out.cells[r.id] = {}; }
  const now = Date.now();
  for (const d of rd) {
    if (!out.docs[d.review_id]) continue;
    let status = d.status, error = d.error;
    if ((status === "queued" || status === "running") && now - new Date(d.status_at).getTime() > STALL_MS) { status = "error"; error = "The review stopped before finishing. Re-run this document."; }
    out.docs[d.review_id].push({ id: d.id, name: d.name, path: d.path, mime: d.mime, chars: d.chars, truncated: d.truncated, status, error, createdAt: d.created_at });
  }
  for (const c of rc) {
    const m = out.cells[c.review_id]; if (!m) continue;
    (m[c.doc_id] = m[c.doc_id] || {})[c.col_key] = { answer: c.answer, quote: c.quote, location: c.location, confidence: c.confidence, quoteFound: c.quote_found,
      verifiedAt: c.verified_at, verifiedBy: c.verified_by, verifiedByName: c.verified_by && profilesById[c.verified_by] ? (profilesById[c.verified_by].full_name || profilesById[c.verified_by].email) : "" };
  }
  return out;
}
async function createReview(r) {
  const { data, error } = await sb.from("reviews").insert({ title: r.title, preset: r.preset, matter_id: r.matterId, columns: r.columns }).select("id").single();
  fail(error);
  return data.id;
}
async function updateReview(id, fields) {
  const upd = { updated_at: new Date().toISOString() };
  if ("columns" in fields) upd.columns = fields.columns;
  if ("title" in fields) upd.title = fields.title;
  fail((await sb.from("reviews").update(upd).eq("id", id)).error);
}
async function deleteReview(id) {
  const { data } = await sb.from("review_docs").select("path").eq("review_id", id);
  const paths = (data || []).map(d => d.path).filter(Boolean);
  if (paths.length) await sb.storage.from("review-files").remove(paths);
  fail((await sb.from("reviews").delete().eq("id", id)).error);
}
async function addReviewDoc(reviewId, file, r) {
  const safe = file.name.replace(/[^\w.\- ]+/g, "_").slice(-120);
  const path = `${reviewId}/${newId()}-${safe}`;
  const mime = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : file.name.toLowerCase().endsWith(".docx") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "text/plain");
  fail((await sb.storage.from("review-files").upload(path, file, { contentType: mime, upsert: false })).error);
  fail((await sb.from("review_docs").insert({ review_id: reviewId, name: file.name.slice(0, 200), path, mime, size_bytes: file.size,
    body: r.body || "", chars: r.chars || 0, truncated: !!r.truncated, status: r.unreadable ? "unreadable" : "ready", error: r.unreadable ? r.error : null })).error);
}
async function removeReviewDoc(doc) {
  if (doc.path) await sb.storage.from("review-files").remove([doc.path]);
  fail((await sb.from("review_docs").delete().eq("id", doc.id)).error);
}
async function reviewDocText(docId) {
  const { data, error } = await sb.from("review_docs").select("body").eq("id", docId).single();
  fail(error);
  return data.body || "";
}
async function runReview(reviewId, jobs) { await fn("review-background", { reviewId, jobs }); }
async function setReviewChecked(docId, colKey, on) {
  fail((await sb.from("review_cells").update({ verified_at: on ? new Date().toISOString() : null }).eq("doc_id", docId).eq("col_key", colKey)).error);
}

let channel = null;
function subscribe(onChange) {
  if (channel) sb.removeChannel(channel);
  let t = null;
  const bump = () => { clearTimeout(t); t = setTimeout(onChange, 350); };
  channel = sb.channel("portal");
  const tables = ["matters", "matter_internal", "messages", "matter_files", "deliverables", "bookings", "data_requests", "settings",
    "matter_updates", "general_threads", "general_messages", "invoices", "retainers", "ai_log", "doc_requests", "asks", "client_facts"];
  tables.push("kyc", "kyc_files");
  if (isStaff()) tables.push("reviews", "review_docs", "review_cells", "chasers", "file_checks", "inbound_unmatched");
  for (const table of tables) {
    channel.on("postgres_changes", { event: "*", schema: "public", table }, bump);
  }
  channel.subscribe();
}

/* ---------- Writes ---------- */
const MATTER_COLS = { stage: "stage", quote: "quote", payment: "payment", engagement: "engagement", consents: "consents", signedBy: "signed_by", signedByName: "signed_by_name", signedAt: "signed_at", deliveredAt: "delivered_at", parties: "parties", chasePaused: "chase_paused", quick: "quick" };
const INTERNAL_COLS = { conflict: "conflict", checklist: "checklist", draft: "draft", draftSource: "draft_source", triage: "triage" };

async function audit(matterId, action) {
  if (!action || !isStaff()) return;
  await sb.from("audit_log").insert({ matter_id: matterId, actor_id: session.user.id, action });
}
// Staff edits to a matter: routes each field to the client-visible or staff-only table.
async function patchMatter(matterId, fields, action) {
  const mUpd = {}, iUpd = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k in MATTER_COLS) mUpd[MATTER_COLS[k]] = v;
    else if (k in INTERNAL_COLS) iUpd[INTERNAL_COLS[k]] = v;
  }
  if (Object.keys(iUpd).length) { iUpd.updated_at = new Date().toISOString(); fail((await sb.from("matter_internal").update(iUpd).eq("matter_id", matterId)).error); }
  if (Object.keys(mUpd).length) fail((await sb.from("matters").update(mUpd).eq("id", matterId)).error);
  await audit(matterId, action);
}
const rpc = async (name, args) => { const { data, error } = await sb.rpc(name, args); fail(error); return data; };

async function signOff(matterId) { await rpc("sign_off", { p_matter: matterId }); }
async function deliver(matterId, title) { await rpc("deliver", { p_matter: matterId, p_title: title }); notify("delivered", { matterId }); }
async function markRead(matterId, side) { await rpc("mark_read", { p_matter: matterId, p_side: side }); }
async function withdrawSensitive(matterId) { await rpc("withdraw_sensitive", { p_matter: matterId }); }
async function signEngagement(matterId, e) {
  await rpc("sign_engagement", { p_matter: matterId, p_address: e.clientAddress, p_name: e.signedName, p_capacity: e.capacity || "", p_letter_text: e.letterText, p_hash: e.hash, p_letter_version: e.letterVersion });
}
async function createRequest(w, noticeVersion) {
  const row = await rpc("create_request", {
    p_name: w.name, p_org: w.org, p_org_reg: w.orgReg || "", p_org_jurisdiction: w.orgJur || "", p_phone: w.phone, p_type: w.type, p_parties: w.parties, p_summary: w.summary,
    p_sensitive: w.sensitive, p_updates: w.updates, p_notice_version: noticeVersion, p_intake_ai: !!w.intakeAI,
    // Quick service: the server sets the price from its own price list (settings 'quick'), never from the browser.
    p_quick_key: w.quick ? w.quick.key : null, p_quick_currency: w.quick ? w.quick.currency : null, p_quick_answers: w.quick ? w.quick.answers : null,
    // Written legal opinion: the sort made by the ai-opinion function; the server checks the price against it.
    p_opinion_sort: w.opinionSort || null
  });
  notify("request_received", { matterId: row.id });
  // AI first pass for the lawyer (tier 2). Runs in the background; the client never sees it.
  fn("triage-background", { matterId: row.id }).catch(() => {});
  return row;
}
async function sendMessage(matterId, side, text) {
  fail((await sb.from("messages").insert({ matter_id: matterId, sender_id: session.user.id, sender_side: side, body: text })).error);
  await markRead(matterId, side);
  notify("message", { matterId });
}
// requestId: the document request this upload answers (the database marks it received and logs it).
// Returns the new file's id. A client upload starts the AI first look for the lawyer (tier 2).
async function uploadFile(matterId, file, side, requestId) {
  const safe = file.name.replace(/[^\w.\- ]+/g, "_").slice(-120);
  const path = `${matterId}/${newId()}-${safe}`;
  const mime = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
  fail((await sb.storage.from("matter-files").upload(path, file, { contentType: mime, upsert: false })).error);
  const { data, error } = await sb.from("matter_files").insert({ matter_id: matterId, uploaded_by: session.user.id, side, name: file.name.slice(0, 160), path, mime, size_bytes: file.size, request_id: requestId || null }).select("id").single();
  fail(error);
  if (side === "firm" && !requestId) await audit(matterId, `Firm uploaded ${file.name.slice(0, 80)}`);
  if (side === "client") { fn("doc-check-background", { fileId: data.id }).catch(() => {}); notify("client_upload", { matterId }); }
  return data.id;
}
async function fileUrl(path) {
  const { data, error } = await sb.storage.from("matter-files").createSignedUrl(path, 60);
  fail(error);
  return data.signedUrl;
}
async function updateProfile(fields) {
  const upd = {};
  if ("name" in fields) upd.full_name = fields.name;
  if ("updates" in fields) { upd.updates = !!fields.updates; upd.updates_at = new Date().toISOString(); }
  fail((await sb.from("profiles").update(upd).eq("id", session.user.id)).error);
  await loadProfile();
}
async function createDataRequest(type, details) {
  fail((await sb.from("data_requests").insert({ client_id: session.user.id, type, details })).error);
}
async function completeDataRequest(id) {
  fail((await sb.from("data_requests").update({ status: "completed", completed_at: new Date().toISOString(), completed_by: session.user.id }).eq("id", id)).error);
}
async function freeSlots() { const data = await rpc("free_slots", { p_days: 14 }); return (data || []).map(x => typeof x === "string" ? x : x.free_slots); }
async function bookCall(at, mode, phone, topic) {
  const b = await rpc("book_call", { p_starts: at, p_mode: mode, p_phone: phone, p_topic: topic });
  // Create the Zoom meeting straight away. A Zoom failure never undoes the booking: staff can retry from the firm desk.
  if (mode === "Video call") { try { await fn("zoom-meeting", { bookingId: b.id, action: "create" }); } catch (_) {} }
  notify("call_booked", { bookingId: b.id });
  return b;
}
async function cancelBooking(id) {
  await rpc("cancel_booking", { p_booking: id });
  fn("zoom-meeting", { bookingId: id, action: "delete" }).catch(() => {});
  if (isStaff()) notify("call_cancelled", { bookingId: id });
}
async function zoomLink(id) { return fn("zoom-meeting", { bookingId: id, action: "create" }); }
async function markCallHeld(id) { fail((await sb.from("bookings").update({ status: "held" }).eq("id", id)).error); }
async function saveSettings(firm, availability) {
  fail((await sb.from("settings").upsert([{ key: "firm", value: firm, updated_at: new Date().toISOString() }, { key: "availability", value: availability, updated_at: new Date().toISOString() }])).error);
}
async function startDraft(matterId, auto) { await fn("draft-background", { matterId, auto: !!auto }); }
async function startPayment(matterId) { const out = await fn("create-payment", { matterId }); window.location.assign(out.link); }
async function startInvoicePayment(invoiceId) { const out = await fn("create-payment", { invoiceId }); window.location.assign(out.link); }

/* ---------- General enquiries, progress updates, billing ---------- */
async function sendGeneral(clientId, side, text) {
  fail((await sb.from("general_messages").insert({ client_id: clientId, sender_id: session.user.id, sender_side: side, body: text })).error);
  notify("general_message", { clientId });
}
async function markGeneralRead(clientId, side) { await rpc("mark_general_read", { p_client: clientId, p_side: side }); }
async function publishUpdate(matterId, u) {
  fail((await sb.from("matter_updates").insert({ matter_id: matterId, author_id: session.user.id, author_name: (profile && (profile.full_name || profile.email)) || "",
    body: u.text, next_step: u.next || "", eta: u.eta || null, ai: !!u.ai, edited: !!u.edited })).error);
  await audit(matterId, "Client update published" + (u.ai ? (u.edited ? " (AI draft, edited and approved by the lawyer)" : " (AI draft, approved by the lawyer)") : ""));
  notify("update_published", { matterId });
}
async function createInvoice(f) {
  const v = await rpc("create_invoice", { p_client: f.clientId, p_matter: f.matterId || null, p_kind: f.kind, p_description: f.description, p_amount: f.amount, p_currency: f.currency,
    p_days: f.days || 14, p_period: f.period || null, p_retainer: f.retainerId || null });
  notify("invoice_raised", { invoiceId: v.id });
  return v;
}
async function recordInvoicePayment(id) { await rpc("record_invoice_payment", { p_invoice: id }); }
async function earnInvoice(id) { await rpc("earn_invoice", { p_invoice: id }); }
async function voidInvoice(id) { await rpc("void_invoice", { p_invoice: id }); }
async function createRetainer(r) { return rpc("create_retainer", { p_client: r.clientId, p_title: r.title, p_amount: r.amount, p_currency: r.currency, p_day: r.day, p_scope: r.scope, p_tier: r.tier || "growth", p_hours: r.hours || null }); }
async function endRetainer(id) { await rpc("end_retainer", { p_retainer: id }); }

/* ---------- AI first line (see the firm's AI policy) ---------- */
async function aiIntake(story) { return fn("ai-intake", { story }); }
async function opinionSort(o) { return fn("ai-opinion", o); }
async function aiUpdate(matterId, notes) { return fn("ai-update", { matterId, notes }); }
async function askAssistant(question) { return fn("ai-assistant", { question }); }
async function escalateAI(id) { await rpc("escalate_ai", { p_id: id }); notify("ai_handover", {}); }
async function runTriage(matterId) { await fn("triage-background", { matterId }); }
async function reviewAI(id, verdict) { await rpc("review_ai", { p_id: id, p_verdict: verdict || null }); }
/* ---------- Document requests, AI document check, client reminders ---------- */
async function askDocument(matterId, r) { await rpc("ask_document", { p_matter: matterId, p_title: r.title, p_note: r.note || "", p_due: r.dueAt || null }); notify("message", { matterId }); }
async function setDocRequest(id, status) { await rpc("set_doc_request", { p_id: id, p_status: status }); }
async function checkDocument(fileId) { await fn("doc-check-background", { fileId }); }
async function stopChase(clientId, key) { await rpc("stop_chase", { p_client: clientId, p_key: key }); }
async function runChases() { return fn("chase-run", {}); }
async function resetTwoStep(userId) { return rpc("reset_two_step", { p_user: userId }); }

/* ---------- Ask the firm ---------- */
async function createAsk(text) { const a = await rpc("create_ask", { p_body: text }); fn("ask-triage-background", { askId: a.id }).catch(() => {}); return a; }
async function logAsk(clientId, channel, text) { const a = await rpc("log_ask", { p_client: clientId, p_channel: channel, p_body: text }); fn("ask-triage-background", { askId: a.id }).catch(() => {}); return a; }
async function retryAskTriage(id) { await fn("ask-triage-background", { askId: id }); }
async function setAskTriage(id, lane, est) { return rpc("apply_ask_triage", { p_ask: id, p_lane: lane, p_title: null, p_est: est, p_flags: null, p_plan: null, p_by: null }); }
async function sendAskQuote(id, amount, note) { return rpc("send_ask_quote", { p_ask: id, p_amount: amount, p_note: note || "" }); }
async function acceptAskQuote(id) { return rpc("accept_ask_quote", { p_ask: id }); }
async function declineAsk(id, reason) { return rpc("decline_ask", { p_ask: id, p_reason: reason || "" }); }
async function completeAsk(id, c, facts) { return rpc("complete_ask", { p_ask: id, p_summary: c.summary, p_changes: c.changes, p_reviewed: c.reviewed, p_hours: c.hoursSpent, p_facts: facts || [] }); }
async function suggestAskFacts(id, summary) { return fn("ask-facts", { askId: id, summary }); }
async function resolveUnmatched(id, clientId) { const a = await rpc("resolve_unmatched", { p_id: id, p_client: clientId || null }); if (a && a.id) fn("ask-triage-background", { askId: a.id }).catch(() => {}); return a; }
async function saveSetting(key, value) { fail((await sb.from("settings").upsert({ key, value, updated_at: new Date().toISOString() })).error); }
async function saveAISettings(value) { fail((await sb.from("settings").upsert({ key: "ai", value, updated_at: new Date().toISOString() })).error); }
async function confirmPayment(transactionId) { return fn("confirm-payment", { transactionId }); }
function notify(type, extra) { fn("notify", { type, ...extra }).catch(() => {}); }

window.TP = {
  init, sendCode, verifyCode, signOut, loadAll, subscribe,
  get session() { return session; }, get profile() { return profile; }, get profilesById() { return profilesById; },
  isStaff, isPartner, isStaffRole, needsMfa, mfaStart, mfaVerify, resetTwoStep,
  createAsk, logAsk, retryAskTriage, setAskTriage, sendAskQuote, acceptAskQuote, declineAsk, completeAsk, suggestAskFacts, resolveUnmatched,
  patchMatter, signOff, deliver, markRead, withdrawSensitive, signEngagement, createRequest, sendMessage, uploadFile, fileUrl,
  updateProfile, createDataRequest, completeDataRequest, freeSlots, bookCall, cancelBooking, zoomLink, markCallHeld, saveSettings,
  startDraft, startPayment, startInvoicePayment, confirmPayment, notify,
  sendGeneral, markGeneralRead, publishUpdate, createInvoice, recordInvoicePayment, earnInvoice, voidInvoice, createRetainer, endRetainer,
  aiIntake, opinionSort, aiUpdate, askAssistant, escalateAI, runTriage, reviewAI, saveAISettings,
  askDocument, setDocRequest, checkDocument, stopChase, runChases, saveSetting,
  createReview, updateReview, deleteReview, addReviewDoc, removeReviewDoc, reviewDocText, runReview, setReviewChecked,
  saveKyc, uploadKycFile, removeKycFile, kycFileUrl, saveRisk, submitSof, returnKyc, returnSof, reportSanctionsMatch, approveDueDiligence
};
window.dispatchEvent(new Event("tp-ready"));
