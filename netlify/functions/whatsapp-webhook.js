// Ask the firm by WhatsApp, through the WhatsApp Business Platform (Cloud API) webhook.
// GET: Meta's verification handshake (WHATSAPP_VERIFY_TOKEN). POST: incoming messages, signed by Meta
// with your app secret (X-Hub-Signature-256), which is checked before anything is read.
// Text messages from a number that matches one client's portal phone number become requests;
// anything else is held in "inbound_unmatched" for the firm. The portal never replies on WhatsApp.
const crypto = require("crypto");
const { json } = require("./_lib");
const { ingest, clientByPhone, safeEqual } = require("./_asks");

exports.handler = async (event) => {
  if (event.httpMethod === "GET") {
    const q = event.queryStringParameters || {};
    if (q["hub.mode"] === "subscribe" && safeEqual(q["hub.verify_token"], process.env.WHATSAPP_VERIFY_TOKEN)) return { statusCode: 200, body: String(q["hub.challenge"] || "") };
    return { statusCode: 403 };
  }
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const secret = process.env.WHATSAPP_APP_SECRET || "";
  const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : String(event.body || "");
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  if (!secret || !safeEqual(event.headers["x-hub-signature-256"], want)) return { statusCode: 401 };
  let b = {};
  try { b = JSON.parse(raw); } catch (_) { return { statusCode: 400 }; }
  const msgs = [];
  for (const e of b.entry || []) for (const c of e.changes || []) for (const m of ((c.value || {}).messages || [])) msgs.push(m);
  for (const m of msgs) {
    if (m.type !== "text" || !m.text || !m.id) continue;          // voice notes, images and documents: phase 2
    try { await ingest("whatsapp", await clientByPhone(m.from), "+" + String(m.from).replace(/\D/g, ""), m.text.body, "wa:" + m.id); } catch (_) {}
  }
  return json(200, { ok: true });   // always 200 once verified, so Meta does not keep retrying
};
