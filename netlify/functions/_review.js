// Review tables: the prompt sent for each document, and the check that each quote
// really appears in the document. Kept identical to public/reviews.js.

const SYSTEM = "You extract facts from legal documents for a lawyer at Three Pillars Legal, a Lagos law firm. " +
  "You answer only from the document provided, copy quotes exactly, and say \"Not stated\" when the document is silent. " +
  "You never give legal advice and never invent facts, dates, amounts or clause numbers.";

function buildPrompt(cols, docName, body) {
  return [
    "You are extracting information from one legal document for a lawyer's review table.",
    "Rules:",
    "- Answer only from the document text below. Never use outside knowledge or guess.",
    "- If the document does not deal with a question, answer exactly \"Not stated\" and leave quote empty.",
    "- answer: plain English, at most 40 words. Facts only, no legal advice.",
    "- quote: the passage that supports the answer, copied character for character from the document (at most 400 characters). Do not paraphrase, correct or tidy it. If you must skip words, use \"...\".",
    "- location: the clause or section number or heading where the quote appears, and the page if the text shows [Page N] markers. Empty if unknown.",
    "- confidence: high, medium or low.",
    "",
    "Reply with only JSON in this shape:",
    "{\"answers\":[{\"key\":\"c1\",\"answer\":\"...\",\"quote\":\"...\",\"location\":\"...\",\"confidence\":\"high\"}]}",
    "",
    "Questions:",
    ...cols.map(c => `- key ${c.key}: ${c.label}. ${c.prompt || ""}`.trim()),
    "",
    `Document name: ${docName}`,
    "<document>",
    body,
    "</document>"
  ].join("\n");
}

function norm(s) {
  return String(s || "").normalize("NFKC").toLowerCase()
    .replace(/­/g, "")
    .replace(/[‘’‚‛′`]/g, "'")
    .replace(/[“”„″]/g, "\"")
    .replace(/[‐-―−]/g, "-")
    .replace(/\[page \d+\]/g, " ")
    .replace(/\s+/g, " ").trim();
}
// true: every part of the quote appears in the text; false: it doesn't; null: nothing to check.
function checkQuote(quote, body) {
  const q = norm(quote);
  if (!q) return null;
  const B = norm(body);
  const parts = q.split(/\s*\.\.\.\s*/).map(p => p.trim()).filter(p => p.length >= 6);
  if (!parts.length) return B.includes(q);
  return parts.every(p => B.includes(p));
}

// Read the model's reply tolerantly: whole reply, a fenced block, or first { to last }.
function parseAnswers(text) {
  const tryParse = (s) => { try { return JSON.parse(s); } catch (_) { return undefined; } };
  let v = tryParse(text);
  if (v === undefined) { const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text); if (m) v = tryParse(m[1]); }
  if (v === undefined) { const a = text.indexOf("{"), b = text.lastIndexOf("}"); if (a >= 0 && b > a) v = tryParse(text.slice(a, b + 1)); }
  const list = Array.isArray(v) ? v : v && Array.isArray(v.answers) ? v.answers : null;
  if (!list) throw new Error("The AI reply couldn't be read");
  return list;
}

const clip = (s, n) => String(s == null ? "" : s).slice(0, n);
const CONF = new Set(["high", "medium", "low"]);

// Turn the model's answers into cell rows for the asked columns only.
function toCells(list, cols, body) {
  const byKey = Object.fromEntries(list.filter(a => a && typeof a.key === "string").map(a => [a.key, a]));
  return cols.map(c => {
    const a = byKey[c.key];
    if (!a) return { col_key: c.key, answer: "No answer returned. Re-run this document.", quote: "", location: "", confidence: "low", quote_found: null };
    const quote = clip(a.quote, 600);
    return {
      col_key: c.key,
      answer: clip(a.answer, 600),
      quote,
      location: clip(a.location, 160),
      confidence: CONF.has(String(a.confidence).toLowerCase()) ? String(a.confidence).toLowerCase() : null,
      quote_found: checkQuote(quote, body)
    };
  });
}

module.exports = { SYSTEM, buildPrompt, checkQuote, parseAnswers, toCells };
