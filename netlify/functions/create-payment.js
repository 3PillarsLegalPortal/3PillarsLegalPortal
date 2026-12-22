// Starts a Flutterwave Standard checkout for a signed engagement and returns the hosted payment link.
const crypto = require("crypto");
const { admin, json, getCaller, parseBody } = require("./_lib");
const { FLW, flwHeaders } = require("./_payments");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  const { matterId, invoiceId } = parseBody(event);
  if (invoiceId) return invoicePayment(caller, invoiceId);
  const { data: m } = await admin.from("matters").select("*").eq("id", matterId).single();
  if (!m || m.client_id !== caller.user.id) return json(404, { error: "Matter not found." });
  if (m.stage !== "quoted" || !m.engagement || !m.engagement.signedAt) return json(409, { error: "Please sign the engagement letter first." });
  if (!m.quote || !(Number(m.quote.amount) > 0)) return json(409, { error: "This matter has no fee to pay." });

  const txRef = `${m.ref}-${crypto.randomBytes(4).toString("hex")}`;
  await admin.from("payments").insert({ tx_ref: txRef, matter_id: m.id, amount: m.quote.amount, currency: m.quote.currency || "NGN" });

  const res = await fetch(`${FLW}/payments`, {
    method: "POST",
    headers: flwHeaders(),
    body: JSON.stringify({
      tx_ref: txRef,
      amount: m.quote.amount,
      currency: m.quote.currency || "NGN",
      redirect_url: `${process.env.SITE_URL}/?pay=return`,
      customer: { email: m.email, name: m.engagement.signedName || m.client_name },
      customizations: { title: "Three Pillars Legal", description: `${m.ref} fixed fee` },
      meta: { matter_id: m.id }
    })
  });
  const out = await res.json();
  if (!res.ok || !out.data || !out.data.link) return json(502, { error: "The payment page couldn't be opened. Please try again." });
  return json(200, { link: out.data.link });
};

// Invoices (extra work, disbursements, retainers) are paid the same way: Flutterwave's hosted page, then server-side verification.
async function invoicePayment(caller, invoiceId) {
  const { data: inv } = await admin.from("invoices").select("*").eq("id", invoiceId).single();
  if (!inv || inv.client_id !== caller.user.id) return json(404, { error: "Invoice not found." });
  if (inv.status !== "due") return json(409, { error: "This invoice isn't awaiting payment." });
  const txRef = `${inv.no}-${crypto.randomBytes(4).toString("hex")}`;
  await admin.from("payments").insert({ tx_ref: txRef, invoice_id: inv.id, amount: inv.amount, currency: inv.currency });
  const res = await fetch(`${FLW}/payments`, {
    method: "POST",
    headers: flwHeaders(),
    body: JSON.stringify({
      tx_ref: txRef, amount: inv.amount, currency: inv.currency,
      redirect_url: `${process.env.SITE_URL}/?pay=return`,
      customer: { email: caller.profile.email, name: caller.profile.full_name || caller.profile.email },
      customizations: { title: "Three Pillars Legal", description: `Invoice ${inv.no}` },
      meta: { invoice_id: inv.id }
    })
  });
  const out = await res.json();
  if (!res.ok || !out.data || !out.data.link) return json(502, { error: "The payment page couldn't be opened. Please try again." });
  return json(200, { link: out.data.link });
}
