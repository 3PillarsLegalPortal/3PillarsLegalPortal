// Ask your legal question: sorts a signed-in person's question for a written legal opinion and records the
// sort, so create_request can check the price the person accepts. Nothing is advised here.
const { admin, json, getCaller, parseBody } = require("./_lib");
const { callClaude, parseJSON, overLimit } = require("./_ai");
const OP = require("./_opinion");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  const o = OP.clean(parseBody(event));
  if (o.question.length < 20) return json(400, { error: "Please set out your question: a sentence or two is enough." });
  if (await overLimit(caller.user.id, "opinion", 10, 60)) return json(429, { error: "Too many requests. Try again later." });
  let r = null;
  try {
    const { text } = await callClaude({ system: OP.SYSTEM, prompt: OP.prompt(o), maxTokens: 500 });
    r = parseJSON(text);
    if (!r || typeof r !== "object") r = null;
  } catch (_) { r = null; }                          // without the AI, nothing is priced automatically
  const s = OP.rules(o, r);
  const { data, error } = await admin.from("opinion_sorts").insert({
    client_id: caller.user.id, area: o.area, question: o.question, scope: s.scope, complexity: s.complexity, flags: s.flags,
    priced: s.priced, title: s.title, reason: s.reason, ai: s.ai
  }).select("id").single();
  if (error) return json(500, { error: "That didn't work. Please try again." });
  return json(200, { id: data.id, ...s });
};
