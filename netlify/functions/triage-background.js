// AI first pass on a new enquiry (AI policy tier 2), for the lawyer only. Runs in the background (Netlify returns 202 at once).
// The client who just made the request may start it once; staff may run it again at any time.
const { admin, getCaller, parseBody, audit } = require("./_lib");
const { callClaude, parseJSON, str, arr, SERVICE_KEYS, TRIAGE_SYSTEM, triagePrompt } = require("./_ai");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const caller = await getCaller(event);
  if (!caller) return { statusCode: 401 };
  const { matterId } = parseBody(event);
  const { data: m } = await admin.from("matters").select("*").eq("id", matterId).single();
  if (!m) return { statusCode: 404 };
  const { data: i } = await admin.from("matter_internal").select("triage, triage_status").eq("matter_id", matterId).single();
  if (!i) return { statusCode: 404 };
  if (!caller.isStaff && !(m.client_id === caller.user.id && m.stage === "intake" && !i.triage && i.triage_status === "idle")) return { statusCode: 403 };
  if (i.triage_status === "running") return { statusCode: 409 };

  await admin.from("matter_internal").update({ triage_status: "running" }).eq("matter_id", matterId);
  const t0 = Date.now();
  try {
    const { text } = await callClaude({ system: TRIAGE_SYSTEM, prompt: triagePrompt(m), maxTokens: 1500 });
    const out = parseJSON(text) || {};
    const t = { at: new Date().toISOString(), summary: str(out.summary, 900), service: SERVICE_KEYS.includes(out.service) ? out.service : m.type,
      fit: ["matches", "different", "outside"].includes(out.fit) ? out.fit : "matches", parties: arr(out.parties, 15, 120), urgency: out.urgency === "urgent" ? "urgent" : "normal",
      deadline: str(out.deadline, 80), flags: arr(out.flags, 4, 240), missing: arr(out.missing, 4, 200), questions: arr(out.questions, 4, 240), ms: Date.now() - t0 };
    if (!t.summary) throw new Error("The AI returned no summary");
    await admin.from("matter_internal").update({ triage: t, triage_status: "idle", updated_at: new Date().toISOString() }).eq("matter_id", matterId);
    await admin.from("ai_log").insert({ kind: "triage", client_id: m.client_id, matter_id: m.id, question: "First pass on a new enquiry", answer: t.summary, tier: 2, sources: ["Request " + m.ref], ms: t.ms });
    await audit(matterId, caller.isStaff ? caller.user.id : null, "AI first pass prepared for lawyer review");
  } catch (_) {
    await admin.from("matter_internal").update({ triage_status: "error" }).eq("matter_id", matterId);
  }
  return { statusCode: 202 };
};
