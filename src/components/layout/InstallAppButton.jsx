import { useEffect, useState } from "react";

const isInstalledApp = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;

/**
 * Shows an "Install app" button when the browser allows installing Smart Biz
 * (Chrome, Edge and Android). On iPhones and iPads it shows short instructions instead.
 * It is hidden once the app is installed.
 */
function InstallAppButton() {
  const [prompt, setPrompt] = useState(window.__smartbizInstallPrompt || null);
  const [installed, setInstalled] = useState(isInstalledApp());
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    const onReady = () => setPrompt(window.__smartbizInstallPrompt || null);
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
    };

    window.addEventListener("smartbiz:install-ready", onReady);
    window.addEventListener("smartbiz:installed", onInstalled);
    onReady(); // the offer may have arrived before this button appeared

    return () => {
      window.removeEventListener("smartbiz:install-ready", onReady);
      window.removeEventListener("smartbiz:installed", onInstalled);
    };
  }, []);

  if (installed) return null;
  if (!prompt && !isIos()) return null;

  const handleClick = async () => {
    if (!prompt) {
      setShowHelp(true); // iPhone / iPad
      return;
    }

    prompt.prompt();
    const choice = await prompt.userChoice;
    window.__smartbizInstallPrompt = null; // an offer can only be used once
    setPrompt(null);
    if (choice?.outcome === "accepted") setInstalled(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="no-print rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
      >
        📲 Install app
      </button>

      {showHelp && (
        <div className="no-print fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-gray-900">Install Smart Biz on your iPhone</h3>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-gray-700">
              <li>Open this page in <strong>Safari</strong>.</li>
              <li>Tap the <strong>Share</strong> button (the square with an arrow).</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
              <li>Tap <strong>Add</strong>.</li>
            </ol>
            <button
              type="button"
              onClick={() => setShowHelp(false)}
              className="mt-4 w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default InstallAppButton;
