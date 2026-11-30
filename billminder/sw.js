// Cleared service worker — network-first so deploys always serve fresh files.
// Falls back to cache only when offline. Bumping CACHE_NAME drops old caches.
const CACHE_NAME = "cleared-v29";
const PRECACHE = [
  "./",
  "./index.html",
  "./styles.css?v=cleared-27",
  "./js/theme.js?v=cleared-27",
  "./js/errors.js?v=cleared-27",
  "./js/dates.js?v=cleared-27",
  "./js/core.js?v=cleared-27",
  "./js/ui.js?v=cleared-27",
  "./js/boot.js?v=cleared-27",
  "./js/model.js?v=cleared-27",
  "./js/render-overview.js?v=cleared-27",
  "./js/render-screens.js?v=cleared-27",
  "./js/household.js?v=cleared-27",
  "./js/detail-modals.js?v=cleared-27",
  "./js/settings-auth.js?v=cleared-27",
  "./js/storage-sync.js?v=cleared-27",
  "./js/main.js?v=cleared-27",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never touch API calls or cross-origin requests (Supabase, fonts).
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Network-first: always try the network, fall back to cache when offline.
  event.respondWith(
    fetch(req)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        return response;
      })
      .catch(() =>
        caches.match(req).then((cached) => cached || caches.match("./index.html"))
      )
  );
});

// Phone notifications (Phase 3 step 8). The server sends
// { title, body, url, tag }; tapping opens Cleared at that address.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const title = data.title || "Cleared";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "You have bills to look at.",
    icon: "./icons/icon-192.png",
    badge: "./icons/icon-192.png",
    tag: data.tag || "cleared",
    renotify: true,
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/" }
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      await existing.focus();
      if ("navigate" in existing) await existing.navigate(target).catch(() => {});
      return;
    }
    await self.clients.openWindow(target);
  })());
});
