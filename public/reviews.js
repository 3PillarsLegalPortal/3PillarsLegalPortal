/* Three Pillars Legal: review tables (firm desk).
   Upload a batch of documents, choose the questions (columns), and the AI fills a grid.
   Every answer carries the exact words it relied on; the portal checks that those words
   really appear in the document, and a lawyer ticks each answer once checked.
   Storage and AI are supplied by an adapter (deps.store), so the same screen runs in
   the live portal (Supabase + server function) and in the preview. */
(function () {
  "use strict";

  /* ---------- Column presets ---------- */
  const PRESETS = {
    player: { label: "Player contracts", cols: [
      ["Parties", "The club and the player as named, with any registration or ID details given."],
      ["Term", "Start date, end date and any option to extend."],
      ["Remuneration", "Basic wage or salary, how often it is paid and the currency."],
      ["Bonuses and signing-on fee", "Signing-on fee, appearance, goal, win or other bonuses."],
      ["Image rights", "Who owns or may use the player's image and name, and on what terms."],
      ["Termination", "Grounds on which either side may end the contract, and notice periods."],
      ["Release or buy-out clause", "Any fixed release fee, buy-out or transfer clause."],
      ["Agent and intermediary", "Named agent or intermediary, and who pays any commission."],
      ["Governing law and disputes", "Governing law, and where disputes go (for example FIFA, CAS, national body or courts)."]
    ] },
    sponsorship: { label: "Sponsorship agreements", cols: [
      ["Parties", "The rights holder and the sponsor as named."],
      ["Term and renewal", "Start, end, and any renewal or first-refusal right."],
      ["Fees and payment", "Total fee, instalments, due dates and currency."],
      ["Rights granted", "Category, exclusivity and the specific rights given to the sponsor."],
      ["Territory", "Where the rights apply."],
      ["Marks and image use", "Use of each party's marks, names and athletes' images, and approvals needed."],
      ["Reputation clause", "Any morality, reputation or conduct clause and its consequences."],
      ["Termination", "Grounds to end early and what happens to fees already paid."],
      ["Governing law and disputes", "Governing law and dispute forum."]
    ] },
    nda: { label: "NDAs", cols: [
      ["Parties", "The parties as named."],
      ["Mutual or one-way", "Whether both sides or only one side's information is protected."],
      ["Confidential information", "How confidential information is defined."],
      ["Exclusions", "Information that is excluded (public, already known, independently developed and so on)."],
      ["Term and survival", "How long the agreement and the duty of confidence last."],
      ["Return or destruction", "Duties to return or destroy information."],
      ["Restrictive covenants", "Any non-solicit, non-compete or similar restriction."],
      ["Governing law and disputes", "Governing law and dispute forum."]
    ] },
    commercial: { label: "Commercial contracts", cols: [
      ["Parties", "The parties as named."],
      ["Term", "Start, end and renewal."],
      ["Price and payment", "Price, payment terms and currency."],
      ["Liability cap", "Any limit or exclusion of liability."],
      ["Indemnities", "Indemnities given, and by whom."],
      ["Assignment and change of control", "Whether the contract can be assigned or survives a change of control."],
      ["Termination", "Grounds and notice to terminate."],
      ["Data protection", "Data protection obligations and any reference to the NDPA, GDPR or similar."],
      ["Governing law and disputes", "Governing law and dispute forum."]
    ] },
    custom: { label: "Start from blank", cols: [] }
  };
  const newKey = () => "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const presetCols = (p) => (PRESETS[p] || PRESETS.custom).cols.map(([label, prompt], i) => ({ key: "c" + (i + 1), label, prompt }));

  /* ---------- Prompt and quote check (the server uses the same rules) ---------- */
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
      .replace(/\u00ad/g, "")
      .replace(/[\u2018\u2019\u201a\u201b\u2032`]/g, "'")
      .replace(/[\u201c\u201d\u201e\u2033]/g, "\"")
      .replace(/[\u2010-\u2015\u2212]/g, "-")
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
  // Model answers -> cells for the asked columns (same rules as the server's _review.js).
  function toCells(list, cols, body) {
    const byKey = {};
    for (const a of (Array.isArray(list) ? list : list && Array.isArray(list.answers) ? list.answers : [])) if (a && typeof a.key === "string") byKey[a.key] = a;
    const clip = (v, n) => String(v == null ? "" : v).slice(0, n);
    const out = {};
    for (const c of cols) {
      const a = byKey[c.key];
      if (!a) { out[c.key] = { answer: "No answer returned. Re-run this document.", quote: "", location: "", confidence: "low", quoteFound: null, verifiedAt: null, verifiedBy: null }; continue; }
      const quote = clip(a.quote, 600), conf = String(a.confidence || "").toLowerCase();
      out[c.key] = { answer: clip(a.answer, 600), quote, location: clip(a.location, 160), confidence: ["high", "medium", "low"].includes(conf) ? conf : null, quoteFound: checkQuote(quote, body), verifiedAt: null, verifiedBy: null };
    }
    return out;
  }
  const isNotStated = (a) => /^not stated\.?$/i.test(String(a || "").trim());

  /* ---------- Reading documents in the browser ---------- */
  const scripts = {};
  function loadScript(src) {
    if (!scripts[src]) scripts[src] = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = src; s.async = true; s.onload = res; s.onerror = () => { delete scripts[src]; rej(new Error("load")); };
      document.head.append(s);
    });
    return scripts[src];
  }
  async function readDocument(file, vendor, maxChars) {
    const name = file.name.toLowerCase();
    let body = "", pages = 0;
    if (file.type === "application/pdf" || name.endsWith(".pdf")) {
      await loadScript(vendor.pdf);
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = vendor.pdfWorker;
      const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
      pages = pdf.numPages;
      const out = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        const text = tc.items.map(it => (it.str || "") + (it.hasEOL ? "\n" : " ")).join("").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
        out.push(`[Page ${i}]\n${text}`);
      }
      body = out.join("\n\n");
    } else if (name.endsWith(".docx") || /wordprocessingml/.test(file.type)) {
      await loadScript(vendor.mammoth);
      const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      body = String(r.value || "").replace(/\n{3,}/g, "\n\n").trim();
    } else if (file.type === "text/plain" || name.endsWith(".txt")) {
      body = (await file.text()).trim();
    } else {
      return { error: "Only PDF, Word (.docx) and text files can be reviewed." };
    }
    const letters = (body.replace(/\[Page \d+\]/g, "").match(/[A-Za-z]/g) || []).length;
    if (letters < 200) return { body: "", chars: 0, truncated: false, unreadable: true, error: pages ? "No readable text. It looks like a scan. Run it through OCR (text recognition) and upload it again." : "No readable text found." };
    const truncated = body.length > maxChars;
    if (truncated) body = body.slice(0, maxChars);
    return { body, chars: body.length, truncated };
  }

  /* ---------- Screen ---------- */
  window.TPReviews = function createReviews(deps) {
    const { h, hint, fmt, store } = deps;
    const st = { openId: null, form: { title: "", preset: "player", matterId: "" }, msg: "", busy: false,
      editCols: null, sel: null, upMsg: "", upBusy: false, confirmDel: false, confirmRerun: null, texts: {}, showFull: false };
    const rerender = () => deps.rerender();
    const canWrite = () => !!deps.canWrite();

    function open(id) { st.openId = id; st.sel = null; st.editCols = null; st.confirmDel = false; st.upMsg = ""; rerender(); }
    function close() { st.openId = null; st.sel = null; st.editCols = null; rerender(); }

    function signature() {
      return JSON.stringify([{ ...st, texts: Object.keys(st.texts).length }, store.list(), st.openId ? store.docs(st.openId) : null, st.openId ? store.cells(st.openId) : null, deps.matters().length, canWrite()]);
    }

    function render(box) {
      const rv = st.openId && store.list().find(r => r.id === st.openId);
      if (rv && st.justCreated === rv.id) st.justCreated = null;
      if (st.openId && !rv) {
        if (st.justCreated === st.openId) { box.append(h("div", { class: "empty" }, h("h2", { class: "h-card", text: "Opening your review…" }))); return; }
        st.openId = null;
      }
      if (rv) reviewView(box, rv); else listView(box);
    }

    /* ----- List and create ----- */
    function listView(box) {
      const f = st.form, list = store.list();
      const title = h("input", { type: "text", id: "rv-title", placeholder: "For example: Lagoon City FC squad contracts" });
      title.value = f.title; title.addEventListener("input", () => { f.title = title.value; });
      const preset = h("select", { id: "rv-preset" }, ...Object.entries(PRESETS).map(([k, p]) => h("option", { value: k, text: p.label })));
      preset.value = f.preset; preset.addEventListener("change", () => { f.preset = preset.value; });
      const matter = h("select", { id: "rv-matter" }, h("option", { value: "", text: "Not linked to a matter" }),
        ...deps.matters().map(m => h("option", { value: m.id, text: `${m.ref || ""} · ${m.client}${m.organisation ? " · " + m.organisation : ""}` })));
      matter.value = f.matterId; matter.addEventListener("change", () => { f.matterId = matter.value; });
      box.append(
        h("div", { class: "file-head" }, h("div", null, h("div", { class: "eyebrow", text: "Review tables" }),
          h("h1", { class: "h-card", style: "margin-top:4px", text: "Review a batch of documents" }),
          h("div", { class: "muted", style: "max-width:62ch;margin-top:6px", text: "Upload contracts, choose the questions, and the AI fills a grid: one row per document, one column per question. Every answer shows the exact words it relied on, so you can check it in seconds." }))),
        h("div", { class: "sec" }, h("h2", { class: "h-section", text: "New review" }),
          h("div", { class: "grid2" },
            h("div", { class: "field wide" }, h("label", { for: "rv-title", text: "Name" }), title),
            h("div", { class: "field" }, h("label", { for: "rv-preset", text: "Starting questions" }), preset),
            h("div", { class: "field" }, h("label", { for: "rv-matter", text: "Matter (optional)" }), matter)),
          hint("You can edit, add or remove questions before running the review."),
          st.msg ? h("div", { class: "formmsg err", role: "alert", text: st.msg }) : null,
          h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", disabled: !canWrite() || st.busy, onclick: async () => {
            if (!f.title.trim()) { st.msg = "Give the review a name."; rerender(); return; }
            st.busy = true; st.msg = ""; rerender();
            try {
              const id = await store.create({ title: f.title.trim().slice(0, 160), preset: f.preset, matterId: f.matterId || null, columns: presetCols(f.preset) });
              st.form = { title: "", preset: "player", matterId: "" };
              st.busy = false;
              st.justCreated = id;
              open(id);
              if (f.preset === "custom") { st.editCols = []; rerender(); }
            } catch (_) { st.busy = false; st.msg = "That didn't save. Try again."; rerender(); }
          } }, st.busy ? "Creating…" : "Create review"))),
        h("div", { class: "sec" }, h("h2", { class: "h-section", text: "Your reviews" }),
          list.length ? h("div", { class: "rt-list" }, ...list.map(r => {
            const docs = store.docs(r.id), cells = store.cells(r.id);
            const total = docs.filter(d => d.status !== "unreadable").length * r.columns.length;
            let done = 0, checked = 0;
            for (const d of docs) for (const c of r.columns) { const x = cells[d.id] && cells[d.id][c.key]; if (x) { done++; if (x.verifiedAt) checked++; } }
            const m = r.matterId && deps.matters().find(x => x.id === r.matterId);
            return h("button", { class: "rt-row", type: "button", onclick: () => open(r.id) },
              h("b", { text: r.title }), h("span", { class: "hint", text: fmt(r.createdAt, false) }),
              h("span", { class: "meta", text: [m ? m.ref : null, `${docs.length} document${docs.length === 1 ? "" : "s"}`, `${r.columns.length} question${r.columns.length === 1 ? "" : "s"}`, total ? `${checked} of ${done} answers checked` : null].filter(Boolean).join(" · ") }));
          })) : hint("No reviews yet.")));
    }

    /* ----- One review ----- */
    function reviewView(box, rv) {
      const docs = store.docs(rv.id), cells = store.cells(rv.id), cols = rv.columns;
      const busyDocs = docs.filter(d => d.status === "queued" || d.status === "running");
      const missingFor = (d) => d.status === "unreadable" ? [] : cols.filter(c => !(cells[d.id] && cells[d.id][c.key])).map(c => c.key);
      const jobs = docs.filter(d => !busyDocs.includes(d)).map(d => ({ docId: d.id, colKeys: missingFor(d) })).filter(j => j.colKeys.length);
      let total = 0, done = 0, checked = 0, notFound = 0;
      for (const d of docs) if (d.status !== "unreadable") for (const c of cols) { total++; const x = cells[d.id] && cells[d.id][c.key]; if (x) { done++; if (x.verifiedAt) checked++; if (x.quoteFound === false) notFound++; } }
      const m = rv.matterId && deps.matters().find(x => x.id === rv.matterId);

      box.append(h("div", { class: "file-head" },
        h("div", null,
          h("button", { class: "btn ghost small", type: "button", style: "margin-left:-6px", onclick: close }, "← All reviews"),
          h("div", { class: "eyebrow", style: "margin-top:6px", text: "Review table" + (m ? " · " + m.ref : "") }),
          h("h1", { class: "h-card", style: "margin-top:4px", text: rv.title }),
          h("div", { class: "muted", text: `${docs.length} document${docs.length === 1 ? "" : "s"} · ${cols.length} question${cols.length === 1 ? "" : "s"} · ${done ? `${checked} of ${done} answers checked` : "not run yet"}` })),
        h("div", { class: "actions" },
          h("button", { class: "btn small", type: "button", disabled: !done, onclick: () => exportCsv(rv, docs, cells) }, "Export to Excel (CSV)"),
          st.confirmDel
            ? h("span", { class: "actions" }, h("button", { class: "btn small danger", type: "button", onclick: async () => { st.confirmDel = false; try { await store.remove(rv.id); close(); } catch (_) { deps.setStatus("That review couldn't be deleted. Try again."); } } }, "Confirm delete"), h("button", { class: "btn small", type: "button", onclick: () => { st.confirmDel = false; rerender(); } }, "Cancel"))
            : h("button", { class: "btn small danger", type: "button", disabled: !canWrite(), onclick: () => { st.confirmDel = true; rerender(); } }, "Delete review"))));

      // Questions
      const qsec = h("div", { class: "sec" }, h("div", { class: "spread" }, h("h2", { class: "h-section", text: "Questions" }),
        st.editCols ? null : h("button", { class: "btn small", type: "button", disabled: !canWrite(), onclick: () => { st.editCols = cols.map(c => ({ ...c, orig: c.key })); rerender(); } }, "Edit questions")));
      if (st.editCols) qsec.append(colEditor(rv)); else qsec.append(cols.length ? h("div", { class: "rt-cols" }, ...cols.map(c => h("span", { class: "rt-chip", title: c.prompt || "", text: c.label }))) : hint("No questions yet. Press Edit questions to add some."));
      box.append(qsec);

      // Documents and run
      const input = h("input", { type: "file", multiple: true, accept: ".pdf,.docx,.txt,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document", style: "display:none", id: "rv-files" });
      input.addEventListener("change", () => { addFiles(rv, [...input.files]); input.value = ""; });
      const drop = h("div", { class: "drop" }, input,
        h("div", null, "Drag PDF, Word or text files here, or ", h("button", { class: "btn ghost small", type: "button", style: "padding:0 2px;text-decoration:underline", disabled: !canWrite() || st.upBusy, onclick: () => input.click() }, "choose files"), "."),
        h("div", { class: "hint", style: "margin-top:6px", text: deps.uploadNote || "Up to 20 MB each. Scanned PDFs need text recognition (OCR) first." }),
        deps.sampleDocs && canWrite() ? h("div", { style: "margin-top:10px" }, h("button", { class: "btn small", type: "button", disabled: st.upBusy, onclick: () => addSamples(rv) }, "Add three sample contracts")) : null);
      if (canWrite()) {
        drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
        drop.addEventListener("dragleave", () => drop.classList.remove("over"));
        drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles(rv, [...e.dataTransfer.files]); });
      }
      const runBtn = h("button", { class: "btn primary", type: "button", disabled: !canWrite() || !jobs.length || !cols.length || !!st.editCols, onclick: async () => {
        try { await store.run(rv, jobs); } catch (e) { deps.setStatus((e && e.message) || "The review couldn't start. Try again."); }
        rerender();
      } }, busyDocs.length ? "Reviewing…" : jobs.length && done ? "Answer the new questions" : !jobs.length && done ? "All questions answered" : "Run review");
      box.append(h("div", { class: "sec" }, h("h2", { class: "h-section", text: "Documents" }), drop,
        st.upMsg ? h("div", { class: "formmsg" + (/didn't|couldn't|Only|over/.test(st.upMsg) ? " err" : ""), role: "status", text: st.upMsg }) : null,
        h("div", { class: "actions" }, runBtn,
          busyDocs.length ? h("span", { class: "hint", role: "status", text: `Reviewing ${busyDocs.length} document${busyDocs.length === 1 ? "" : "s"}… Answers appear as each one finishes.${deps.runNote ? " " + deps.runNote : ""}` })
            : jobs.length ? h("span", { class: "hint", text: `${jobs.length} document${jobs.length === 1 ? "" : "s"} to review.` }) : null),
        total ? h("div", { class: "rt-progress", title: `${checked} of ${total} checked` }, h("i", { style: `width:${Math.round(100 * checked / total)}%` })) : null));

      // Grid
      if (docs.length && cols.length) {
        box.append(h("div", { class: "sec" },
          h("div", { class: "spread" }, h("h2", { class: "h-section", text: "Review grid" }),
            notFound ? h("span", { class: "rt-flag crit", text: `${notFound} quote${notFound === 1 ? "" : "s"} not found in the document` }) : null),
          grid(rv, docs, cells, cols),
          hint("Click any answer to see the quote in context and mark it checked. Don't rely on an answer until a lawyer has checked it against the document.")));
      }
      // Detail
      if (st.sel) { const d = docs.find(x => x.id === st.sel.docId), c = cols.find(x => x.key === st.sel.colKey); if (d && c) box.append(detail(rv, d, c, cells[d.id] && cells[d.id][c.key])); else st.sel = null; }
    }

    function grid(rv, docs, cells, cols) {
      const thead = h("thead", null, h("tr", null, h("th", { class: "rt-doc", scope: "col", text: "Document" }), ...cols.map(c => h("th", { scope: "col", title: c.prompt || "", text: c.label }))));
      const tbody = h("tbody");
      for (const d of docs) {
        const tr = h("tr");
        const status = d.status === "unreadable" ? h("span", { class: "rt-flag crit", text: "No readable text" })
          : d.status === "error" ? h("span", { class: "rt-flag crit", title: d.error || "", text: "Failed" })
          : d.status === "queued" ? h("span", { class: "rt-flag muted", text: "Waiting" })
          : d.status === "running" ? h("span", { class: "rt-flag warn", text: "Reading…" }) : null;
        const rerunKey = "rerun:" + d.id;
        tr.append(h("th", { class: "rt-doc", scope: "row" },
          h("div", { class: "rt-docname", text: d.name }),
          h("div", { class: "rt-docmeta" }, status, d.truncated ? h("span", { class: "rt-flag warn", title: "Only the first part of this document was reviewed.", text: "Long: partly reviewed" }) : null,
            d.status !== "unreadable" && canWrite() && !["queued", "running"].includes(d.status) && cells[d.id] && Object.keys(cells[d.id]).length
              ? (st.confirmRerun === rerunKey
                ? h("span", null, h("button", { type: "button", onclick: async () => { st.confirmRerun = null; try { await store.run(rv, [{ docId: d.id, colKeys: rv.columns.map(c => c.key) }]); } catch (_) {} rerender(); } }, "Confirm re-run"), " · ", h("button", { type: "button", onclick: () => { st.confirmRerun = null; rerender(); } }, "Cancel"))
                : h("button", { type: "button", title: "Ask the AI again for every question on this document. This clears its checked marks.", onclick: () => { st.confirmRerun = rerunKey; rerender(); } }, "Re-run"))
              : null,
            canWrite() && !["queued", "running"].includes(d.status) ? h("button", { type: "button", onclick: async () => { try { await store.removeDoc(rv, d); if (st.sel && st.sel.docId === d.id) st.sel = null; } catch (_) {} rerender(); } }, "Remove") : null),
          d.status === "error" && d.error ? h("div", { class: "rt-docmeta", text: d.error }) : null));
        for (const c of cols) {
          const x = cells[d.id] && cells[d.id][c.key];
          const sel = st.sel && st.sel.docId === d.id && st.sel.colKey === c.key;
          let inner;
          if (!x) inner = [h("span", { class: "rt-none", text: d.status === "running" || d.status === "queued" ? "…" : d.status === "unreadable" ? "" : "Not run yet" })];
          else {
            const ns = isNotStated(x.answer);
            inner = [h("span", { class: "rt-ans" + (ns ? " rt-none" : ""), text: x.answer || "" }),
              h("span", { class: "rt-flags" },
                x.verifiedAt ? h("span", { class: "rt-flag ok", text: "✓ Checked" }) : null,
                x.quoteFound === false ? h("span", { class: "rt-flag crit", text: "Quote not found" }) : null,
                x.confidence === "low" && !ns ? h("span", { class: "rt-flag warn", text: "Low confidence" }) : null)];
          }
          tr.append(h("td", null, h("button", { class: "rt-cell", type: "button", "aria-pressed": String(!!sel), disabled: !x, "aria-label": `${d.name}: ${c.label}`, onclick: () => { st.sel = { docId: d.id, colKey: c.key }; st.showFull = false; rerender(); setTimeout(() => { const el = document.getElementById("rt-detail"); if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, 30); } }, ...inner)));
        }
        tbody.append(tr);
      }
      return h("div", { class: "rt-scroll" }, h("table", { class: "rt" }, thead, tbody));
    }

    function detail(rv, d, c, x) {
      const sec = h("div", { class: "sec rt-detail", id: "rt-detail" });
      sec.append(h("div", { class: "spread" }, h("div", null, h("div", { class: "eyebrow", text: d.name }), h("h2", { class: "h-section", style: "margin-top:4px", text: c.label })),
        h("button", { class: "btn ghost small", type: "button", onclick: () => { st.sel = null; rerender(); } }, "Close")));
      if (!x) { sec.append(hint("Not answered yet.")); return sec; }
      const ns = isNotStated(x.answer);
      sec.append(h("p", { class: "instructions", style: "font-size:18px", text: x.answer || "" }));
      if (x.quote) sec.append(h("blockquote", { class: "rt-quote", text: x.quote }));
      sec.append(h("dl", { class: "kv" },
        h("dt", { text: "Where" }), h("dd", { text: x.location || "Not given" }),
        h("dt", { text: "Quote check" }), h("dd", null, x.quoteFound === true ? h("span", { class: "rt-flag ok", text: "Found word for word in the document" }) : x.quoteFound === false ? h("span", { class: "rt-flag crit", text: "Not found in the document. Treat this answer as unreliable and check by hand." }) : h("span", { class: "rt-flag muted", text: ns ? "Nothing quoted: the AI found nothing on this" : "Nothing to check" })),
        h("dt", { text: "Confidence" }), h("dd", { text: x.confidence ? x.confidence[0].toUpperCase() + x.confidence.slice(1) : "Not given" }),
        h("dt", { text: "Question asked" }), h("dd", { text: c.prompt || c.label })));
      // context
      const ctxBox = h("div", { class: "rt-context", "aria-live": "polite", text: "Loading the document text…" });
      sec.append(h("div", { class: "field" }, h("span", { class: "label", text: st.showFull ? "Full document text" : "In context" }), ctxBox,
        h("div", { class: "actions" }, h("button", { class: "btn ghost small", type: "button", onclick: () => { st.showFull = !st.showFull; rerender(); } }, st.showFull ? "Show the passage only" : "Show the full text"))));
      fillContext(ctxBox, d, x);
      // check
      sec.append(h("div", { class: "actions" },
        x.verifiedAt
          ? h("span", { class: "rt-flag ok", text: `✓ Checked${x.verifiedByName ? " by " + x.verifiedByName : ""} · ${fmt(x.verifiedAt)}` })
          : null,
        h("button", { class: x.verifiedAt ? "btn small" : "btn primary", type: "button", disabled: !canWrite(), onclick: async () => {
          try { await store.setChecked(rv, d, c.key, !x.verifiedAt); } catch (_) { deps.setStatus("That didn't save. Try again."); }
          rerender();
        } }, x.verifiedAt ? "Remove checked mark" : "I've checked this against the document")));
      return sec;
    }

    async function fillContext(el, d, x) {
      let text = st.texts[d.id];
      if (text == null) {
        try { text = st.texts[d.id] = await store.docText(d); } catch (_) { el.textContent = "The document text couldn't be loaded."; return; }
      }
      el.replaceChildren();
      const range = x.quote ? locate(text, x.quote) : null;
      if (st.showFull) {
        if (range) el.append(text.slice(0, range[0]), h("mark", { text: text.slice(range[0], range[1]) }), text.slice(range[1]));
        else el.textContent = text;
        if (range) setTimeout(() => { const mk = el.querySelector("mark"); if (mk) el.scrollTop = mk.offsetTop - 60; }, 20);
        return;
      }
      if (!range) { el.textContent = x.quote ? "This passage couldn't be found in the text. Use \"Show the full text\" to look for it." : "No passage was quoted for this answer."; return; }
      const a = Math.max(0, range[0] - 450), b = Math.min(text.length, range[1] + 450);
      el.append(a > 0 ? "…" : "", text.slice(a, range[0]), h("mark", { text: text.slice(range[0], range[1]) }), text.slice(range[1], b), b < text.length ? "…" : "");
    }
    // Find the quote in the original text, allowing for line breaks, page markers and quote styles.
    function locate(text, quote) {
      const part = String(quote).split(/\.\.\.|…/).map(s => s.trim()).filter(Boolean)[0] || "";
      const words = part.split(/\s+/).filter(Boolean).slice(0, 60);
      if (!words.length) return null;
      const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['‘’`]/g, "['‘’`]").replace(/["“”]/g, "[\"“”]").replace(/[-‐‑–—]/g, "[-‐‑–—]");
      try {
        const re = new RegExp(words.map(esc).join("\\s*(?:\\[Page \\d+\\]\\s*)?\\s+"), "i");
        const mm = re.exec(text);
        return mm ? [mm.index, mm.index + mm[0].length] : null;
      } catch (_) { return null; }
    }

    function colEditor(rv) {
      const list = st.editCols;
      const wrap = h("div", { class: "stack" });
      list.forEach((c, i) => {
        const lab = h("input", { type: "text", "aria-label": "Question name", placeholder: "Short name, e.g. Image rights" });
        lab.value = c.label; lab.addEventListener("input", () => { c.label = lab.value; });
        const pr = h("textarea", { rows: "2", "aria-label": "What to look for", placeholder: "What should the AI look for?" });
        pr.value = c.prompt || ""; pr.addEventListener("input", () => { c.prompt = pr.value; });
        wrap.append(h("div", { class: "rt-colrow" }, lab, pr, h("button", { class: "btn small", type: "button", onclick: () => { list.splice(i, 1); rerender(); } }, "Remove")));
      });
      const msg = h("div", { class: "formmsg err", role: "alert" });
      wrap.append(
        h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", disabled: list.length >= 20, onclick: () => { list.push({ key: null, label: "", prompt: "" }); rerender(); } }, "Add a question")),
        hint("Changing a question's wording means it will be asked again; its old answers and checked marks are set aside."),
        msg,
        h("div", { class: "actions" },
          h("button", { class: "btn primary", type: "button", onclick: async () => {
            const clean = list.filter(c => c.label.trim());
            if (!clean.length) { msg.textContent = "Add at least one question."; return; }
            const old = Object.fromEntries(rv.columns.map(c => [c.key, c]));
            const cols = clean.map(c => {
              const was = c.orig && old[c.orig];
              const same = was && was.label === c.label.trim() && (was.prompt || "") === (c.prompt || "").trim();
              return { key: same ? was.key : newKey(), label: c.label.trim().slice(0, 80), prompt: (c.prompt || "").trim().slice(0, 400) };
            });
            try { await store.update(rv, { columns: cols }); st.editCols = null; rerender(); }
            catch (_) { msg.textContent = "That didn't save. Try again."; }
          } }, "Save questions"),
          h("button", { class: "btn small", type: "button", onclick: () => { st.editCols = null; rerender(); } }, "Cancel")));
      return wrap;
    }

    async function addFiles(rv, files) {
      if (!files.length || !canWrite()) return;
      st.upBusy = true;
      let added = 0;
      const problems = [];
      for (const [i, file] of files.entries()) {
        st.upMsg = `Reading ${file.name} (${i + 1} of ${files.length})…`; rerender();
        if (file.size > 20 * 1048576) { problems.push(`${file.name} is over 20 MB`); continue; }
        let r;
        try { r = await readDocument(file, deps.vendor, deps.maxChars || 300000); }
        catch (_) { r = { error: "couldn't be read" }; }
        if (r.error && !r.unreadable) { problems.push(`${file.name}: ${r.error}`); continue; }
        try { await store.addDoc(rv, file, r); added++; }
        catch (_) { problems.push(`${file.name} didn't upload`); }
      }
      st.upBusy = false;
      st.upMsg = (added ? `Added ${added} document${added === 1 ? "" : "s"}.` : "") + (problems.length ? ` ${problems.join("; ")}.` : "");
      rerender();
    }

    async function addSamples(rv) {
      st.upBusy = true; st.upMsg = "Adding sample contracts…"; rerender();
      let n = 0;
      for (const s of deps.sampleDocs) {
        try { await store.addDoc(rv, { name: s.name, size: s.text.length, type: "text/plain" }, { body: s.text, chars: s.text.length, truncated: false }); n++; } catch (_) {}
      }
      st.upBusy = false; st.upMsg = n ? `Added ${n} sample contracts (fictional parties).` : "The samples didn't save. Try again."; rerender();
    }

    function exportCsv(rv, docs, cells) {
      const cols = rv.columns;
      const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, "\"\"")}"`;
      const head = ["Document", ...cols.flatMap(c => [c.label, c.label + " (quote)", c.label + " (where)", c.label + " (quote check)", c.label + " (checked by lawyer)"])];
      const rows = docs.map(d => [d.name, ...cols.flatMap(c => {
        const x = cells[d.id] && cells[d.id][c.key];
        if (!x) return ["", "", "", "", ""];
        return [x.answer, x.quote, x.location, x.quoteFound === true ? "Found" : x.quoteFound === false ? "NOT FOUND" : "", x.verifiedAt ? "Yes" : "No"];
      })]);
      const csv = "\ufeff" + [head, ...rows].map(r => r.map(esc).join(",")).join("\r\n");
      const name = rv.title.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "review";
      deps.offerDownload(`${name}.csv`, new Blob([csv], { type: "text/csv;charset=utf-8" }), (t) => deps.setStatus(t));
    }

    return { render, signature, open, presets: PRESETS };
  };
  window.TPReviews.buildPrompt = buildPrompt;
  window.TPReviews.checkQuote = checkQuote;
  window.TPReviews.toCells = toCells;
})();
