import { useEffect, useState } from "react";

const CHECK_EVERY_MS = 10 * 60 * 1000; // look for a new version every 10 minutes
const FIRST_CHECK_MS = 30 * 1000;

// The name of the app file this page is running (it changes with every new version)
function runningBundle() {
  const script = document.querySelector('script[type="module"][src*="/assets/"]');
  return script ? new URL(script.src).pathname : null;
}

// The app file the website is serving right now
async function latestBundle() {
  const response = await fetch(`/?__version=${Date.now()}`, { cache: "no-store" });
  if (!response.ok) return null;
  const html = await response.text();
  const match = html.match(/<script[^>]*type="module"[^>]*src="([^"]*\/assets\/[^"]+)"/);
  return match ? new URL(match[1], window.location.origin).pathname : null;
}

/**
 * Tells the person when a new version of Smart Biz has been published,
 * so they do not keep using an old copy by mistake.
 */
function UpdateBanner() {
  const [updateReady, setUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const current = runningBundle();
    if (!current || !import.meta.env.PROD) return; // only for the live app

    let stopped = false;

    const check = async () => {
      if (stopped || !navigator.onLine || document.visibilityState !== "visible") return;
      try {
        const latest = await latestBundle();
        if (latest && latest !== current) {
          setUpdateReady(true);
          setDismissed(false);
        }
      } catch (err) {
        /* no internet right now: try again later */
      }
    };

    const first = setTimeout(check, FIRST_CHECK_MS);
    const timer = setInterval(check, CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!updateReady || dismissed) return null;

  return (
    <div className="no-print fixed bottom-4 left-1/2 z-[80] w-[92%] max-w-md -translate-x-1/2 rounded-xl border border-blue-200 bg-white p-4 shadow-xl">
      <p className="text-sm font-bold text-gray-900">🔄 A new version of Smart Biz is ready</p>
      <p className="mt-1 text-xs text-gray-600">
        Finish any sale you are making first, then update to get the latest features and fixes.
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
        >
          Update now
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="rounded-lg border px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          Later
        </button>
      </div>
    </div>
  );
}

export default UpdateBanner;
