// Public settings for the browser. The anon key is designed to be public;
// row-level security in the database is what protects the data.
// Never put the service-role key, Anthropic key or Flutterwave secret key here.
window.TP_CONFIG = {
  supabaseUrl: "https://cmjmdtmtsvwjbqarvbdo.supabase.co",
  supabaseAnonKey: "sb_publishable_5I-OMlxMjIg9a1XYoZKsXw_mV_FEFWm
",
  // Ask the firm (version 2.15): shown to retainer clients only once the inbound channels are live.
  // Leave empty ("") until the email address and WhatsApp number are connected (SETUP-GUIDE section 19).
  askEmail: "",
  askWhatsApp: ""
};
