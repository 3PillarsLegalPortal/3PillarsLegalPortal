// The AI first line: prompts, tier 3 rules, the automatic pause and rate limits.
// Everything here follows the firm's AI policy (Claude Doc "Three Pillars Legal AI Policy"):
//   tier 1  the client assistant answers factual questions from the client's own file
//   tier 2  AI drafts (first pass on enquiries, progress updates, first drafts); a lawyer approves
//   tier 3  advice, disputes, deadlines, complaints, distress, requests for a person: straight to a lawyer
const { admin } = require("./_lib");

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const API_VERSION = () => process.env.ANTHROPIC_VERSION || "2026-10-21";

async function callClaude({ system, prompt, maxTokens = 1200 }) {
  if (!process.env.ANTHROPIC_API_KEY) throw Object.assign(new Error("AI not configured"), { status: 503 });
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": API_VERSION(), "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL(), max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((out && out.error && out.error.message) || ("AI service returned " + res.status)), { status: res.status === 429 ? 429 : 502 });
  return { text: (out.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim(), stop: out.stop_reason };
}
// The model is asked for JSON only; take the outermost object if it adds anything around it.
function parseJSON(text) {
  const t = String(text || "").replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { return JSON.parse(t); } catch (_) {}
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch (_) {} }
  return null;
}
const str = (v, n) => typeof v === "string" ? v.trim().slice(0, n) : "";
const arr = (v, n, k) => Array.isArray(v) ? v.filter(x => typeof x === "string" && x.trim()).map(x => x.trim().slice(0, k)).slice(0, n) : [];

const SERVICES = [
  ["player", "Player or agent contract", "Signing, renewing or reviewing a playing or representation contract"],
  ["sponsorship", "Sponsorship or image-rights deal", "Brand partnerships, endorsements and image rights"],
  ["nda", "Non-disclosure agreement", "Protecting information before talks or a deal"],
  ["founders", "Founders or shareholders agreement", "Ownership, vesting and decision-making for a company"],
  ["ip", "IP assignment", "Transferring ownership of creative work, code or brands"],
  ["saas", "SaaS or platform terms", "Terms for an app, platform or software service"],
  ["ndpa", "Data protection review", "What your business must do under Nigerian data law"],
  ["consulting", "Consultancy or services agreement", "Hiring, or working as, a consultant or service provider"],
  ["terms", "Website or app terms of use", "Terms for people using a website or app"],
  ["privacy", "Privacy notice", "A privacy notice for a website or business"],
  ["cookies", "Cookie policy", "Cookies and trackers on a website"],
  ["refunds", "Refund and returns policy", "When customers can return items or get a refund"],
  ["aup", "Acceptable use policy", "Rules for users of a platform or app"],
  ["other", "Other legal matter", "Anything else"]
];
const SERVICE_KEYS = SERVICES.map(s => s[0]);
const labelOf = (k) => k === "opinion" ? "Written legal opinion" : (SERVICES.find(s => s[0] === k) || [k, "Your matter"])[1];

/* ---------- Tier 3: these questions never reach the AI ---------- */
const HANDOVER_TEXT = "This needs a lawyer, so I've passed your question to the team. A lawyer will reply in General enquiries.";
const T3_RULES = [
  [/\b(advi[cs]e|should (i|we)|what (should|can|do) (i|we) do|is (it|this|that) (legal|lawful|allowed|enforceable)|am i allowed|are we allowed|my rights|our rights|liab(le|ility)|risky|chances?|will (i|we) (win|lose)|is (it|this) (fair|valid))\b/i, "Asks for advice or a view on rights or risk"],
  [/\b(sue|suing|sued|court|tribunal|arbitration|lawsuit|litigat\w*|legal action|dispute\w*|breach\w*|threat\w*|police|summons|injunction|petition)\b/i, "Mentions a dispute or court action"],
  [/\b(deadline|limitation|time limit)\b/i, "Mentions a deadline or time limit"],
  [/\b(complain\w*|unhappy|disappointed|refund|negligen\w*|wrong advice|not happy)\b/i, "Sounds like a complaint"],
  [/\b(urgent\w*|emergency|asap|immediately|stressed|worried|scared|desperate|upset|angry|furious)\b/i, "Urgent, or the client sounds distressed"],
  [/\b(speak|talk|call|chat) (to|with) (a|my|the|your|an actual|a real) (lawyer|solicitor|partner|human|person|someone)|\b(real|actual) (person|lawyer|human)\b/i, "Asks for a lawyer"]
];
const t3Reason = (q) => { const r = T3_RULES.find(([re]) => re.test(q)); return r ? r[1] : ""; };

