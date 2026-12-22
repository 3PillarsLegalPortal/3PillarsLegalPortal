// Shared helpers for the portal's server functions.
const { createClient } = require("@supabase/supabase-js");

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
  body: JSON.stringify(body)
});

// Resolve the signed-in user from the Supabase access token the browser sends.
async function getCaller(event) {
  const header = event.headers.authorization || event.headers.Authorization || "";
  const token = header.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data || !data.user) return null;
  const { data: profile } = await admin.from("profiles").select("*").eq("id", data.user.id).single();
  if (!profile) return null;
  // Firm accounts count as staff only after two-step sign-in (the token's "aal" claim is "aal2").
  let aal = null;
  try { aal = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).aal || null; } catch (_) {}
  const staffRole = ["lawyer", "partner"].includes(profile.role), mfa = aal === "aal2";
  return { user: data.user, profile, staffRole, isStaff: staffRole && mfa, isPartner: profile.role === "partner" && mfa };
}

function parseBody(event) {
  try { return JSON.parse(event.body || "{}"); } catch (_) { return {}; }
}

async function audit(matterId, actorId, action) {
  await admin.from("audit_log").insert({ matter_id: matterId, actor_id: actorId || null, action });
}

module.exports = { admin, json, getCaller, parseBody, audit };
