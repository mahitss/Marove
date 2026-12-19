// Minimal pass-through service worker for MAROVE PWA installability.
// It intentionally has no fetch handler and caches nothing, so WebSocket
// traffic, API routes, and auth responses always go straight to the network.
// If notification or offline support is added later, cache only static assets
// and never /api/* or the WebSocket sync endpoint.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
