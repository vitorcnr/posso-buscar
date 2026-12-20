// Service worker: cache do "app shell" para abrir offline
// (config.js entra no shell, mas a estratégia é rede-primeiro: online ele
// sempre busca a versão nova; o cache é só reserva para abrir offline.)
// depois da primeira visita. Tiles do mapa e o Leaflet (CDN) não são
// cacheados aqui; sem rede, o app mostra o mapa de reserva.
const CACHE = "posso-buscar-v7";
const APP_SHELL = [
  ".",
  "index.html",
  "styles.css",
  "config.js",
  "app.js",
  "manifest.webmanifest",
  "icons/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Rede primeiro (para pegar atualizações), cache como reserva offline.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
