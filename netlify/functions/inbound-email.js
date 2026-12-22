// Ask the firm by email. Point your email provider's inbound webhook here (see SETUP-GUIDE section 19).
// Accepts a simple JSON body ({ from, subject, text, messageId }) or Postmark's inbound format
// ({ From / FromFull.Email, Subject, TextBody, MessageID }). The request must carry the shared secret
// in the "x-inbound-secret" header. Senders are matched to clients by their portal email address;
// unknown senders are held in "inbound_unmatched" for the firm to check, and nothing is triaged.
const { json, parseBody } = require("./_lib");
const { ingest, clientByEmail, safeEqual } = require("./_asks");

const addr = (v) => { const m = String(v || "").match(/<([^>]+)>/); return (m ? m[1] : String(v || "")).trim().toLowerCase(); };
// Keep the new message only: cut quoted history and signatures that most mail apps add below it.
function newPart(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const cut = lines.findIndex(l => /^>|^On .+ wrote:$|^-{2,}\s*Original Message|^From: .+/i.test(l.trim()));
  return (cut > 0 ? lines.slice(0, cut) : lines).join("\n").trim();
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  if (!safeEqual(event.headers["x-inbound-secret"], process.env.INBOUND_EMAIL_SECRET) || String(process.env.INBOUND_EMAIL_SECRET || "").length < 32) return { statusCode: 401 };
  const b = parseBody(event);
  const from = addr(b.from || (b.FromFull && b.FromFull.Email) || b.From);
  const subject = String(b.subject || b.Subject || "").trim();
  const text = newPart(b.text || b.TextBody || b.StrippedTextReply || "");
  const id = String(b.messageId || b.MessageID || "").slice(0, 300);
  if (!from || !id) return json(400, { error: "Missing sender or message id" });
  const body = (subject ? subject + "\n\n" : "") + text;
  try {
    const client = await clientByEmail(from);
    const out = await ingest("email", client, from, body, "email:" + id);
    return json(200, { ok: true, held: !!out.held });
  } catch (_) { return json(500, { error: "Could not store the message" }); }
};
