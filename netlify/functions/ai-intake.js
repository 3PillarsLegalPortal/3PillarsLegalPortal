// Intake assistant: turns a signed-in client's own words into a structured request they then check and edit.
// Nothing is saved here: the text is processed only to organise it (privacy notice, section 5).
const { json, getCaller, parseBody } = require("./_lib");
const { callClaude, parseJSON, str, arr, SERVICE_KEYS, INTAKE_SYSTEM, intakePrompt, overLimit } = require("./_ai");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  const story = String(parseBody(event).story || "").trim().slice(0, 4000);
  if (story.length < 20) return json(400, { error: "Tell us a little more first." });
  if (await overLimit(caller.user.id, "intake", 10, 60)) return json(429, { error: "Too many requests. Try again later." });
  try {
    const { text } = await callClaude({ system: INTAKE_SYSTEM, prompt: intakePrompt(story), maxTokens: 1200 });
    const out = parseJSON(text) || {};
    const svc = str(out.service, 30);
    return json(200, { service: SERVICE_KEYS.includes(svc) ? svc : "other", summary: str(out.summary, 1500) || story, parties: arr(out.parties, 12, 120),
      deadline: str(out.deadline, 80), questions: arr(out.questions, 3, 200), outsidePractice: out.outsidePractice === true });
  } catch (e) { return json(e.status === 503 ? 503 : e.status === 429 ? 429 : 502, { error: "The assistant couldn't organise that." }); }
};
