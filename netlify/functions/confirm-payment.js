// Called by the portal when Flutterwave redirects the client back. Verifies server-side.
const { json, getCaller, parseBody } = require("./_lib");
const { verifyTransaction, applyVerifiedPayment } = require("./_payments");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  const { transactionId } = parseBody(event);
  if (!transactionId) return json(400, { error: "Missing transaction." });
  try {
    const data = await verifyTransaction(transactionId);
    const result = await applyVerifiedPayment(data);
    return json(result.ok ? 200 : 409, result);
  } catch (_) {
    return json(502, { ok: false, reason: "We couldn't confirm the payment yet. It will update automatically once Flutterwave confirms it." });
  }
};
