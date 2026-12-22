// "Send today's reminders" on the firm desk: staff only. Same rules and safeguards as the scheduled run,
// including one message per client per day, so pressing it after the 09:00 run sends nothing twice.
const { json, getCaller } = require("./_lib");
const { run } = require("./_chase");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const caller = await getCaller(event);
  if (!caller || !caller.isStaff) return json(403, { error: "Staff only" });
  try {
    const out = await run({ manual: true, senderId: caller.user.id, byName: caller.profile.full_name || caller.profile.email });
    return json(200, out);
  } catch (e) {
    return json(500, { error: "The reminders didn't send. Try again." });
  }
};
