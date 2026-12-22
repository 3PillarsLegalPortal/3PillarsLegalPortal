// Client assistant (AI policy tier 1). Answers a signed-in client's factual question from THEIR OWN file only.
// Tier 3 questions never reach the AI. When the assistant is off or paused, or the AI is unsure, the question goes
// to a lawyer in General enquiries. Every question and answer is logged for lawyer review.
const { admin, json, getCaller, parseBody } = require("./_lib");
const { callClaude, parseJSON, ASK_SYSTEM, askPrompt, HANDOVER_TEXT, t3Reason, aiPause, overLimit, clientFacts } = require("./_ai");
const { FIRM_INBOX, wrap, send, esc } = require("./_email");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  if (caller.staffRole) return json(403, { error: "The assistant is for clients." });
  const q = String(parseBody(event).question || "").trim().slice(0, 600);
  if (!q) return json(400, { error: "Ask a question first." });
  if (await overLimit(caller.user.id, "ask", 20, 60)) return json(429, { error: "Too many questions. Try again later." });

  const clientId = caller.user.id, t0 = Date.now();
  const e = { kind: "answer", client_id: clientId, question: q, answer: "", tier: 1, reason: "", sources: [], handed_over: false, decided_by: "ai" };
  const hand = (reason, by) => Object.assign(e, { tier: 3, handed_over: true, reason: String(reason || "").slice(0, 200), decided_by: by });
  const pause = await aiPause(), rule = t3Reason(q);
  if (pause) hand("Assistant " + (pause.auto ? "paused: " : "off: ") + pause.reason, "pause");
  else if (rule) hand(rule, "rule");
  else {
    try {
      const facts = await clientFacts(clientId);
      const name = caller.profile.full_name || caller.profile.email;
      const { text } = await callClaude({ system: ASK_SYSTEM, prompt: askPrompt(name, facts, q), maxTokens: 700 });
      const out = parseJSON(text);
      const ans = out && typeof out.answer === "string" ? out.answer.trim().slice(0, 1200) : "";
      if (!out || out.handover !== false || !ans) hand((out && typeof out.reason === "string" && out.reason.trim()) || "The assistant wasn't sure", "ai");
      else { e.answer = ans; e.sources = Array.isArray(out.sources) ? out.sources.filter(x => typeof x === "string").map(x => x.slice(0, 160)).slice(0, 6) : []; }
    } catch (err) { hand(err.status === 429 ? "The AI service was busy" : "The assistant didn't complete", "rule"); }
  }
  e.ms = Date.now() - t0;
  if (e.handed_over) {
    e.answer = HANDOVER_TEXT;
    await admin.from("general_messages").insert({ client_id: clientId, sender_id: clientId, sender_side: "client", body: ("Passed on by the assistant: " + q).slice(0, 5000), via_ai: true });
    try { await send(FIRM_INBOX(), "A client question needs a lawyer", wrap("A client question needs a lawyer", [`The client assistant passed a question from ${esc(caller.profile.full_name || caller.profile.email)} to General enquiries.`], "Open the firm desk")); } catch (_) {}
  }
  const { data: row, error } = await admin.from("ai_log").insert(e).select("id, created_at").single();
  if (error) return json(500, { error: "That didn't save." });
  return json(200, { id: row.id, at: row.created_at, answer: e.answer, handedOver: e.handed_over });
};
