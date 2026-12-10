/* Smart Biz service worker
   Part 1: lets the app open with no internet by keeping a copy of the app files on the device.
   Part 2 (bottom of file): push notifications. Supabase (your data) is never cached here. */

const CACHE = "smartbiz-app-v5";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        // Save the home page and every script/style file it uses
        const res = await fetch("/", { cache: "reload" });
        const html = await res.clone().text();
        await cache.put("/index.html", res);

        const urls = new Set();
        const pattern = /(?:src|href)=["'](\/[^"']+)["']/g;
        let match;
        while ((match = pattern.exec(html))) {
          const u = match[1];
          if (u.startsWith("/assets/") || /\.(js|css|svg|png|webp|ico|webmanifest)$/.test(u)) {
            urls.add(u);
          }
        }
        await Promise.all([...urls].map((u) => cache.add(u).catch(() => {})));
      } catch (err) {
        // Offline during install: the app will be saved the next time it is opened online
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

function waitFor(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

// Opening a page: use the internet when it answers quickly. On a slow connection, show the saved
// copy straight away, but let the download finish in the background so the NEXT visit is up to date.
async function handleNavigation(request) {
  const cache = await caches.open(CACHE);

  // "no-cache" makes the browser check with the server instead of reusing an old stored page
  const network = fetch(request.url, { cache: "no-cache", credentials: "same-origin" }).then((res) => {
    if (res.ok) cache.put("/index.html", res.clone());
    return res;
  });

  try {
    return await Promise.race([network, waitFor(4000)]);
  } catch (err) {
    const saved = await cache.match("/index.html");
    if (saved) {
      network.catch(() => {}); // keep updating the saved copy in the background
      return saved;
    }
    return network.catch(() => Response.error());
  }
}

async function handleAsset(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  try {
    const res = await fetch(request);
    if (res.ok && res.type === "basic") cache.put(request, res.clone());
    return res;
  } catch (err) {
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // leave Supabase etc. alone
  if (url.pathname.startsWith("/_vercel")) return;

  // The "is there a new version?" check always goes straight to the internet
  if (url.searchParams.has("__version")) return;

  // Never touch the files of the development server (npm run dev), they change all the time
  if (/^\/(@vite|@react-refresh|@id|@fs|src\/|node_modules\/)/.test(url.pathname)) return;

  if (req.mode === "navigate") {
    // Only app pages (like /sales or /dashboard) are handled here.
    // A direct link to a file such as /reset.html or /sw.js goes straight to the internet.
    if (/\.[a-z0-9]+$/i.test(url.pathname) && url.pathname !== "/index.html") return;
    event.respondWith(handleNavigation(req));
    return;
  }
  event.respondWith(handleAsset(req));
});


/* ------------------------------------------------------------------
   PUSH NOTIFICATIONS (your original code, unchanged)
   ------------------------------------------------------------------ */

// Listen for incoming background push events from Supabase
self.addEventListener("push", (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();

    const title = data.title || "SmartBiz Summary";
    const options = {
      body: data.body || "Your weekly report is available.",
      icon: "/logo192.png", // Replace with your app icon path in /public
      badge: "/logo192.png",
      data: {
        url: data.url || "/sales",
      },
    };

    event.waitUntil(self.registration.showNotification(title, options));
  } catch (error) {
    console.error("Error processing push notification payload:", error);
  }
});

// Handle clicking on the notification banner
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl = event.notification.data?.url || "/";

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      // If SmartBiz tab is already open, focus it
      for (const client of windowClients) {
        if (client.url.includes(targetUrl) && "focus" in client) {
          return client.focus();
        }
      }
      // Otherwise open a new tab/window
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
