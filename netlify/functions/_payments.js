// Flutterwave helpers. A payment is applied only after the server has verified it
// with Flutterwave's verify endpoint; the browser redirect is never trusted on its own.
const { admin, audit } = require("./_lib");

const FLW = "https://api.flutterwave.com/v3";
const flwHeaders = () => ({ Authorization: "Bearer " + process.env.FLW_SECRET_KEY, "content-type": "application/json" });

async function verifyTransaction(transactionId) {
  const res = await fetch(`${FLW}/transactions/${encodeURIComponent(transactionId)}/verify`, { headers: flwHeaders() });
  const out = await res.json();
  if (!res.ok || !out || !out.data) throw new Error("Verification failed");
  return out.data;
}

// Idempotent: safe to call from both the redirect and the webhook.
async function applyVerifiedPayment(data) {
  const { data: pay } = await admin.from("payments").select("*").eq("tx_ref", data.tx_ref).single();
  if (!pay) return { ok: false, reason: "Unknown payment reference" };
  if (pay.status === "successful") return { ok: true, already: true, matterId: pay.matter_id };
  const okStatus = data.status === "successful";
  const okCurrency = String(data.currency).toUpperCase() === String(pay.currency).toUpperCase();
  const okAmount = Number(data.amount) >= Number(pay.amount);
  if (!(okStatus && okCurrency && okAmount)) {
    await admin.from("payments").update({ status: "failed", flw_transaction_id: String(data.id), verified_at: new Date().toISOString() }).eq("tx_ref", pay.tx_ref);
    return { ok: false, reason: "Payment not successful or amount did not match" };
  }
  const now = new Date().toISOString();
  await admin.from("payments").update({ status: "successful", flw_transaction_id: String(data.id), method: data.payment_type || null, verified_at: now }).eq("tx_ref", pay.tx_ref);
  if (pay.invoice_id) {
    const { data: inv } = await admin.from("invoices").update({ status: "paid", paid_at: now, method: (data.payment_type || "Flutterwave") + " via Flutterwave",
      reference: data.flw_ref || pay.tx_ref, allocation: "client" }).eq("id", pay.invoice_id).eq("status", "due").select("no, matter_id").maybeSingle();
    if (inv) await audit(inv.matter_id, null, `Payment for ${inv.no} (${pay.currency} ${Number(pay.amount).toLocaleString("en-GB")}) verified with Flutterwave and allocated to client money`);
    return { ok: true, kind: "invoice", invoiceId: pay.invoice_id };
  }
  const { data: matter } = await admin.from("matters").select("id, stage").eq("id", pay.matter_id).single();
  if (matter && matter.stage === "quoted") {
    await admin.from("matters").update({
      stage: "drafting",
      payment: { status: "paid", amount: Number(pay.amount), currency: pay.currency, method: (data.payment_type || "Flutterwave") + " via Flutterwave",
                 reference: data.flw_ref || pay.tx_ref, paidAt: now, allocation: "client" }
    }).eq("id", pay.matter_id);
    await audit(pay.matter_id, null, `Payment of ${pay.currency} ${Number(pay.amount).toLocaleString("en-GB")} verified with Flutterwave and allocated to client money`);
    await startDraftOnPayment(pay.matter_id);
  }
  return { ok: true, kind: "matter", matterId: pay.matter_id };
}

// Starts the AI first draft as soon as the fee is verified. A failure here never affects the payment:
// the lawyer can still press "Generate AI first draft" on the firm desk.
async function startDraftOnPayment(matterId) {
  const secret = process.env.INTERNAL_FUNCTION_SECRET;
  if (!secret || !process.env.SITE_URL) return;
  try {
    await fetch(`${process.env.SITE_URL}/.netlify/functions/draft-background`, {
      method: "POST", headers: { "content-type": "application/json", "x-internal-secret": secret }, body: JSON.stringify({ matterId, auto: true })
    });
  } catch (_) {}
}

module.exports = { FLW, flwHeaders, verifyTransaction, applyVerifiedPayment };
