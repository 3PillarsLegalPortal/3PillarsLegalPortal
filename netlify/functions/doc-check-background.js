// AI first look at a document a client uploads (AI policy tier 2). Runs in the background (Netlify returns 202).
// The lawyer gets the first look (file_checks, staff only). The client gets a factual receipt only
// (matter_files.receipt: pages, readable, whether it looks like the document asked for). Nothing legal reaches the client.
// PDFs and images go to the model as they are, so scans are read too; Word files are converted to text first.
const { admin, getCaller, parseBody, audit } = require("./_lib");
const { parseJSON, str, arr, labelOf, overLimit } = require("./_ai");

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const API_VERSION = () => process.env.ANTHROPIC_VERSION || "2026-10-21";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_IMAGE_B64 = 9.5 * 1024 * 1024;   // the API's per-image limit is 10 MB base64-encoded
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const SYSTEM = "You give a lawyer at Three Pillars Legal (Lagos, Nigeria) a first look at a document a client has uploaded. You do not advise the client and you do not decide anything; the lawyer does. Use only what the document shows. Never invent names, dates or amounts. If the document is blank, garbled or unreadable, say so.";
function instructions(m, f, req) {
  return [
    `Matter: ${labelOf(m.type)} (${m.ref}). Client: ${m.client_name}.`,
    req ? `The lawyer asked the client for: "${req.title}"${req.note ? ` (${req.note})` : ""}.` : "The client uploaded this without a specific request.",
    `File name: ${f.name}.`, "",
    'Reply with JSON only: {"readable": true, "pages": <number of pages you can see, or null>, "docType": "<what kind of document, e.g. player representation agreement>", "matches": "yes|no|unclear|n/a", "summary": "<2 or 3 sentences for the lawyer>", "parties": ["<named parties>"], "dates": [{"what": "<e.g. term ends>", "date": "<as written>"}], "flags": ["<up to 5 points a lawyer should look at first, with the clause or page>"], "missing": ["<pages, schedules, signatures or attachments that seem to be missing>"]}',
    'Use "n/a" for matches when there was no specific request.'
  ].join("\n");
}

async function setState(fileId, matterId, fields, receipt) {
  await admin.from("file_checks").upsert({ file_id: fileId, matter_id: matterId, updated_at: new Date().toISOString(), ...fields });
  if (receipt !== undefined) await admin.from("matter_files").update({ receipt }).eq("id", fileId);
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405 };
  const caller = await getCaller(event);
  if (!caller) return { statusCode: 401 };
  const { fileId } = parseBody(event);
  const { data: f } = await admin.from("matter_files").select("*").eq("id", fileId).single();
  if (!f) return { statusCode: 404 };
  const { data: m } = await admin.from("matters").select("id, ref, type, client_id, client_name").eq("id", f.matter_id).single();
  if (!m) return { statusCode: 404 };
  const { data: existing } = await admin.from("file_checks").select("status").eq("file_id", fileId).maybeSingle();
  // The client who uploaded the file may start one check, straight after uploading. Staff may run it again.
  if (!caller.isStaff && !(f.side === "client" && f.uploaded_by === caller.user.id && m.client_id === caller.user.id && !existing && Date.now() - Date.parse(f.created_at) < 15 * 60e3)) return { statusCode: 403 };
  if (existing && existing.status === "running") return { statusCode: 409 };
  if (!caller.isStaff && await overLimit(caller.user.id, "doccheck", 20, 60)) return { statusCode: 429 };

  const at = () => new Date().toISOString();
  await setState(fileId, m.id, { status: "running", result: null, reason: "" }, { status: "running" });
  const t0 = Date.now();
  try {
    if (!process.env.ANTHROPIC_API_KEY) throw Object.assign(new Error("AI not configured"), { skip: "The AI check isn't set up on this site yet." });
    const { data: blob, error } = await admin.storage.from("matter-files").download(f.path);
    if (error || !blob) throw new Error("File not found in storage");
    const buf = Buffer.from(await blob.arrayBuffer());
    const req = f.request_id ? (await admin.from("doc_requests").select("title, note").eq("id", f.request_id).maybeSingle()).data : null;
    const ask = instructions(m, f, req);
    let content;
    if (f.mime === "application/pdf") {
      content = [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") } }, { type: "text", text: ask }];
    } else if (IMAGE_TYPES.includes(f.mime)) {
      const b64 = buf.toString("base64");
      if (b64.length > MAX_IMAGE_B64) throw Object.assign(new Error("Image too large"), { skip: "This image is too large for the AI check. Read it yourself." });
      content = [{ type: "image", source: { type: "base64", media_type: f.mime, data: b64 } }, { type: "text", text: ask }];
    } else {
      let text = "";
      if (f.mime === DOCX) text = (await require("mammoth").extractRawText({ buffer: buf })).value || "";
      else if (f.mime === "text/plain") text = buf.toString("utf8");
      else throw Object.assign(new Error("Unsupported type"), { skip: "This file type isn't checked by the AI." });
      content = [{ type: "text", text: `<document>\n${text.slice(0, 120000) || "(no text could be extracted)"}\n</document>\n\n${ask}` }];
    }
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": API_VERSION(), "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL(), max_tokens: 1500, system: SYSTEM, messages: [{ role: "user", content }] })
    });
    const raw = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error("AI error " + res.status), { busy: res.status === 429 || res.status === 529, tooBig: res.status === 413 });
    const out = parseJSON((raw.content || []).filter(b => b.type === "text").map(b => b.text).join("\n")) || {};
    const pages = Number.isInteger(out.pages) && out.pages > 0 && out.pages < 5000 ? out.pages : null;
    const result = {
      at: at(), pages, readable: out.readable !== false, docType: str(out.docType, 120),
      matches: ["yes", "no", "unclear", "n/a"].includes(out.matches) ? out.matches : (req ? "unclear" : "n/a"),
      summary: str(out.summary, 700), parties: arr(out.parties, 8, 120),
      dates: Array.isArray(out.dates) ? out.dates.filter(d => d && typeof d.what === "string").slice(0, 6).map(d => ({ what: String(d.what).slice(0, 80), date: String(d.date || "").slice(0, 40) })) : [],
      flags: arr(out.flags, 5, 240), missing: arr(out.missing, 4, 160), ms: Date.now() - t0
    };
    if (!result.summary && !result.docType) throw new Error("The AI returned nothing usable");
    await setState(fileId, m.id, { status: "done", result, reason: "" }, { status: "done", at: result.at, pages: result.pages, readable: result.readable, matches: req ? result.matches : "n/a" });
    await admin.from("ai_log").insert({ kind: "doccheck", client_id: m.client_id, matter_id: m.id, question: `First look at ${f.name}`.slice(0, 300), answer: result.summary || result.docType, tier: 2, sources: [f.name], ms: result.ms });
    await audit(m.id, caller.isStaff ? caller.user.id : null, `AI first look at ${f.name.slice(0, 80)} (for lawyer review)`);
  } catch (e) {
    const skipped = !!(e && e.skip);
    const reason = skipped ? e.skip : e && e.busy ? "The AI was busy. Try again in a minute." : e && e.tooBig ? "This file is too large for the AI check. Read it yourself." : "The check didn't complete. Read the document yourself, or try again.";
    await setState(fileId, m.id, { status: skipped ? "skipped" : "error", reason }, { status: skipped ? "skipped" : "error" });
  }
  return { statusCode: 202 };
};
