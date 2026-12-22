// Email through Resend. Emails never contain confidential detail:
// they tell the recipient something is waiting and ask them to sign in.
const SITE = () => process.env.SITE_URL;
const FIRM_INBOX = () => process.env.FIRM_NOTIFY_EMAIL;

function wrap(title, lines, cta) {
  return `<div style="font-family:Georgia,serif;color:#3F4247;max-width:520px;margin:0 auto;padding:32px 24px;background:#EFE9DF">
  <div style="font-family:Georgia,serif;letter-spacing:.24em;font-size:13px;font-weight:600">THREE PILLARS</div>
  <div style="letter-spacing:.4em;font-size:9px;color:#A44A2E;margin:2px 0 28px">LEGAL</div>
  <h1 style="font-weight:500;font-size:26px;margin:0 0 14px">${title}</h1>
  ${lines.map(l => `<p style="font-size:16px;line-height:1.55;margin:0 0 12px">${l}</p>`).join("")}
  <p style="margin:24px 0"><a href="${SITE()}" style="background:#3F4247;color:#EFE9DF;text-decoration:none;padding:12px 20px;font-family:Arial,sans-serif;font-size:14px">${cta}</a></p>
  <p style="font-family:Arial,sans-serif;font-size:11px;color:#716C65;margin-top:28px">Three Pillars Legal (3PL) · Beverley Agbakoba-Onyejianya t/a Three Pillars Legal Services · BN 9935347. For your security, sign in at ${SITE().replace(/^https?:\/\//, "")} rather than replying with confidential information.</p></div>`;
}
const esc = (t) => String(t || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function send(to, subject, html) {
  if (!to) return;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.FROM_EMAIL, to: [to], subject, html })
  });
  if (!res.ok) throw new Error("Email failed: " + res.status);
}
module.exports = { SITE, FIRM_INBOX, wrap, send, esc };
