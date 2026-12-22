// Firm playbooks used to brief the AI first draft.
// These are starting points: replace each brief with the firm's own clause positions.
const PLAYBOOKS = {
  player: { label: "Player or agent contract",
    brief: "parties and capacity; term and renewal options; remuneration, bonuses and image-rights split; obligations of each party; compliance with the FIFA Regulations on the Status and Transfer of Players and the FIFA Football Agent Regulations [VERIFY]; termination for just cause; disciplinary and code-of-conduct terms; confidentiality; dispute resolution (forum, seat and rules to confirm)." },
  sponsorship: { label: "Sponsorship or image-rights deal",
    brief: "rights granted and territory; exclusivity and category; deliverables and approvals; fees and payment schedule; morality clause; trade mark and image licence with brand guidelines; ambush and clash protections; term, renewal and termination; personal data shared under the Nigeria Data Protection Act 2023 [VERIFY]; dispute resolution." },
  nda: { label: "Non-disclosure agreement",
    brief: "mutual or one-way; definition of confidential information and exclusions; permitted purpose and recipients; standard of care; return or destruction; duration of obligations; no licence; remedies including injunctive relief; personal data under the Nigeria Data Protection Act 2023 [VERIFY]; governing law and dispute resolution." },
  founders: { label: "Founders or shareholders agreement",
    brief: "shareholdings and capitalisation; vesting and leaver provisions; board composition and reserved matters; transfer restrictions, pre-emption, tag and drag; assignment of IP to the company; restrictive covenants within enforceable limits; deadlock; consistency with the Companies and Allied Matters Act 2020 and the articles [VERIFY]; dispute resolution." },
  ip: { label: "IP assignment",
    brief: "assignor, assignee and consideration; schedule of works and rights; present assignment of future rights; moral rights; warranties of originality and non-infringement; further assurance; formalities under the Copyright Act 2022 [VERIFY]; governing law." },
  saas: { label: "SaaS or platform terms",
    brief: "service description and service levels; subscription, fees and renewal; acceptable use; ownership of customer data and processing terms under the Nigeria Data Protection Act 2023 [VERIFY]; security; intellectual property; warranties and liability cap; suspension and termination; dispute resolution." },
  ndpa: { label: "Data protection review", memo: true,
    brief: "what personal data is processed and why; lawful basis; controller or processor status; registration, audit and filing obligations under the Nigeria Data Protection Act 2023 [VERIFY]; cross-border transfers; data subject rights handling; breach response; gaps and prioritised actions." },
  consulting: { label: "Consultancy or services agreement",
    brief: "parties and capacity; services and deliverables; fees, invoicing and payment terms; expenses; term and termination on notice; independent contractor status (not employment); ownership of work product and IP licence back; confidentiality; personal data under the Nigeria Data Protection Act 2023 [VERIFY]; limitation of liability; non-solicitation within enforceable limits [VERIFY]; governing law and dispute resolution." },
  terms: { label: "Website or app terms of use",
    brief: "who the operator is and how to contact them; acceptance of the terms; eligibility and accounts; acceptable use; user content licence and takedown (if users post content); payments and refunds (if users pay) with consumer protection under the Federal Competition and Consumer Protection Act 2018 [VERIFY]; intellectual property; disclaimers and limitation of liability; link to the privacy notice; changes to the terms; governing law and dispute resolution." },
  privacy: { label: "Privacy notice",
    brief: "who the controller is and how to contact them (and the data protection officer if any); what personal data is collected and from whom; purposes and lawful basis for each (Nigeria Data Protection Act 2023 s.25 [VERIFY]); recipients and processors; transfers outside Nigeria and their basis (ss.41-43 [VERIFY]); retention; data subject rights and how to exercise them; complaints to the Nigeria Data Protection Commission; cookies; children; changes to the notice; date." },
  cookies: { label: "Cookie policy",
    brief: "who operates the site and how to contact them; what cookies and similar technologies are used, grouped as strictly necessary, preferences, analytics and marketing, with the provider and purpose of each (from the client's list; mark any unknown provider [VERIFY]); how long each lasts; which need the visitor's consent before they are set and how consent is given and withdrawn under the Nigeria Data Protection Act 2023 and the GAID 2025 [VERIFY]; third-party cookies and any transfer outside Nigeria; how to change browser settings; link to the privacy notice; changes to the policy; date." },
  refunds: { label: "Refund and returns policy",
    brief: "who the seller is and how to contact them; what the policy covers (goods, services or digital products); the time limit and condition for returns; faulty, damaged or wrong items and the customer's statutory rights, which the policy must not exclude, under the Federal Competition and Consumer Protection Act 2018 [VERIFY]; change-of-mind returns if offered; items that cannot be returned; how to start a return; who pays return delivery; how and when refunds are paid; cancelling services or subscriptions; disputes and complaints; date." },
  aup: { label: "Acceptable use policy",
    brief: "who operates the platform; who the policy applies to; prohibited content and conduct (unlawful, infringing, abusive, fraudulent or harmful material; spam; malware, hacking and scraping; impersonation; misuse of others' personal data); rules specific to what users can do on the platform; reporting abuse; the operator's right to remove content and suspend or close accounts, with the approach the client chose; cooperation with authorities where the law requires, including under the Cybercrimes (Prohibition, Prevention, etc.) Act 2015 as amended [VERIFY]; link to the terms of use and privacy notice; changes; date." },
  opinion: { label: "Written legal opinion", opinion: true,
    brief: "a formal written legal opinion addressed to the client only: heading and date; the question or questions, restated precisely; the facts and assumptions relied on, each assumption stated; the documents reviewed (if none, say so); the law applied, which is Nigerian law and, where relevant, the rules of sports bodies (FIFA, CAF, the Nigeria Football Federation, CAS procedure); the analysis issue by issue, citing each statute, regulation, rule and case with its section or article and marking every one [VERIFY] until the lawyer has checked it in a primary source; a conclusion that answers each question directly; qualifications (facts not verified, law as at the date of the opinion, no opinion on any foreign law, and anything else that limits the answer); a reliance paragraph saying the opinion is for the addressee only and may not be relied on by anyone else without the firm's written agreement. Where the instructions do not give a fact the answer depends on, say so and give the answer for each likely case." },
  other: { label: "Other legal matter", open: true,
    brief: "work out from the client's instructions what they need. If they ask for a specific document, draft it. Otherwise write a short advisory memo setting out the legal issues, the questions to put to the client, the information still missing, and the options. Say clearly if the matter may fall outside the firm's practice areas (sport, entertainment, technology, commercial transactions, data protection, dispute resolution)." }
};

