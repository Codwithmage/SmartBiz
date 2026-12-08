// Quick check that the internet really works (phones often say "online" when it is not).
// Gives up after 2.5 seconds so saving never has to wait long.
export async function hasInternet() {
  if (!navigator.onLine) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/`, {
      method: "HEAD",
      headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
      signal: controller.signal,
      cache: "no-store",
    });
    return true; // any reply means the server can be reached
  } catch (err) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
