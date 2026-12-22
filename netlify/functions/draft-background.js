// Background function (Netlify runs files ending in "-background" for up to 15 minutes
// and returns 202 to the browser at once). It writes the AI first draft into the
// staff-only matter_internal row; the lawyer desk sees it arrive via live updates.
// It also runs on its own when a payment is verified (AI policy tier 2: the lawyer still edits and a partner signs off).
// That call comes from the payment code with the shared INTERNAL_FUNCTION_SECRET instead of a signed-in user.
const crypto = require("crypto");
const { admin, getCaller, parseBody, audit } = require("./_lib");
const { SYSTEM, draftPrompt } = require("./_playbooks");

function internalCall(event) {
  const want = process.env.INTERNAL_FUNCTION_SECRET || "", got = event.headers["x-internal-secret"] || "";
  if (!want || want.length < 32 || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const internal = internalCall(event);
  const caller = internal ? null : await getCaller(event);
  if (!internal && (!caller || !caller.isStaff)) return { statusCode: 403 };
  const { matterId, auto } = parseBody(event);
  if (!matterId) return { statusCode: 400 };

  const { data: matter } = await admin.from("matters").select("*").eq("id", matterId).single();
  if (!matter || !["drafting", "review"].includes(matter.stage)) return { statusCode: 409 };
  const { data: row } = await admin.from("matter_internal").select("*").eq("matter_id", matterId).single();
  if (!row || (row.conflict && row.conflict.status) !== "cleared") return { statusCode: 409 };
  if (row.draft_status === "running") return { statusCode: 409 };
  // An automatic run never overwrites a draft a lawyer has already started.
  if (auto && String(row.draft || "").trim()) return { statusCode: 409 };

  await admin.from("matter_internal").update({ draft_status: "running", draft_error: "", updated_at: new Date().toISOString() }).eq("matter_id", matterId);

  try {
    const { data: msgs } = await admin.from("messages").select("body").eq("matter_id", matterId).eq("sender_side", "client").order("created_at", { ascending: false }).limit(5);
    const { prompt } = draftPrompt(matter, (msgs || []).reverse());
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": process.env.ANTHROPIC_VERSION || "2026-10-21",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
        max_tokens: 8000,
        system: SYSTEM,
        messages: [{ role: "user", content: prompt }]
      })
    });
    const out = await res.json();
    if (!res.ok) throw new Error((out && out.error && out.error.message) || ("AI service returned " + res.status));
    const text = (out.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    if (!text) throw new Error("The AI returned no text");
    await admin.from("matter_internal").update({
      draft: text, draft_source: "ai", draft_auto: !!auto, checklist: {}, draft_status: "idle", draft_error: "", updated_at: new Date().toISOString()
    }).eq("matter_id", matterId);
    if (matter.stage === "drafting") await admin.from("matters").update({ stage: "review" }).eq("id", matterId);
    await audit(matterId, caller ? caller.user.id : null, (auto ? "AI first draft started automatically on payment" : "AI first draft generated") + (out.stop_reason === "max_tokens" ? " (cut short; finish by hand)" : ""));
  } catch (err) {
    await admin.from("matter_internal").update({ draft_status: "error", draft_error: String(err.message || err).slice(0, 300) }).eq("matter_id", matterId);
  }
  return { statusCode: 202 };
};