const SYSTEM = "You prepare FIRST DRAFTS for Three Pillars Legal, a law firm in Lagos, Nigeria. A qualified Nigerian legal practitioner reviews, verifies and signs off every word before it reaches the client, so write for that reviewer. Never invent facts, names, amounts or dates. Never cite case law.";

function draftPrompt(matter, clientMessages) {
  const pb = PLAYBOOKS[matter.type] || { label: "document", brief: "" };
  const lines = [
    pb.open ? "Task: the client's matter doesn't fit the firm's standard categories. First, " + pb.brief
      : pb.opinion ? "Task: draft a written legal opinion."
      : "Task: draft " + (pb.memo ? "a short advisory memo on a " + pb.label.toLowerCase() : "a " + pb.label.toLowerCase()) + ".",
    pb.open ? "No firm playbook applies, so keep to what the instructions support." : "Firm playbook points to cover: " + pb.brief,
    "",
    "Client instructions:",
    "- Client: " + matter.client_name + (matter.organisation ? " (" + matter.organisation + [matter.org_jurisdiction && "registered in " + matter.org_jurisdiction, matter.org_reg_no && "registration number " + matter.org_reg_no].filter(Boolean).map(s => ", " + s).join("") + ")" : ""),
    "- Other parties: " + ((matter.parties && matter.parties.length) ? matter.parties.join(", ") : "not named"),
    "- What the client needs: " + (matter.summary || "not given")
  ];
  if (clientMessages.length) lines.push("- Further points from the client's messages: " + clientMessages.map(m => m.body.replace(/\s+/g, " ").slice(0, 400)).join(" | "));
  const sens = matter.consents && matter.consents.sensitive;
  if (sens && sens.withdrawnAt) lines.push("- The client has withdrawn consent to use sensitive personal information. Do not include any.");
  lines.push("", "Rules:",
    "1. Governing law is Nigerian law unless the instructions say otherwise.",
    "2. Put every fact you do not have in [SQUARE BRACKETS] for the lawyer to complete.",
    "3. Do not cite any case law.",
    "4. Wherever you mention a statute, regulation or rule, write [VERIFY] straight after it.",
    "5. Plain English. Numbered clauses. No preamble about yourself.",
    "6. Finish with a section headed NOTES FOR REVIEWING LAWYER listing your assumptions, the gaps, and every point to verify.",
    "Return plain text only, with no markdown symbols.");
  return { label: pb.label, prompt: lines.join("\n") };
}

module.exports = { PLAYBOOKS, SYSTEM, draftPrompt };
