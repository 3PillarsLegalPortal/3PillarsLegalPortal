// Scheduled (see netlify.toml): 08:00 UTC = 09:00 Lagos time, Monday to Friday.
// Sends the day's client reminders. The rules are in public/chase-core.js; the sending is in _chase.js.
import chase from "./_chase.js";

export default async () => {
  try {
    const out = await chase.run({ manual: false });
    console.log(`Client reminders sent: ${out.sent}${out.reason ? " (" + out.reason + ")" : ""}`);
  } catch (e) {
    console.error("Client reminders failed", e && e.message);
  }
};
