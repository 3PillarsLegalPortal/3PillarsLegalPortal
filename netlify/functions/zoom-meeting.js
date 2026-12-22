// Creates or cancels the Zoom meeting for a booked video call.
// Uses a Zoom Server-to-Server OAuth app owned by the firm's Zoom account (see SETUP-GUIDE.md, section 12).
// The meeting is scheduled on the firm's host user. The join link is saved on the booking,
// where only the client who booked and firm staff can read it (row-level security).
const { admin, json, getCaller, parseBody } = require("./_lib");

let cached = { token: null, expires: 0 };

async function zoomToken() {
  if (cached.token && Date.now() < cached.expires - 60000) return cached.token;
  const basic = Buffer.from(`${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`).toString("base64");
  const res = await fetch("https://zoom.us/oauth/token", {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "account_credentials", account_id: process.env.ZOOM_ACCOUNT_ID })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.access_token) throw new Error("zoom_auth");
  cached = { token: out.access_token, expires: Date.now() + (Number(out.expires_in) || 3600) * 1000 };
  return cached.token;
}

async function zoom(path, method, body) {
  const res = await fetch(`https://api.zoom.us/v2${path}`, {
    method,
    headers: { Authorization: `Bearer ${await zoomToken()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const out = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, out };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  if (!process.env.ZOOM_ACCOUNT_ID || !process.env.ZOOM_CLIENT_ID || !process.env.ZOOM_CLIENT_SECRET || !process.env.ZOOM_HOST_USER) {
    return json(503, { error: "Zoom isn't connected yet." });
  }
  const caller = await getCaller(event);
  if (!caller) return json(401, { error: "Please sign in again." });
  const { bookingId, action } = parseBody(event);
  const { data: b } = await admin.from("bookings").select("*").eq("id", bookingId).single();
  if (!b || (!caller.isStaff && b.client_id !== caller.user.id)) return json(404, { error: "Booking not found." });
  if (b.mode !== "Video call") return json(200, { skipped: true });

  try {
    if (action === "delete") {
      if (b.zoom_meeting_id && b.zoom_status !== "deleted") {
        const r = await zoom(`/meetings/${encodeURIComponent(b.zoom_meeting_id)}`, "DELETE");
        if (!r.ok && r.status !== 404) return json(502, { error: "Zoom didn't cancel the meeting. Delete it in Zoom." });
      }
      await admin.from("bookings").update({ zoom_status: "deleted" }).eq("id", b.id);
      return json(200, { deleted: true });
    }

    // Create, once. A second call returns the existing link.
    if (b.status !== "booked") return json(409, { error: "This call isn't booked." });
    if (b.zoom_join_url && b.zoom_status === "ready") return json(200, { joinUrl: b.zoom_join_url });
    await admin.from("bookings").update({ zoom_status: "creating" }).eq("id", b.id);
    const r = await zoom(`/users/${encodeURIComponent(process.env.ZOOM_HOST_USER)}/meetings`, "POST", {
      // Kept generic: the meeting title and agenda show in the host's Zoom account and calendar,
      // so they carry no client name or topic.
      topic: "Three Pillars Legal call",
      type: 2,
      start_time: new Date(b.starts_at).toISOString().replace(/\.\d{3}Z$/, "Z"),
      duration: b.length_min,
      timezone: "Africa/Lagos",
      agenda: "Call booked through the client portal.",
      settings: { join_before_host: false, waiting_room: true, auto_recording: "none", approval_type: 2 }
    });
    if (!r.ok || !r.out.join_url) {
      await admin.from("bookings").update({ zoom_status: "failed" }).eq("id", b.id);
      return json(502, { error: "We couldn't create the Zoom link. We'll send it before the call." });
    }
    await admin.from("bookings").update({ zoom_meeting_id: String(r.out.id), zoom_join_url: r.out.join_url, zoom_status: "ready" }).eq("id", b.id);
    return json(200, { joinUrl: r.out.join_url });
  } catch (_) {
    await admin.from("bookings").update({ zoom_status: "failed" }).eq("id", b.id);
    return json(502, { error: "We couldn't reach Zoom. We'll send the link before the call." });
  }
};
