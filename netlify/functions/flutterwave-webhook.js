// Flutterwave webhook. The payload is never trusted: the transaction is re-verified with the API.
// If FLW_WEBHOOK_HASH is set, the request must also carry the matching secret hash header
// (confirm the header name in Flutterwave's webhooks guide for your account; it is commonly "verif-hash").
const { json } = require("./_lib");
const { verifyTransaction, applyVerifiedPayment } = require("./_payments");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, {});
  const expected = process.env.FLW_WEBHOOK_HASH;
  const headerName = (process.env.FLW_WEBHOOK_HEADER || "verif-hash").toLowerCase();
  if (expected && (event.headers[headerName] || "") !== expected) return json(401, {});
  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch (_) { return json(400, {}); }
  const id = body && body.data && body.data.id;
  if (!id) return json(200, { ignored: true });
  try {
    const data = await verifyTransaction(id);
    await applyVerifiedPayment(data);
  } catch (_) { /* Flutterwave retries failed deliveries */ return json(500, {}); }
  return json(200, { received: true });
};
