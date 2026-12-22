/* Three Pillars Legal: client due diligence ("know your client").
   Rules of Professional Conduct 2023, Chapter 2: identify the client, screen against sanctions
   lists, consider politically exposed persons, assess the risk of each matter, and get the
   source of funds where the risk is high. Records are kept for at least five years.
   Flow: conflict check cleared -> client confirms identity (once; re-confirmed after
   KYC_VALID_MONTHS) -> firm checks and rates the matter -> high risk: client declares source of
   funds -> a partner approves -> engagement letter and quote can be sent.
   Storage is supplied by an adapter (deps.store) so the same screens run in the preview and
   in the live portal. */
(function () {
  "use strict";
  const KYC_VALID_MONTHS = 12;   // firm policy: ask clients to re-confirm after this long
  const ID_TYPES = ["International passport", "Driver's licence", "National ID (NIN slip or card)", "Permanent voter's card"];
  const FILE_KINDS = {
    id: "Photo ID",
    address: "Proof of address",
    cac: "CAC documents",
    signatory_id: "ID of the person instructing us",
    owner_id: "ID of a beneficial owner",
    sof: "Source of funds evidence"
  };
  const ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
  const MAX_MB = 10;
  const SANCTIONS = [
    { label: "UN Security Council Consolidated List", url: "https://www.un.org/sc/suborg/en/sanctions/un-sc-consolidated-list.html" },
    { label: "Nigeria Sanctions List (NIGSAC)", url: "https://nigsac.gov.ng/Sanctions" }
  ];
  const RISK_FACTORS = [
    "Client, director or owner is a politically exposed person, or closely connected to one",
    "Ownership is unclear, layered or runs through other countries",
    "Large, unusual or cash payments, or payment from an unknown third party",
    "Funds out of line with the client's occupation or business",
    "Higher-risk country involved",
    "Transaction that moves money or assets (acquisition, transfer, investment)"
  ];

  window.TPKyc = function createKyc(deps) {
    const { h, hint, fmt, store } = deps;
    const ui = { form: null, msg: "", busy: false, firm: {}, sof: {} };
    // Append children, skipping empty slots (native append would print "null").
    const put = (el, ...kids) => { el.append(...kids.filter(k => k != null && k !== false && k !== "")); return el; };
    const canWrite = () => !!deps.canWrite();
    const now = () => new Date().toISOString();

    /* ---------- State ---------- */
    function validUntil(rec) {
      if (!rec || !rec.approvedAt) return null;
      const d = new Date(rec.approvedAt); d.setMonth(d.getMonth() + KYC_VALID_MONTHS); return d.toISOString();
    }
    // none | draft | submitted | returned | approved | expired
    function stateOf(rec) {
      if (!rec || !rec.status) return "none";
      if (rec.status === "approved") return Date.parse(validUntil(rec)) < Date.now() ? "expired" : "approved";
      return rec.status;
    }
    const needsClient = (s) => ["none", "draft", "returned", "expired"].includes(s);
    const sofNeeded = (m) => !!(m.sof && m.sof.requestedAt && !m.sof.approvedAt && (!m.sof.submittedAt || m.sof.returnedAt));
    // Can the engagement letter go out?
    function gate(m) {
      const rec = store.kyc(m.email), s = stateOf(rec);
      if (s !== "approved") return { ok: false, reason: s === "submitted" ? "The client's identity details are waiting for your review." : s === "expired" ? "The client's identity check has expired and must be re-confirmed." : "The client hasn't completed the identity check yet." };
      if (!m.risk || !m.risk.approvedAt) return { ok: false, reason: "A partner must approve the risk assessment for this matter." };
      if (m.risk.rating === "high" && !(m.sof && m.sof.approvedAt)) return { ok: false, reason: "High-risk matter: the client's source of funds must be reviewed and approved." };
      return { ok: true };
    }
    function queueTag(m) {
      if (m.stage !== "quote") return null;
      const s = stateOf(store.kyc(m.email));
      const funds = m.sof && m.sof.submittedAt && !m.sof.approvedAt && !m.sof.returnedAt;
      if (s === "submitted") return funds ? "ID and funds to review" : "ID to review";
      if (funds) return "Funds to review";
      if (s === "approved" && !(m.risk && m.risk.approvedAt)) return "Risk to approve";
      return null;
    }

    /* ---------- Client: home actions ---------- */
    function clientActions(email, ms, open) {
      const out = [];
      const s = stateOf(store.kyc(email));
      const waiting = ms.filter(m => m.stage === "quote");
      if (waiting.length && needsClient(s)) out.push({ icon: "ID", title: s === "returned" ? "Please update your identity details" : s === "expired" ? "Please re-confirm your identity details" : "Confirm your identity", sub: s === "returned" ? "Your lawyer asked for a change" : "Needed before we can send your engagement letter · about 5 minutes", label: s === "draft" ? "Continue" : "Start", go: () => open("kyc") });
      for (const m of ms) if (m.stage === "quote" && sofNeeded(m)) out.push({ icon: "₦", title: "Tell us where the funds come from", sub: `${m.ref} · ${m.sof.returnedAt ? "your lawyer asked for more detail" : "needed before we can send your engagement letter"}`, label: "Open", go: () => open(m.id) });
      return out;
    }

    // One-line status for the client's matter list while a matter waits at "quote".
    function clientStatusText(m, email) {
      const s = stateOf(store.kyc(email));
      if (needsClient(s)) return "Checks complete. Please confirm your identity so we can send your engagement letter.";
      if (sofNeeded(m)) return "Please tell us where the funds for this matter come from.";
      if (s === "submitted" || (m.sof && m.sof.submittedAt && !m.sof.approvedAt)) return "Thank you. We're reviewing your details.";
      return "Checks complete. Your quote is being prepared.";
    }

    /* ---------- Client: the identity form ---------- */
    function startForm(email, who) {
      const rec = store.kyc(email) || {};
      const d = rec.details || {};
      ui.form = {
        type: rec.type || (who.organisation ? "organisation" : "individual"),
        fullName: d.fullName || (who.name && !who.name.includes("@") ? who.name : ""), dob: d.dob || "", nationality: d.nationality || "Nigerian",
        address: d.address || "", occupation: d.occupation || "", employer: d.employer || "", idType: d.idType || ID_TYPES[0],
        orgName: d.orgName || who.organisation || "", rcNumber: d.rcNumber || who.orgRegNo || "", jurisdiction: d.jurisdiction || who.orgJurisdiction || "", regAddress: d.regAddress || "", business: d.business || "",
        signatoryName: d.signatoryName || (who.name && !who.name.includes("@") && who.name !== who.organisation && !(who.organisation || "").startsWith(who.name) ? who.name : ""), signatoryRole: d.signatoryRole || "", directors: d.directors || "",
        owners: Array.isArray(d.owners) && d.owners.length ? d.owners.map(o => ({ ...o })) : [{ name: "", nationality: "", percent: "" }],
        pep: d.pep || "", pepDetails: d.pepDetails || "", declare: false
      };
      ui.msg = "";
    }
    function clientForm(email, who, onClose) {
      if (!ui.form) startForm(email, who);
      const f = ui.form, rec = store.kyc(email) || {}, files = rec.files || [];
      const s = stateOf(rec);
      const rerender = () => deps.rerenderClient();
      const bind = (el, k) => { el.value = f[k] == null ? "" : f[k]; el.addEventListener("input", () => { f[k] = el.value; }); el.addEventListener("change", () => { f[k] = el.value; }); return el; };
      const fld = (id, label, el, extra) => h("div", { class: "field" + (extra || "") }, h("label", { for: id, text: label }), el);
      const wrap = h("div", { class: "narrow stack-lg" });
      put(wrap, h("div", null, h("button", { class: "back", type: "button", onclick: onClose }, "← Back"),
        h("div", { class: "stack" }, h("div", { class: "eyebrow", text: "Identity check" }), h("h1", { class: "h-display", text: "Confirm who you are" }),
          h("p", { class: "lede", text: "Like every Nigerian law firm, we must identify our clients before we act for them. This takes about five minutes and you only do it once." }))));
      if (s === "returned" && rec.returnReason) put(wrap, h("div", { class: "callout warn" }, h("strong", { text: "Your lawyer asked for a change: " }), rec.returnReason));
      if (s === "expired") put(wrap, h("div", { class: "callout warn", text: `It's been more than ${KYC_VALID_MONTHS} months since you confirmed your details. Please check they're still correct and submit again.` }));

      const card = h("div", { class: "card card-pad stack" });
      // who is the client
      const typeRow = h("fieldset", { class: "choice-grid", style: "border:0;padding:0;margin:0" }, h("legend", { class: "label", style: "margin-bottom:8px", text: "Who is our client?" }),
        ...[["individual", "Me, personally", "You are instructing us for yourself"], ["organisation", "An organisation", "A company, club, academy or other body"]].map(([v, b, sub]) => {
          const r = h("input", { type: "radio", name: "kyc-type", value: v, checked: f.type === v });
          r.addEventListener("change", () => { f.type = v; rerender(); });
          return h("label", { class: "choice" }, r, h("div", null, h("b", { text: b }), h("span", { text: sub })));
        }));
      put(card, typeRow);
      if (f.type === "individual") {
        put(card, h("div", { class: "grid2" },
          fld("k-name", "Full name, as on your ID", bind(h("input", { type: "text", id: "k-name", autocomplete: "name" }), "fullName"), " wide"),
          fld("k-dob", "Date of birth", bind(h("input", { type: "date", id: "k-dob", autocomplete: "bday" }), "dob")),
          fld("k-nat", "Nationality", bind(h("input", { type: "text", id: "k-nat" }), "nationality")),
          fld("k-addr", "Home address", bind(h("textarea", { id: "k-addr", rows: "2", autocomplete: "street-address" }), "address"), " wide"),
          fld("k-occ", "Occupation", bind(h("input", { type: "text", id: "k-occ", placeholder: "For example: professional footballer" }), "occupation")),
          fld("k-emp", "Employer or club (if any)", bind(h("input", { type: "text", id: "k-emp" }), "employer"))));
      } else {
        const owners = h("div", { class: "stack" }, h("span", { class: "label", text: "Beneficial owners" }),
          hint("Everyone who owns or controls 5% or more of the shares or voting rights, directly or through other companies. If nobody does, write \"None\" in the first name box."));
        f.owners.forEach((o, i) => {
          const n = h("input", { type: "text", "aria-label": `Owner ${i + 1} full name`, placeholder: "Full name" }); n.value = o.name; n.addEventListener("input", () => { o.name = n.value; });
          const c = h("input", { type: "text", "aria-label": `Owner ${i + 1} nationality`, placeholder: "Nationality" }); c.value = o.nationality; c.addEventListener("input", () => { o.nationality = c.value; });
          const p = h("input", { type: "number", min: "0", max: "100", step: "any", "aria-label": `Owner ${i + 1} percentage`, placeholder: "%" }); p.value = o.percent; p.addEventListener("input", () => { o.percent = p.value; });
          put(owners, h("div", { class: "kyc-owner" }, n, c, p, f.owners.length > 1 ? h("button", { class: "btn small", type: "button", onclick: () => { f.owners.splice(i, 1); rerender(); } }, "Remove") : h("span")));
        });
        put(owners, h("div", null, h("button", { class: "btn small", type: "button", disabled: f.owners.length >= 12, onclick: () => { f.owners.push({ name: "", nationality: "", percent: "" }); rerender(); } }, "Add an owner")));
        put(card, h("div", { class: "grid2" },
          fld("k-org", "Registered name", bind(h("input", { type: "text", id: "k-org", autocomplete: "organization" }), "orgName"), " wide"),
          fld("k-rc", "RC or registration number", bind(h("input", { type: "text", id: "k-rc" }), "rcNumber")),
          fld("k-jur", "Country of registration", bind(h("input", { type: "text", id: "k-jur", autocomplete: "country-name" }), "jurisdiction")),
          fld("k-bus", "Nature of business", bind(h("input", { type: "text", id: "k-bus", placeholder: "For example: football club" }), "business"), " wide"),
          fld("k-reg", "Registered address", bind(h("textarea", { id: "k-reg", rows: "2" }), "regAddress"), " wide"),
          fld("k-sig", "Your full name", bind(h("input", { type: "text", id: "k-sig", autocomplete: "name" }), "signatoryName")),
          fld("k-role", "Your role", bind(h("input", { type: "text", id: "k-role", placeholder: "For example: Director" }), "signatoryRole")),
          fld("k-dir", "Directors (one per line)", bind(h("textarea", { id: "k-dir", rows: "3" }), "directors"), " wide")), owners);
      }
      // PEP
      const pepQ = f.type === "individual"
        ? "Do you hold, or have you held in the last 12 months, a prominent public position (for example minister, legislator, governor, senior judge, senior military officer, head of a state-owned company), or are you a close family member or associate of someone who does?"
        : "Does any director, owner or the person instructing us hold, or have they held in the last 12 months, a prominent public position, or are they a close family member or associate of someone who does?";
      const pepBox = h("fieldset", { style: "border:0;padding:0;margin:0", class: "stack" }, h("legend", { class: "label", style: "margin-bottom:6px", text: "Politically exposed persons" }), h("p", { class: "hint", style: "margin:0", text: pepQ }),
        h("div", { class: "row-flex" }, ...[["no", "No"], ["yes", "Yes"]].map(([v, t]) => { const r = h("input", { type: "radio", name: "kyc-pep", value: v, checked: f.pep === v }); r.addEventListener("change", () => { f.pep = v; rerender(); }); return h("label", { class: "method" }, r, t); })));
      if (f.pep === "yes") put(pepBox, h("div", { class: "field" }, h("label", { for: "k-pepd", text: "Who, and what position?" }), bind(h("textarea", { id: "k-pepd", rows: "2" }), "pepDetails")), hint("This doesn't stop us acting for you. It means we take a few extra steps, as the rules require."));
      put(card, pepBox);

      // Documents
      const want = f.type === "individual" ? ["id", "address"] : ["cac", "signatory_id", "owner_id"];
      const docs = h("div", { class: "stack" }, h("span", { class: "label", text: "Documents" }));
      if (f.type === "individual") {
        const idt = h("select", { id: "k-idt" }, ...ID_TYPES.map(t => h("option", { value: t, text: t })));
        put(docs, h("div", { class: "field" }, h("label", { for: "k-idt", text: "Type of photo ID" }), bind(idt, "idType")));
      }
      const notes = { id: "A clear photo or scan of the ID, showing your photo and details.", address: "A utility bill or bank statement from the last three months.", cac: "Certificate of incorporation and a current CAC status report (or equivalent).", signatory_id: "Photo ID of the person filling in this form.", owner_id: "Photo ID for each beneficial owner listed above." };
      for (const k of want) put(docs, fileSlot(email, k, files.filter(x => x.kind === k), notes[k], () => rerender()));
      put(card, docs);

      // Why and how we keep it
      put(card, h("details", null, h("summary", { class: "hint", style: "cursor:pointer", text: "Why we ask, and how we look after it" }),
        h("ul", { class: "notice-points", style: "margin-top:8px" },
          h("li", { text: "The Rules of Professional Conduct for Legal Practitioners 2023 require lawyers to identify their clients and check them against sanctions lists before acting." }),
          h("li", { text: "Only the firm's lawyers can see these details and documents. They are stored privately and never shared, except where the law requires it." }),
          h("li", { text: "We keep them for at least five years, as the rules require, and then delete them." }),
          h("li", { text: "You can ask to see or correct what we hold from \"Your data\"." }))));

      // Declaration and submit
      const dec = h("input", { type: "checkbox", id: "k-dec", checked: f.declare }); dec.addEventListener("change", () => { f.declare = dec.checked; });
      put(card, h("label", { class: "check", for: "k-dec" }, dec, h("span", null, "The information I've given is true and complete. I'll tell Three Pillars Legal if it changes.")));
      const msg = h("div", { class: "formmsg err", role: "alert", text: ui.msg });
      put(card, msg, h("div", { class: "actions" },
        h("button", { class: "btn primary", type: "button", disabled: ui.busy || !canWrite(), onclick: async () => {
          const problem = validate(f, files);
          if (problem) { ui.msg = problem; rerender(); return; }
          ui.busy = true; ui.msg = ""; rerender();
          try { await store.submitKyc(email, f.type, clean(f)); ui.form = null; ui.busy = false; deps.setClientNote("Thank you. Your details are with your lawyer for review."); onClose(); }
          catch (_) { ui.busy = false; ui.msg = "That didn't send. Check your connection and try again."; rerender(); }
        } }, ui.busy ? "Sending…" : "Submit for review"),
        h("button", { class: "btn", type: "button", disabled: ui.busy || !canWrite(), onclick: async () => {
          try { await store.saveKycDraft(email, f.type, clean(f)); ui.msg = ""; deps.setClientNote("Saved. You can finish later from your overview."); ui.form = null; onClose(); }
          catch (_) { ui.msg = "That didn't save. Try again."; rerender(); }
        } }, "Save and finish later")));
      put(wrap, card);
      return wrap;
    }
    function clean(f) {
      const t = (v, n) => String(v || "").trim().slice(0, n || 200);
      if (f.type === "individual") return { fullName: t(f.fullName, 160), dob: t(f.dob, 10), nationality: t(f.nationality, 80), address: t(f.address, 400), occupation: t(f.occupation, 120), employer: t(f.employer, 160), idType: t(f.idType, 60), pep: f.pep, pepDetails: f.pep === "yes" ? t(f.pepDetails, 600) : "" };
      return { orgName: t(f.orgName, 200), rcNumber: t(f.rcNumber, 40), jurisdiction: t(f.jurisdiction, 80), regAddress: t(f.regAddress, 400), business: t(f.business, 160), signatoryName: t(f.signatoryName, 160), signatoryRole: t(f.signatoryRole, 80), directors: t(f.directors, 1200),
        owners: f.owners.map(o => ({ name: t(o.name, 160), nationality: t(o.nationality, 80), percent: t(o.percent, 6) })).filter(o => o.name), pep: f.pep, pepDetails: f.pep === "yes" ? t(f.pepDetails, 600) : "" };
    }
    function validate(f, files) {
      const has = (k) => files.some(x => x.kind === k);
      if (f.type === "individual") {
        if (!f.fullName.trim()) return "Enter your full name as it appears on your ID.";
        if (!f.dob) return "Enter your date of birth.";
        if (!f.address.trim()) return "Enter your home address.";
        if (!f.occupation.trim()) return "Enter your occupation.";
        if (!has("id")) return "Upload your photo ID.";
        if (!has("address")) return "Upload your proof of address.";
      } else {
        if (!f.orgName.trim()) return "Enter the organisation's registered name.";
        if (!f.rcNumber.trim()) return "Enter the RC or registration number.";
        if (!(f.jurisdiction || "").trim()) return "Enter the country where the organisation is registered.";
        if (!f.regAddress.trim()) return "Enter the registered address.";
        if (!f.signatoryName.trim() || !f.signatoryRole.trim()) return "Enter your name and role.";
        if (!f.owners.some(o => o.name.trim())) return "List the beneficial owners, or write \"None\".";
        if (!has("cac")) return "Upload the CAC documents.";
        if (!has("signatory_id")) return "Upload your photo ID.";
        const real = f.owners.filter(o => o.name.trim() && !/^none$/i.test(o.name.trim())).length;
        if (real && files.filter(x => x.kind === "owner_id").length < real) return `Upload photo ID for each beneficial owner (${real} listed).`;
      }
      if (!f.pep) return "Answer the question about public positions.";
      if (f.pep === "yes" && !f.pepDetails.trim()) return "Tell us who holds the public position, and what it is.";
      if (!f.declare) return "Tick the declaration to confirm your details are correct.";
      return "";
    }
    function fileSlot(email, kind, list, note, rerender, matter) {
      const input = h("input", { type: "file", accept: ACCEPT, style: "display:none", multiple: kind === "owner_id" || kind === "sof" });
      const msg = h("span", { class: "hint", role: "status" });
      input.addEventListener("change", async () => {
        for (const file of [...input.files]) {
          if (!/^(application\/pdf|image\/(jpeg|png))$/.test(file.type)) { msg.textContent = "Please upload a PDF, JPG or PNG."; continue; }
          if (file.size > MAX_MB * 1048576) { msg.textContent = `That file is over ${MAX_MB} MB.`; continue; }
          msg.textContent = "Uploading…";
          try { await (matter ? store.uploadSofFile(matter, file) : store.uploadKycFile(email, kind, file)); msg.textContent = ""; }
          catch (_) { msg.textContent = "The upload didn't complete. Try again."; }
        }
        input.value = ""; rerender();
      });
      return h("div", { class: "kyc-file" },
        h("div", null, h("div", { style: "font-weight:600;font-size:13.5px", text: FILE_KINDS[kind] }), hint(note)),
        list.length ? h("ul", { class: "files" }, ...list.map(x => h("li", null, h("span", { class: "ftype", text: /pdf/.test(x.type) ? "PDF" : "IMG" }),
          h("div", { class: "spread" }, h("a", { href: "#", text: x.name, onclick: (e) => { e.preventDefault(); store.openFile(x); } }),
            canWrite() ? h("button", { class: "btn ghost small", type: "button", onclick: async () => { try { await (matter ? store.removeSofFile(matter, x) : store.removeKycFile(email, x)); } catch (_) {} rerender(); } }, "Remove") : null)))) : null,
        h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", disabled: !canWrite(), onclick: () => input.click() }, list.length && kind !== "owner_id" && kind !== "sof" ? "Replace or add" : "Upload"), msg), input);
    }

    /* ---------- Client: matter page card (stage "quote") ---------- */
    function clientMatterCard(m, email, openForm) {
      const s = stateOf(store.kyc(email));
      const card = h("div", { class: "card card-pad stack" }, h("h2", { class: "h-section", text: "Before your engagement letter" }));
      if (needsClient(s)) {
        put(card, h("p", { class: "lede", style: "font-size:18px", text: "Your conflict check is complete. Before we send your engagement letter, we need to confirm your identity. It takes about five minutes." }),
          h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", onclick: openForm }, s === "draft" ? "Continue identity check" : s === "returned" ? "Update your details" : "Start identity check")));
        return card;
      }
      if (sofNeeded(m)) { put(card, sofForm(m)); return card; }
      const sofWait = m.sof && m.sof.submittedAt && !m.sof.approvedAt;
      const txt = s === "submitted" && sofWait ? "Thank you. Your lawyer is reviewing your identity details and the source of funds information. Your engagement letter and fixed-fee quote follow once that's done."
        : s === "submitted" ? "Thank you. Your lawyer is reviewing your identity details. Your engagement letter and fixed-fee quote follow once that's done."
        : sofWait ? "Thank you. Your lawyer is reviewing the source of funds information. Your engagement letter follows once that's done."
        : "Your identity is confirmed. Your lawyer is preparing your engagement letter and fixed-fee quote.";
      put(card, h("p", { class: "lede", style: "font-size:18px", text: txt }));
      return card;
    }
    function sofForm(m) {
      const st = ui.sof[m.id] || (ui.sof[m.id] = { text: (m.sof && m.sof.text) || "", declare: false, msg: "", busy: false });
      const ta = h("textarea", { id: "sof-" + m.id, rows: "4", placeholder: "For example: the transfer fee will be paid from the club's sponsorship income for the 2026 season, held in its account with [bank]." });
      ta.value = st.text; ta.addEventListener("input", () => { st.text = ta.value; });
      const dec = h("input", { type: "checkbox", id: "sofd-" + m.id, checked: st.declare }); dec.addEventListener("change", () => { st.declare = dec.checked; });
      const files = (m.sof && m.sof.files) || [];
      return h("div", { class: "stack" },
        h("p", { class: "lede", style: "font-size:18px", text: "Because of the kind of work involved, the rules ask us to understand where the money for this matter comes from." }),
        m.sof.returnedAt && m.sof.returnReason ? h("div", { class: "callout warn" }, h("strong", { text: "Your lawyer asked for more: " }), m.sof.returnReason) : null,
        h("div", { class: "field" }, h("label", { for: "sof-" + m.id, text: "Where do the funds come from?" }), ta),
        fileSlot(m.email, "sof", files, "A bank statement, contract or other document that supports what you've said. Your lawyer may also ask for a sworn declaration.", () => deps.rerenderClient(), m),
        h("label", { class: "check", for: "sofd-" + m.id }, dec, h("span", { text: "This is true and complete to the best of my knowledge." })),
        h("div", { class: "formmsg err", role: "alert", text: st.msg }),
        h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", disabled: st.busy || !canWrite(), onclick: async () => {
          if (st.text.trim().length < 20) { st.msg = "Please describe where the funds come from."; deps.rerenderClient(); return; }
          if (!st.declare) { st.msg = "Tick the declaration to confirm."; deps.rerenderClient(); return; }
          st.busy = true; st.msg = ""; deps.rerenderClient();
          try { await store.submitSof(m, st.text.trim().slice(0, 3000)); delete ui.sof[m.id]; }
          catch (_) { st.busy = false; st.msg = "That didn't send. Try again."; }
          deps.rerenderClient();
        } }, st.busy ? "Sending…" : "Send to your lawyer")));
    }

    /* ---------- Firm: due diligence section ---------- */
    function firmSection(m) {
      const sec = h("div", { class: "sec" });
      const rec = store.kyc(m.email), s = stateOf(rec), rv = (rec && rec.review) || {};
      const head = h("div", { class: "spread" }, h("h2", { class: "h-section", text: "Client due diligence" }),
        h("span", { class: "rt-flag " + (s === "approved" ? "ok" : s === "submitted" ? "warn" : s === "returned" || s === "expired" ? "crit" : "muted"),
          text: { none: "Not started", draft: "Client filling in", submitted: "Submitted " + fmt(rec && rec.submittedAt, false), returned: "Returned to client", approved: "Identity confirmed", expired: "Expired: re-confirm" }[s] }));
      put(sec, head);
      if (m.stage === "intake") { put(sec, hint("Opens once the conflict check is cleared. We ask the client for identity details only after that.")); return sec; }
      if (m.stage === "declined") { put(sec, hint("Not needed. The matter was declined.")); return sec; }
      if (s === "none" || s === "draft") { put(sec, hint(s === "draft" ? "The client has started but not submitted the identity check." : "The client has been asked to confirm their identity in the portal.")); }
      if (s === "returned") put(sec, h("div", { class: "callout warn" }, h("strong", { text: "Returned to the client: " }), rec.returnReason || ""));
      if (rec && rec.details && s !== "none") put(sec, detailsView(rec));
      if (rv.sanctions === "match") { put(sec, h("div", { class: "callout crit" }, h("strong", { text: "Possible sanctions match reported. Do not act or accept any money." }), h("div", { text: "Tell the partner straight away. Under Rule 60(4) of the Rules of Professional Conduct 2023, on a match the Firm must freeze the person's funds and assets at once and without notice to them, report to the NBA Anti-Money Laundering Committee, and file a suspicious transaction report through that Committee for the NFIU." }))); return sec; }

      const ro = !canWrite();
      const after = ["quoted", "drafting", "review", "signed", "delivered"].includes(m.stage);
      const st = ui.firm[m.id] || (ui.firm[m.id] = {
        idChecked: !!rv.idChecked, sanctions: rv.sanctions === "clear", pepConsidered: !!rv.pepConsidered, owners: !!rv.ownersVerified,
        rating: (m.risk && m.risk.rating) || "", reasons: (m.risk && m.risk.reasons) || "", sofOk: !!(m.sof && m.sof.approvedAt), ret: "", retOpen: false, msg: ""
      });
      const isOrg = rec && rec.type === "organisation";
      const pepYes = rec && rec.details && rec.details.pep === "yes";
      const idDone = s === "approved";
      const reviewable = s === "submitted" || idDone;
      const frozen = ro || !reviewable || after || (m.risk && m.risk.approvedAt);

      // Identity checks
      if (!idDone && s === "submitted") {
        const boxes = [
          ["idChecked", "ID and supporting documents checked against the details given"],
          ["sanctions", null],
          ["pepConsidered", pepYes ? "Client declared a politically exposed person: enhanced checks done and noted below" : "Politically exposed person status considered"],
          ...(isOrg ? [["owners", "Beneficial owners (5% or more) identified and their IDs checked"]] : [])
        ];
        const list = h("div", { class: "checks" });
        for (const [k, text] of boxes) {
          const id = `dd-${m.id}-${k}`;
          const cb = h("input", { type: "checkbox", id, checked: !!st[k], disabled: ro });
          cb.addEventListener("change", () => { st[k] = cb.checked; deps.rerenderFirm(); });
          put(list, h("label", { class: "check", for: id }, cb, k === "sanctions"
            ? h("span", null, "Screened against the ", h("a", { href: SANCTIONS[0].url, target: "_blank", rel: "noopener", text: SANCTIONS[0].label }), " and the ", h("a", { href: SANCTIONS[1].url, target: "_blank", rel: "noopener", text: SANCTIONS[1].label }), ", including directors and owners: no match")
            : h("span", { text: text })));
        }
        put(sec, h("span", { class: "label", text: "Identity checks" }), list,
          h("div", { class: "actions" }, h("button", { class: "btn small danger", type: "button", disabled: ro, onclick: async () => { if (!confirmTwice(m.id, "match")) return; try { await store.reviewKyc(m.email, { sanctions: "match", sanctionsAt: now(), by: deps.myId() }); } catch (_) {} deps.rerenderFirm(); } }, pendingMatch[m.id] ? "Confirm: report a possible match" : "Possible sanctions match")));
      } else if (idDone) {
        put(sec, hint(`Identity confirmed ${fmt(rec.approvedAt, false)}${rec.approvedByName ? " by " + rec.approvedByName : ""} · valid until ${fmt(validUntil(rec), false)}.`));
      }

      // Matter risk
      if (reviewable && m.risk && m.risk.approvedAt) {
        put(sec, h("span", { class: "label", text: "Risk for this matter" }),
          h("div", { class: "callout ok", text: `${m.risk.rating[0].toUpperCase() + m.risk.rating.slice(1)} risk · approved ${fmt(m.risk.approvedAt, false)}${m.risk.approvedByName ? " by " + m.risk.approvedByName : ""}${m.risk.reasons ? " · " + m.risk.reasons : ""}` }));
      } else if (reviewable) {
        const rate = h("div", { class: "row-flex", role: "radiogroup", "aria-label": "Risk for this matter" }, ...["low", "medium", "high"].map(v => {
          const r = h("input", { type: "radio", name: "risk-" + m.id, value: v, checked: st.rating === v, disabled: frozen });
          r.addEventListener("change", () => { st.rating = v; deps.rerenderFirm(); });
          return h("label", { class: "method" }, r, v[0].toUpperCase() + v.slice(1));
        }));
        const why = h("textarea", { id: "rr-" + m.id, rows: "2", disabled: frozen, placeholder: "Why this rating? For example: individual athlete, standard contract, fee paid from salary." });
        why.value = st.reasons; why.addEventListener("input", () => { st.reasons = why.value; });
        put(sec, h("span", { class: "label", text: "Risk for this matter" }),
          h("details", null, h("summary", { class: "hint", style: "cursor:pointer", text: "Factors that point to higher risk" }), h("ul", { class: "notice-points", style: "margin-top:6px" }, ...RISK_FACTORS.map(x => h("li", { text: x })))),
          rate, why,
          pepYes && st.rating && st.rating !== "high" ? h("div", { class: "callout warn", text: "The client declared a politically exposed person. The rules call for enhanced due diligence; consider rating this matter high." }) : null);
      }

      // Source of funds (high risk)
      const high = st.rating === "high" || (m.risk && m.risk.rating === "high");
      if (reviewable && high) {
        const sof = m.sof || {};
        const box = h("div", { class: "stack" }, h("span", { class: "label", text: "Source of funds" }));
        if (!sof.requestedAt) put(box, hint("Not requested yet. Save the assessment to ask the client."));
        else if (!sof.submittedAt || sof.returnedAt) put(box, hint(`Requested ${fmt(sof.requestedAt, false)}. Waiting for the client.`));
        else {
          put(box, h("p", { class: "instructions", style: "font-size:16px", text: sof.text || "" }),
            (sof.files || []).length ? h("ul", { class: "files" }, ...(sof.files || []).map(x => h("li", null, h("span", { class: "ftype", text: /pdf/.test(x.type) ? "PDF" : "IMG" }), h("a", { href: "#", text: x.name, onclick: (e) => { e.preventDefault(); store.openFile(x); } })))) : hint("No documents uploaded."));
          if (!sof.approvedAt) {
            const cb = h("input", { type: "checkbox", id: "sofok-" + m.id, checked: st.sofOk, disabled: ro });
            cb.addEventListener("change", () => { st.sofOk = cb.checked; deps.rerenderFirm(); });
            put(box, h("label", { class: "check", for: "sofok-" + m.id }, cb, h("span", { text: "Source of funds reviewed: consistent with what we know of the client, and supported by the evidence (obtain a sworn declaration where needed)" })));
          } else put(box, h("div", { class: "callout ok", text: "Source of funds approved " + fmt(sof.approvedAt, false) }));
        }
        put(sec, box);
      }

      // Actions
      if (reviewable && !(m.risk && m.risk.approvedAt) && !after) {
        const idOk = idDone || (st.idChecked && st.sanctions && st.pepConsidered && (!isOrg || st.owners));
        const sofStage = high ? (m.sof && m.sof.submittedAt && !m.sof.returnedAt ? (st.sofOk ? "ok" : "tick") : "waiting") : "na";
        const canApprove = idOk && !!st.rating && (sofStage === "ok" || sofStage === "na");
        const needWhy = () => { if (st.reasons.trim().length > 3) return false; deps.setStatus("Say briefly why you chose this rating."); const el = document.getElementById("rr-" + m.id); if (el) el.focus(); return true; };
        const note = !idOk ? "Tick every identity check first." : !st.rating ? "Choose a risk rating." : sofStage === "waiting" ? "High risk: save the assessment to ask the client for their source of funds." : sofStage === "tick" ? "Review the source of funds and tick to confirm." : !deps.isOwner() ? "Only a partner can approve." : "";
        const actions = h("div", { class: "actions" },
          h("button", { class: "btn primary", type: "button", disabled: ro || !canApprove || !deps.isOwner(), onclick: async () => {
            if (needWhy()) return;
            try {
              await store.approve(m, { kyc: !idDone ? { idChecked: true, sanctions: "clear", pepConsidered: true, ownersVerified: isOrg ? true : null } : null, risk: { rating: st.rating, reasons: st.reasons.trim().slice(0, 600) }, sof: high });
              delete ui.firm[m.id];
            } catch (e) { deps.setStatus((e && e.message) || "That didn't save. Try again."); }
            deps.rerenderFirm();
          } }, idDone ? "Approve for this matter" : "Approve due diligence"),
          h("button", { class: "btn", type: "button", disabled: ro || !st.rating, onclick: async () => {
            if (needWhy()) return;
            try { await store.saveRisk(m, { rating: st.rating, reasons: st.reasons.trim().slice(0, 600) }, { kyc: !idDone ? { idChecked: st.idChecked, sanctions: st.sanctions ? "clear" : null, pepConsidered: st.pepConsidered, ownersVerified: isOrg ? st.owners : null } : null }); deps.setStatus(high && !(m.sof && m.sof.requestedAt) ? "Saved. The client has been asked for their source of funds." : "Saved."); }
            catch (_) { deps.setStatus("That didn't save. Try again."); }
            deps.rerenderFirm();
          } }, high && !(m.sof && m.sof.requestedAt) ? "Save and ask for source of funds" : "Save assessment"),
          h("button", { class: "btn", type: "button", disabled: ro, onclick: () => { st.retOpen = !st.retOpen; deps.rerenderFirm(); } }, "Return to client"),
          note ? h("span", { class: "hint", text: note }) : null);
        put(sec, actions);
        if (st.retOpen) {
          const rt = h("textarea", { rows: "2", "aria-label": "What should the client change?", placeholder: "Tell the client what to change or add. They'll see this." });
          rt.value = st.ret; rt.addEventListener("input", () => { st.ret = rt.value; });
          const target = high && m.sof && m.sof.submittedAt && !m.sof.returnedAt && idDone ? "sof" : "kyc";
          put(sec, rt, h("div", { class: "actions" }, h("button", { class: "btn small primary", type: "button", onclick: async () => {
            if (st.ret.trim().length < 5) { deps.setStatus("Say what the client needs to change."); return; }
            try { if (target === "sof") await store.returnSof(m, st.ret.trim().slice(0, 600)); else await store.returnKyc(m.email, st.ret.trim().slice(0, 600)); st.retOpen = false; st.ret = ""; }
            catch (_) { deps.setStatus("That didn't save. Try again."); }
            deps.rerenderFirm();
          } }, target === "sof" ? "Send back the source of funds" : "Send back the identity details")));
        }
      }
      return sec;
    }
    const pendingMatch = {};
    function confirmTwice(id, k) {
      if (pendingMatch[id] === k) { delete pendingMatch[id]; return true; }
      pendingMatch[id] = k; deps.rerenderFirm(); setTimeout(() => { if (pendingMatch[id] === k) { delete pendingMatch[id]; deps.rerenderFirm(); } }, 6000);
      return false;
    }
    function detailsView(rec) {
      const d = rec.details || {}, files = rec.files || [];
      const kv = h("dl", { class: "kv" });
      const add = (k, v) => { if (v) put(kv, h("dt", { text: k }), h("dd", { text: v })); };
      if (rec.type === "organisation") {
        add("Organisation", d.orgName); add("RC number", d.rcNumber); add("Country of registration", d.jurisdiction); add("Registered address", d.regAddress); add("Business", d.business);
        add("Instructing", [d.signatoryName, d.signatoryRole].filter(Boolean).join(", ")); add("Directors", (d.directors || "").split("\n").filter(Boolean).join("; "));
        add("Beneficial owners", (d.owners || []).map(o => `${o.name}${o.nationality ? " (" + o.nationality + ")" : ""}${o.percent ? " " + o.percent + "%" : ""}`).join("; "));
      } else {
        add("Full name", d.fullName); add("Date of birth", d.dob); add("Nationality", d.nationality); add("Address", d.address);
        add("Occupation", [d.occupation, d.employer].filter(Boolean).join(", ")); add("ID type", d.idType);
      }
      add("Public position", d.pep === "yes" ? "Yes: " + (d.pepDetails || "") : d.pep === "no" ? "No" : "");
      add("Submitted", fmt(rec.submittedAt));
      return h("div", { class: "stack" }, kv,
        files.length ? h("ul", { class: "files" }, ...files.map(x => h("li", null, h("span", { class: "ftype", text: /pdf/.test(x.type) ? "PDF" : "IMG" }),
          h("div", null, h("a", { href: "#", text: x.name, onclick: (e) => { e.preventDefault(); store.openFile(x); } }), h("div", { class: "hint", text: FILE_KINDS[x.kind] || "" }))))) : null);
    }

    return { gate, queueTag, clientStatusText, clientActions, clientForm, clientMatterCard, firmSection, stateOf, resetForm: () => { ui.form = null; ui.msg = ""; } };
  };
})();
