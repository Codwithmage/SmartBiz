
/*
 * SmartBiz custom service worker.
 *
 * Responsibilities:
 * 1. Offline application access.
 * 2. Application asset caching.
 * 3. Push notifications.
 * 4. Safe application updates.
 *
 * IndexedDB, Dexie and Supabase synchronisation
 * are managed by the application, not this worker.
 */

const CACHE = "smartbiz-app-v8";

/* --------------------------------------------------
   INSTALL
-------------------------------------------------- */

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);

      try {
        const response = await fetch("/", {
          cache: "reload",
          credentials: "same-origin",
        });

        if (response.ok) {
          const html = await response.clone().text();

          await cache.put("/index.html", response);

          // Find the application's static files.
          const urls = new Set();

          const pattern =
            /(?:src|href)=["'](\/[^"']+)["']/g;

          let match;

          while ((match = pattern.exec(html)) !== null) {
            const url = match[1];

            if (
              url.startsWith("/assets/") ||
              /\.(js|css|svg|png|webp|ico|webmanifest)$/i.test(url)
            ) {
              urls.add(url);
            }
          }

          // Cache application assets for offline access.
          await Promise.all(
            [...urls].map(async (url) => {
              try {
                await cache.add(url);
              } catch (error) {
                console.warn(
                  "Could not cache application asset:",
                  url
                );
              }
            })
          );
        }
      } catch (error) {
        console.warn(
          "SmartBiz could not download offline files during installation."
        );
      }

      // Activate the new worker without waiting for old tabs.
      await self.skipWaiting();
    })()
  );
});


/* --------------------------------------------------
   ACTIVATE
-------------------------------------------------- */

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Remove saved copies left by older versions of the app.
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name !== CACHE).map((name) => caches.delete(name))
      );

      // Claim open SmartBiz tabs.
      await self.clients.claim();

      console.info("SmartBiz service worker activated.");
    })()
  );
});


/* --------------------------------------------------
   NAVIGATION
   Network first, cached page as fallback.
-------------------------------------------------- */

function waitFor(ms) {
  return new Promise((_, reject) => {
    setTimeout(
      () => reject(new Error("Network timeout")),
      ms
    );
  });
}

async function handleNavigation(request) {
  const cache = await caches.open(CACHE);

  const network = fetch(request, {
    cache: "no-store",
    credentials: "same-origin",
  }).then(async (response) => {
    if (
      response.ok &&
      response.headers.get("content-type")?.includes("text/html")
    ) {
      await cache.put("/index.html", response.clone());
    }

    return response;
  });

  try {
    return await Promise.race([
      network,
      waitFor(4000),
    ]);
  } catch (error) {
    const savedPage = await cache.match("/index.html");

    if (savedPage) {
      // Let the network request finish in the background.
      network.catch(() => {});

      return savedPage;
    }

    return network.catch(() => Response.error());
  }
}


/* --------------------------------------------------
   STATIC ASSETS
-------------------------------------------------- */

async function handleAsset(request) {
  const cache = await caches.open(CACHE);

  const cachedResponse = await cache.match(request);

  if (cachedResponse) {
    return cachedResponse;
  }

  try {
    const response = await fetch(request);

    if (response.ok && response.type === "basic") {
      await cache.put(request, response.clone());
    }

    return response;
  } catch (error) {
    return Response.error();
  }
}


/* --------------------------------------------------
   FETCH HANDLER
-------------------------------------------------- */

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Never intercept external requests.
  if (url.origin !== self.location.origin) return;

  // Leave Vercel internal requests alone.
  if (url.pathname.startsWith("/_vercel")) return;

  // Version checks must always reach the server.
  if (url.searchParams.has("__version")) return;

  // Development resources must not be cached.
  if (
    /^\/(@vite|@react-refresh|@id|@fs|src\/|node_modules\/)/.test(
      url.pathname
    )
  ) {
    return;
  }

  // The install manifest must always come fresh from the internet
  if (url.pathname === "/manifest.webmanifest") return;

  // Application page navigation.
  if (request.mode === "navigate") {
    // Only app pages (like /sales) are handled here. A direct link to a file such as
    // /reset.html goes straight to the internet so it can never replace the saved app page.
    if (/\.[a-z0-9]+$/i.test(url.pathname) && url.pathname !== "/index.html") return;

    event.respondWith(handleNavigation(request));
    return;
  }

  // Only cache application static assets.
  const isStaticAsset =
    url.pathname.startsWith("/assets/") ||
    /\.(js|css|svg|png|webp|jpg|jpeg|ico|webmanifest)$/i.test(
      url.pathname
    );

  if (isStaticAsset) {
    event.respondWith(handleAsset(request));
  }
});


/* --------------------------------------------------
   PUSH NOTIFICATIONS
-------------------------------------------------- */

self.addEventListener("push", (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();

    const title = data.title || "SmartBiz Summary";

    const options = {
      body: data.body || "Your weekly report is available.",

      icon: "/logo192.png",
      badge: "/logo192.png",

      data: {
        url: data.url || "/sales",
      },
    };

    event.waitUntil(
      self.registration.showNotification(title, options)
    );
  } catch (error) {
    console.error(
      "Error processing push notification:",
      error
    );
  }
});


/* --------------------------------------------------
   NOTIFICATION CLICK
-------------------------------------------------- */

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl =
    event.notification.data?.url || "/sales";

  event.waitUntil(
    (async () => {
      const target = new URL(
        targetUrl,
        self.location.origin
      );

      // Notifications should only open SmartBiz pages.
      if (target.origin !== self.location.origin) {
        return;
      }

      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if (
          new URL(client.url).origin === self.location.origin &&
          "focus" in client
        ) {
          await client.navigate(target.href);
          return client.focus();
        }
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(target.href);
      }
    })()
  );
});
