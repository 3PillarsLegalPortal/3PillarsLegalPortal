// Drafts a plain-English progress update from a lawyer's notes (tier 2). Nothing reaches the client until the lawyer publishes it.
const { admin, json, getCaller, parseBody } = require("./_lib");
const { callClaude, UPDATE_SYSTEM, updatePrompt, overLimit } = require("./_ai");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller || !caller.isStaff) return json(403, { error: "Staff only." });
  const { matterId, notes } = parseBody(event);
  const n = String(notes || "").trim().slice(0, 3000);
  if (!n) return json(400, { error: "Write your notes first." });
  const { data: m } = await admin.from("matters").select("id, ref, type, stage").eq("id", matterId).single();
  if (!m) return json(404, { error: "Matter not found." });
  if (await overLimit(caller.user.id, "update", 60, 60)) return json(429, { error: "Too many requests." });
  try {
    const { text } = await callClaude({ system: UPDATE_SYSTEM, prompt: updatePrompt(m, n), maxTokens: 600 });
    return json(200, { text: text.slice(0, 1500) });
  } catch (e) { return json(e.status === 429 ? 429 : 502, { error: "The AI draft didn't complete." }); }
};
