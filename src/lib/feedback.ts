// In-app feedback / feature-request submission.
//
// Writes to a Supabase `sift_feedback` table (RLS insert-only, so the
// publishable anon key can add feedback but never read the list). A pg_net
// trigger fans each row out to Airtable (the log) and Telegram (an instant
// ping). Sift has no mailing list: the email is only for replying.
//
// Only the feedback text and the required email are ever sent. No file data,
// no rows, no cells: those never leave the browser, by design.
//
// If Supabase env vars aren't set, submit fails loudly (returns ok:false) so
// the UI can tell the user.

const SB_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SB_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export type FeedbackResult = { ok: boolean };

export async function submitFeedback(
  message: string,
  email: string,
  source = "app",
): Promise<FeedbackResult> {
  const msg = message.trim();
  const mail = email.trim();
  if (!msg || !mail) return { ok: false };

  if (!SB_URL || !SB_KEY) return { ok: false };

  try {
    const res = await fetch(`${SB_URL}/rest/v1/sift_feedback`, {
      method: "POST",
      headers: {
        apikey: SB_KEY,
        Authorization: `Bearer ${SB_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        message: msg,
        email: mail,
        source,
        referrer: (typeof document !== "undefined" && document.referrer) || null,
      }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}
