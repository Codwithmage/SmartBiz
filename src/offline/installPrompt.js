// The browser offers to install the app with a "beforeinstallprompt" event.
// It can arrive before the page has finished loading, so it is caught here and kept
// until the install button needs it.
window.__smartbizInstallPrompt = null;

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault(); // keep it, so our own button can show it
  window.__smartbizInstallPrompt = event;
  window.dispatchEvent(new Event("smartbiz:install-ready"));
});

window.addEventListener("appinstalled", () => {
  window.__smartbizInstallPrompt = null;
  window.dispatchEvent(new Event("smartbiz:installed"));
});
