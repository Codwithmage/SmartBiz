// Registers the service worker (public/sw.js) so the app can open without internet.
// It only runs in the live/built version of the app, not while you run "npm run dev".
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!import.meta.env.PROD) return;

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .catch((err) => console.warn("Offline mode could not be enabled:", err));
  });
}
