// Background function: fills a review table. For each document it sends the document
// text and the questions to the Anthropic API, checks every quote against the text,
// and saves the answers. The firm desk sees each document's answers arrive live.
// Body: { reviewId, jobs: [{ docId, colKeys: [...] }] }
const { admin, getCaller, parseBody } = require("./_lib");
const { SYSTEM, buildPrompt, parseAnswers, toCells } = require("./_review");

const CONCURRENCY = 3;

async function reviewOne(review, job) {
  const { data: doc } = await admin.from("review_docs").select("*").eq("id", job.docId).eq("review_id", review.id).single();
  if (!doc || doc.status === "unreadable" || !doc.body) return;
  const cols = review.columns.filter(c => job.colKeys.includes(c.key));
  if (!cols.length) return;
  await admin.from("review_docs").update({ status: "running", error: null, status_at: new Date().toISOString() }).eq("id", doc.id);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": process.env.ANTHROPIC_VERSION || "2026-10-21",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
        max_tokens: Math.min(8000, 600 + cols.length * 450),
        system: SYSTEM,
        messages: [{ role: "user", content: buildPrompt(cols, doc.name, doc.body) }]
      })
    });
    const out = await res.json();
    if (!res.ok) throw new Error((out && out.error && out.error.message) || ("AI service returned " + res.status));
    const text = (out.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    const rows = toCells(parseAnswers(text), cols, doc.body).map(r => ({
      ...r, doc_id: doc.id, review_id: review.id, verified_by: null, verified_at: null, updated_at: new Date().toISOString()
    }));
    const { error } = await admin.from("review_cells").upsert(rows, { onConflict: "doc_id,col_key" });
    if (error) throw new Error("Answers couldn't be saved");
    await admin.from("review_docs").update({ status: "done", error: null, status_at: new Date().toISOString() }).eq("id", doc.id);
  } catch (err) {
    await admin.from("review_docs").update({ status: "error", error: String(err.message || err).slice(0, 300), status_at: new Date().toISOString() }).eq("id", doc.id);
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const caller = await getCaller(event);
  if (!caller || !caller.isStaff) return { statusCode: 403 };
  const { reviewId, jobs } = parseBody(event);
  if (!reviewId || !Array.isArray(jobs) || !jobs.length || jobs.length > 200) return { statusCode: 400 };
  const { data: review } = await admin.from("reviews").select("*").eq("id", reviewId).single();
  if (!review) return { statusCode: 404 };

  const clean = jobs.filter(j => j && typeof j.docId === "string" && Array.isArray(j.colKeys))
    .map(j => ({ docId: j.docId, colKeys: j.colKeys.filter(k => typeof k === "string").slice(0, 40) }));
  await admin.from("review_docs").update({ status: "queued", error: null, status_at: new Date().toISOString() })
    .in("id", clean.map(j => j.docId)).eq("review_id", reviewId).neq("status", "unreadable");

  const queue = [...clean];
  const worker = async () => { while (queue.length) await reviewOne(review, queue.shift()); };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { statusCode: 202 };
};