/* ---------- Automatic pause (AI policy, "Measuring AI performance") ---------- */
const AI_MIN_REVIEWED = 20, AI_THRESHOLD = 0.95;
async function aiPause() {
  const { data: s } = await admin.from("settings").select("value").eq("key", "ai").single();
  const c = (s && s.value) || {};
  if (c.tier1 !== true) return { off: true, reason: c.offReason || "Switched off." };
  const since = new Date(Math.max(Date.now() - 30 * 864e5, Date.parse(c.resumedAt || "") || 0)).toISOString();
  const { data: rows } = await admin.from("ai_log").select("handed_over, review").eq("kind", "answer").gte("created_at", since).not("review", "is", null).limit(5000);
  const rev = (rows || []).filter(r => r.review && r.review.verdict);
  const answered = rev.filter(r => !r.handed_over);
  const right = answered.filter(r => r.review.verdict === "right").length;
  const goodHand = rev.filter(r => r.handed_over && r.review.verdict === "handover-right").length;
  const missed = rev.filter(r => r.review.verdict === "missed").length;
  if (missed) return { auto: true, reason: `${missed} missed handover${missed > 1 ? "s" : ""} recorded.` };
  if (rev.length >= AI_MIN_REVIEWED && answered.length && right / answered.length < AI_THRESHOLD) return { auto: true, reason: "Answer accuracy below 95%." };
  if (rev.length >= AI_MIN_REVIEWED && (right + goodHand) / rev.length < AI_THRESHOLD) return { auto: true, reason: "Handover accuracy below 95%." };
  return null;
}

/* ---------- Rate limits (counts only; no content is stored) ---------- */
async function overLimit(userId, kind, max, minutes) {
  const since = new Date(Date.now() - minutes * 60e3).toISOString();
  const { count } = await admin.from("ai_usage").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("kind", kind).gte("created_at", since);
  if ((count || 0) >= max) return true;
  await admin.from("ai_usage").insert({ user_id: userId, kind });
  return false;
}

/* ---------- The client's own file, as plain facts ---------- */
const STATUS = {
  intake: "We're running our conflict checks.", quote: "Checks complete. The engagement letter and fixed-fee quote are being prepared.",
  quoted: "The engagement letter and fixed-fee quote are ready to sign.", drafting: "The lawyer is preparing the documents.",
  review: "The documents are in final review.", signed: "Approved by a partner and being released.", delivered: "The documents are ready.",
  declined: "The firm is unable to act on this matter."
};
const NEXT = {
  intake: "The firm checks every new matter for conflicts of interest first, then sends an engagement letter and a fixed-fee quote.",
  quote: "The lawyer is preparing the engagement letter and fixed-fee quote.",
  quoted: "Sign the engagement letter and pay the fixed fee; work starts once both are done.",
  drafting: "The lawyer is preparing the documents. AI helps with the first draft; a lawyer reviews every word.",
  review: "The documents are in final review against the firm's checklist. A partner approves everything before release.",
  signed: "A partner has approved the documents. They will be released shortly."
};
const STEP = { intake: 1, quote: 2, quoted: 3, drafting: 4, review: 4, signed: 5, delivered: 6 };
const lagos = (iso, time) => iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) }) : "";
const money = (amt, cur) => { try { return new Intl.NumberFormat("en-NG", { style: "currency", currency: cur || "NGN", maximumFractionDigits: 2 }).format(Number(amt)); } catch (_) { return `${cur || "NGN"} ${amt}`; } };

