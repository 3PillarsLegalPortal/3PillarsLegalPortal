// Email notifications through Resend. Emails never contain confidential detail:
// they tell the recipient something is waiting and ask them to sign in.
const { admin, json, getCaller, parseBody } = require("./_lib");

const { FIRM_INBOX, wrap, send, esc } = require("./_email");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, {});
  const caller = await getCaller(event);
  if (!caller) return json(401, {});
  const { type, matterId, bookingId, clientId, invoiceId } = parseBody(event);
  let m = null;
  if (matterId) {
    const { data } = await admin.from("matters").select("id, ref, client_id, client_name, email, stage, quick").eq("id", matterId).single();
    m = data;
    if (!m || (!caller.isStaff && m.client_id !== caller.user.id)) return json(404, {});
  }
  const first = m ? String(m.client_name).split(/\s+/)[0] : "";
  try {
    if (type === "request_received" && m) {
      await send(m.email, `We've received your request (${m.ref})`, wrap(`Thank you, ${esc(first)}.`, [m.quick ? `We've received your request for a ${esc(String(m.quick.label || "quick service").toLowerCase())}. We'll run our conflict and identity checks first, then send your engagement letter at the fixed price you saw. Your document is ready within 24 hours of payment.` : "We've received your request and will run our conflict checks first. Your engagement letter and fixed-fee quote will follow in the portal."], "Open the portal"));
      await send(FIRM_INBOX(), `New request ${m.ref}`, wrap("New request", [`A new request (${m.ref}) is waiting for a conflict check.`], "Open the firm desk"));
    } else if (type === "quote_sent" && m && caller.isStaff) {
      await send(m.email, `Your engagement letter is ready (${m.ref})`, wrap(`Your engagement letter is ready, ${esc(first)}.`, ["Please sign in to read and sign your engagement letter and pay the fixed fee. Work starts once both are done."], "Review and sign"));
    } else if (type === "message" && m) {
      if (caller.isStaff) await send(m.email, `New message from your lawyer (${m.ref})`, wrap("You have a new message.", ["Your lawyer has sent you a message about your matter. Please sign in to read it."], "Read the message"));
      else await send(FIRM_INBOX(), `Client message on ${m.ref}`, wrap("New client message", [`${esc(m.client_name)} has sent a message on ${m.ref}.`], "Open the firm desk"));
    } else if (type === "client_upload" && m && !caller.isStaff) {
      await send(FIRM_INBOX(), `Client document on ${m.ref}`, wrap("New client document", [`${esc(m.client_name)} has uploaded a document on ${m.ref}. The AI first look will be on the matter shortly.`], "Open the firm desk"));
    } else if (type === "delivered" && m && caller.isStaff) {
      await send(m.email, `Your documents are ready (${m.ref})`, wrap(`Your documents are ready, ${esc(first)}.`, ["A partner has approved your documents. Sign in to read and download them."], "Open my documents"));
    } else if (type === "kyc_requested" && m && caller.isStaff) {
      await send(m.email, "Please confirm your identity", wrap(`One quick step, ${esc(first)}.`, ["Before we can send your engagement letter, the rules for lawyers require us to confirm who our clients are. Please sign in and complete the short identity check. You only need to do this once."], "Complete the identity check"));
    } else if (type === "kyc_submitted" && !caller.isStaff) {
      const { data: p } = await admin.from("profiles").select("full_name, email").eq("id", caller.user.id).single();
      await send(FIRM_INBOX(), "Identity check to review", wrap("Identity check to review", [`${(p && (p.full_name || p.email)) || "A client"} has sent their identity check for review.`], "Open the firm desk"));
    } else if (type === "kyc_returned" && clientId && caller.isStaff) {
      const { data: p } = await admin.from("profiles").select("full_name, email").eq("id", clientId).single();
      if (p) await send(p.email, "We need a little more for your identity check", wrap("Your identity check", ["We need a little more information before we can approve your identity check. Please sign in to see what's needed."], "Update my details"));
    } else if (type === "update_published" && m && caller.isStaff) {
      await send(m.email, `An update on your matter (${m.ref})`, wrap(`There's an update on your matter, ${esc(first)}.`, ["Your lawyer has posted a progress update. Sign in to read it."], "Read the update"));
    } else if (type === "general_message") {
      // Client → firm inbox; firm → that client. The thread belongs to the client in clientId.
      if (caller.isStaff && clientId) {
        const { data: p } = await admin.from("profiles").select("full_name, email").eq("id", clientId).single();
        if (p) await send(p.email, "New message from Three Pillars Legal", wrap("You have a new message.", ["We've replied to your enquiry. Please sign in to read it."], "Read the message"));
      } else if (!caller.isStaff) {
        const { data: p } = await admin.from("profiles").select("full_name, email").eq("id", caller.user.id).single();
        await send(FIRM_INBOX(), "New general enquiry", wrap("New general enquiry", [`${esc((p && (p.full_name || p.email)) || "A client")} has sent a message in General enquiries.`], "Open the firm desk"));
      }
    } else if (type === "ai_handover" && !caller.isStaff) {
      const { data: p } = await admin.from("profiles").select("full_name, email").eq("id", caller.user.id).single();
      await send(FIRM_INBOX(), "A client question needs a lawyer", wrap("A client question needs a lawyer", [`The client assistant passed a question from ${esc((p && (p.full_name || p.email)) || "a client")} to General enquiries.`], "Open the firm desk"));
    } else if (type === "invoice_raised" && invoiceId && caller.isStaff) {
      const { data: inv } = await admin.from("invoices").select("no, client_id").eq("id", invoiceId).single();
      const { data: p } = inv ? await admin.from("profiles").select("full_name, email").eq("id", inv.client_id).single() : { data: null };
      if (p) await send(p.email, `New invoice ${inv.no}`, wrap("You have a new invoice.", [`Invoice ${esc(inv.no)} is ready. Sign in to see it and pay securely.`], "View in Billing"));
    } else if (type === "call_cancelled" && bookingId && caller.isStaff) {
      const { data: b } = await admin.from("bookings").select("*").eq("id", bookingId).single();
      if (b && b.status === "cancelled") {
        const when = new Date(b.starts_at).toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
        await send(b.client_email, "Your call has been cancelled", wrap("Your call has been cancelled.", [`We've had to cancel your call on ${when}, Lagos time. Please sign in to book another time, or send us a message.`], "Book another time"));
      }
    } else if (type === "call_booked" && bookingId) {
      const { data: b } = await admin.from("bookings").select("*").eq("id", bookingId).single();
      if (b && (caller.isStaff || b.client_id === caller.user.id)) {
        const when = new Date(b.starts_at).toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
        await send(b.client_email, "Your call is booked", wrap("Your call is booked.", [`${when}, Lagos time. ${b.mode}, ${b.length_min} minutes.`, b.mode === "Video call" ? "Your Zoom link is in the portal, under Book a call. Join from there at the time of the call." : `We'll call you on ${b.phone}.`], "View in the portal"));
        await send(FIRM_INBOX(), "New call booking", wrap("New call booking", [`${b.client_name} booked a ${b.mode.toLowerCase()} for ${when}, Lagos time.`], "Open the firm desk"));
      }
    }
  } catch (_) { return json(502, { sent: false }); }
  return json(200, { sent: true });
};
