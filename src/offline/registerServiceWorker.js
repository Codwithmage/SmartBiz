
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  if (!import.meta.env.PROD) return;

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register(
        "/sw.js",
        {
          scope: "/",
          updateViaCache: "none",
        }
      );

      // Check the server for a newer service worker.
      await registration.update();

      console.info("SmartBiz offline service worker registered.");

      // Check again when the user returns to the app.
      document.addEventListener("visibilitychange", async () => {
        if (document.visibilityState === "visible") {
          try {
            await registration.update();
          } catch (error) {
            console.warn("Service worker update check failed:", error);
          }
        }
      });
    } catch (error) {
      console.warn(
        "Offline mode could not be enabled:",
        error
      );
    }
  });
}