async function clientFacts(clientId) {
  // Only this client's records are read: every query below is filtered by the client's id or their own matters.
  const mR = await admin.from("matters").select("id, ref, type, stage, quote, payment, engagement, signed_at, delivered_at").eq("client_id", clientId).order("created_at");
  const ids = (mR.data || []).map(m => m.id);
  const none = { data: [] };
  const [uR, fR, iR, rR, bR, kR, aR] = await Promise.all([
    ids.length ? admin.from("matter_updates").select("matter_id, body, next_step, eta, created_at").in("matter_id", ids).order("created_at") : none,
    ids.length ? admin.from("matter_files").select("matter_id, name, side, created_at").in("matter_id", ids).order("created_at") : none,
    admin.from("invoices").select("no, description, amount, currency, status, due_at, paid_at, matter_id").eq("client_id", clientId).neq("status", "void").order("issued_at"),
    admin.from("retainers").select("title, amount, currency, scope, bill_day").eq("client_id", clientId).eq("status", "active"),
    admin.from("bookings").select("starts_at, mode, length_min").eq("client_id", clientId).eq("status", "booked").gt("starts_at", new Date().toISOString()),
    admin.from("kyc").select("status").eq("client_id", clientId).maybeSingle(),
    admin.from("settings").select("value").eq("key", "availability").single()
  ]);
  const ms = mR.data || [];
  const L = [];
  for (const m of ms) {
    const q = m.quote || {}, p = m.payment || {};
    L.push(`MATTER ${m.ref}: ${labelOf(m.type)}`);
    let status = STATUS[m.stage] || "";
    if (m.stage === "quote" && !(kR.data && kR.data.status === "approved")) status = "Checks complete. The firm needs the client to confirm their identity (the identity check in the portal) before it sends the engagement letter.";
    L.push(`- Where it stands: ${m.stage === "declined" ? "Closed." : `step ${STEP[m.stage] || 1} of 6.`} ${status}`);
    if (NEXT[m.stage]) L.push(`- What happens next: ${NEXT[m.stage]}`);
    if (q.amount != null) L.push(`- Fixed fee: ${money(p.amount ?? q.amount, p.currency || q.currency)}. ${p.status === "paid" ? `Paid ${lagos(p.paidAt)}.` : (m.engagement && m.engagement.signedAt ? "Due now: the engagement letter is signed." : "Payable once the client signs the engagement letter.")}`);
    if (m.engagement && m.engagement.signedAt) L.push(`- Engagement letter signed ${lagos(m.engagement.signedAt)}.`);
    for (const u of (uR.data || []).filter(u => u.matter_id === m.id).slice(-3)) L.push(`- Update from the lawyer on ${lagos(u.created_at)}: ${u.body}${u.next_step ? ` Next: ${u.next_step}${u.eta ? `, expected by ${lagos(u.eta)}` : ""}.` : ""}`);
    const files = (fR.data || []).filter(f => f.matter_id === m.id);
    if (files.length) L.push(`- Documents on file: ${files.map(f => `${f.name} (${f.side === "client" ? "uploaded by the client" : "from the firm"}, ${lagos(f.created_at)})`).join("; ")}`);
    if (m.stage === "delivered") L.push(`- Final document approved ${lagos(m.signed_at)} and released ${lagos(m.delivered_at)}. The client can download it from the matter page.`);
  }
  for (const i of iR.data || []) L.push(`INVOICE ${i.no}: ${i.description}, ${money(i.amount, i.currency)}, ${i.status === "paid" ? `paid ${lagos(i.paid_at)}` : `due ${lagos(i.due_at)}${Date.parse(i.due_at) < Date.now() ? " (overdue)" : ""}`}.`);
  for (const r of rR.data || []) L.push(`RETAINER: ${r.title}, ${money(r.amount, r.currency)} a month, billed on day ${r.bill_day}. Scope: ${r.scope || "not stated"}.`);
  for (const b of bR.data || []) L.push(`CALL BOOKED: ${lagos(b.starts_at, true)} Lagos time, ${b.mode}, ${b.length_min} minutes.`);
  if (!ms.length && !(iR.data || []).length) L.push("The client has no matters, invoices or calls on file yet.");
  const len = (aR.data && aR.data.value && aR.data.value.length) || 30;
  L.push("FIRM INFORMATION:",
    `- Calls with a lawyer last ${len} minutes and are booked on the Book a call page.`,
    "- Fees are fixed and agreed in the engagement letter before any work starts.",
    "- Fees and invoices are paid by card, bank transfer or USSD on the Billing page, which also has receipts and a statement.",
    "- Messages to a lawyer go through the Messages page. Documents are uploaded on each matter's page.");
  return L.join("\n");
}

/* ---------- Prompts ---------- */
const ASK_SYSTEM = "You are the client assistant of Three Pillars Legal, a law firm in Lagos, Nigeria. You answer a client's factual questions about their own matters, fees, invoices, documents and calls, using ONLY the client file you are given. You are not a lawyer and you never give legal advice.";
function askPrompt(name, facts, q) {
  return [
    "Hand the question to a lawyer (handover true) if ANY of these apply: it asks for advice, an opinion, or a view on rights, risk, prospects or what the client should do; it mentions a dispute, court, threat, deadline, time limit or complaint; the client seems upset or in a hurry; they ask for a person; the answer is not clearly in the file; or you are unsure.",
    "When you answer: 2 to 4 short sentences of plain British English, addressed to the client as \"you\". Use only facts in the file. Never promise a date or outcome the file doesn't give. Never mention anyone else's matters. No greeting or sign-off.",
    "", `Client: ${name}`, "<file>", facts, "</file>", "", "<question>", q, "</question>", "",
    'Reply with JSON only: {"handover": false, "reason": "<if handing over, a short reason for the firm>", "answer": "<your answer, or an empty string if handing over>", "sources": ["<each file line you relied on, shortened, e.g. TPL-2026-001 update 28 Nov>"]}'
  ].join("\n");
}

