// Scheduled daily (see netlify.toml). On each active retainer's billing day, raises that month's invoice
// and emails the client. The database allows one retainer invoice per month, so a re-run or the firm's
// manual button can't bill twice.
// Written in Netlify's current function format (default export), which is the format its scheduled-functions docs use.
import lib from "./_lib.js";
import mail from "./_email.js";
const { admin, audit } = lib;
const { wrap, send } = mail;

const lagosToday = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
};

export default async () => {
  const { y, m, d } = lagosToday();
  const period = `${y}-${String(m).padStart(2, "0")}`;
  const label = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const { data: due } = await admin.from("retainers").select("*").eq("status", "active").lte("bill_day", d);
  let raised = 0;
  // Retainer fees are set before VAT; VAT is added at the rate in the 'quick' settings row (7.5% by default).
  const { data: rateRaw } = await admin.rpc("vat_rate");
  const rate = Number(rateRaw ?? 0.075);
  for (const r of due || []) {
    const { data: exists } = await admin.from("invoices").select("id").eq("retainer_id", r.id).eq("period", period).neq("status", "void").maybeSingle();
    if (exists) continue;
    const { data: no, error: nErr } = await admin.rpc("next_invoice_no");
    if (nErr || !no) continue;
    const { data: inv, error } = await admin.from("invoices").insert({
      no, client_id: r.client_id, kind: "retainer", description: `${r.title} · ${label}`.slice(0, 160), net: Number(r.amount), vat: Math.round(Number(r.amount) * rate * 100) / 100, vat_rate: rate,
      amount: Math.round((Number(r.amount) + Math.round(Number(r.amount) * rate * 100) / 100) * 100) / 100, currency: r.currency,
      due_at: new Date(Date.now() + 14 * 864e5).toISOString(), period, retainer_id: r.id
    }).select("id, no").single();
    if (error) continue;   // another run raised it first
    raised++;
    await audit(null, null, `Invoice ${inv.no} raised automatically for ${r.title} (${label})`);
    const { data: p } = await admin.from("profiles").select("email").eq("id", r.client_id).single();
    try { if (p) await send(p.email, `New invoice ${inv.no}`, wrap("You have a new invoice.", [`Your retainer invoice for ${label} (${inv.no}) is ready. Sign in to see it and pay securely.`], "View in Billing")); } catch (_) {}
  }
  console.log(`Retainer invoices raised: ${raised}`);
};
