// Ask the firm: triage a new request (background: Netlify returns 202 at once).
// The client who sent it may start it once; staff may run it again for a request still "triaging".
const { admin, getCaller, parseBody } = require("./_lib");
const { triageAsk } = require("./_asks");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const caller = await getCaller(event);
  if (!caller) return { statusCode: 401 };
  const { askId } = parseBody(event);
  const { data: ask } = await admin.from("asks").select("id, client_id, status").eq("id", askId).single();
  if (!ask) return { statusCode: 404 };
  if (!caller.isStaff && ask.client_id !== caller.user.id) return { statusCode: 403 };
  if (ask.status !== "triaging") return { statusCode: 409 };
  try { await triageAsk(ask.id); } catch (_) { /* left as "triaging"; the desk shows a Retry button */ }
  return { statusCode: 202 };
};