const INTAKE_SYSTEM = "You help prospective clients of Three Pillars Legal, a law firm in Lagos, Nigeria, turn a description of their situation into a clear request for a lawyer to review. The firm works in sport, entertainment, technology, start-ups, commercial transactions, data protection and dispute resolution. You organise; you do not advise. Never say what the law is, never predict an outcome, never suggest what the client should do.";
function intakePrompt(story) {
  return [
    "Services (choose the single closest key):", SERVICES.map(([k, l, s]) => `- ${k}: ${l} (${s})`).join("\n"),
    "", "The client's description:", "<description>", story, "</description>",
    "", "Reply with JSON only, in this shape:",
    '{"service": "<key>", "summary": "<3 to 5 sentences in the client\'s own voice (I or we), plain English, using only facts they gave: what is happening, what they want, any deadline>", "parties": ["<other people or organisations they named>"], "deadline": "<any date or deadline they mentioned, else an empty string>", "questions": ["<up to 3 short questions a lawyer would ask to scope this>"], "outsidePractice": false}',
    "Set outsidePractice to true only if the matter is clearly outside the firm's areas. Never invent facts, names, amounts or dates. If the description is too short to tell, choose \"other\" and keep the summary to what they said."
  ].join("\n");
}

const TRIAGE_SYSTEM = "You prepare a first pass on a new enquiry for a lawyer at Three Pillars Legal, a law firm in Lagos, Nigeria (sport, entertainment, technology, start-ups, commercial transactions, data protection, dispute resolution). The lawyer decides everything; you organise. Never say whether the firm should take the matter, never suggest a fee, and never treat an identity, sanctions or conflict check as passed or failed: only flag what the lawyer should look at. Use only facts in the request. Never invent names, amounts or dates.";
function triagePrompt(m) {
  return [
    "Services:", SERVICES.map(([k, l]) => `- ${k}: ${l}`).join("\n"), "",
    "<request>",
    `Client: ${m.client_name}${m.organisation ? ` (${m.organisation}${m.org_jurisdiction ? ", " + m.org_jurisdiction : ""})` : ""}`,
    `Service the client chose: ${m.type}`,
    `Other parties the client listed: ${(m.parties || []).join(", ") || "none"}`,
    `Description: ${String(m.summary || "").slice(0, 4000)}`,
    "</request>", "",
    'Reply with JSON only: {"summary": "<2 or 3 sentences for the lawyer>", "service": "<closest key>", "fit": "matches|different|outside", "parties": ["<every person or organisation named anywhere in the request, other than the client>"], "urgency": "normal|urgent", "deadline": "<any date given, else empty>", "flags": ["<up to 4 points a lawyer should look at first, e.g. a dispute or court date, a deadline, sensitive personal data, a cross-border element, a possible politically exposed person>"], "missing": ["<up to 4 facts needed to scope and quote a fixed fee>"], "questions": ["<up to 4 short follow-up questions for the client, plain English, addressed as you>"]}'
  ].join("\n");
}

const UPDATE_SYSTEM = "You rewrite a lawyer's internal notes as a short progress update for the firm's client. The firm is Three Pillars Legal, Lagos, Nigeria.";
function updatePrompt(m, notes) {
  return [
    "Rules: 2 to 4 sentences of plain British English. Address the client as \"you\". Say what has been done, what happens next, and anything we need from them.",
    "Use only facts in the notes. Give no legal advice beyond what the notes say, no view on likely outcomes, and no promised dates unless the notes give one.",
    "No greeting, no sign-off, no names of other clients, no internal jargon. Plain text only.",
    "", `Matter: ${labelOf(m.type)} (${m.ref}). Where it stands: ${STATUS[m.stage] || ""}`,
    "", "Lawyer's notes:", "<notes>", notes, "</notes>"
  ].join("\n");
}

module.exports = {
  callClaude, parseJSON, str, arr, SERVICE_KEYS, labelOf,
  HANDOVER_TEXT, t3Reason, aiPause, overLimit, clientFacts,
  ASK_SYSTEM, askPrompt, INTAKE_SYSTEM, intakePrompt, TRIAGE_SYSTEM, triagePrompt, UPDATE_SYSTEM, updatePrompt
};
