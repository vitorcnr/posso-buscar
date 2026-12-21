// Service worker: cache do "app shell" para abrir offline + Web Push do
// "pedir atualização" (amigo mútuo pede, a notificação aparece, a pessoa
// toca e o app abre atualizando a localização).
// config.js entra no shell, mas a estratégia é rede-primeiro: online ele
// sempre busca a versão nova; o cache é só reserva para abrir offline.
// Tiles do mapa e o Leaflet (CDN) não são cacheados aqui; sem rede, o
// app mostra o mapa de reserva.
const CACHE = "posso-buscar-v20";
const APP_SHELL = [
  ".",
  "index.html",
  "styles.css",
  "config.js",
  "app.js",
  "manifest.webmanifest",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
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

// ---------- Web Push: "pedir atualização" ----------
// Payload enviado pela Edge Function pedir-atualizacao:
// { title, body, url } — sem coordenadas, só o pedido.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* texto puro */ }
  const title = data.title || "Posso Buscar";
  const body = data.body || "Um amigo mútuo quer saber onde você está — toque para atualizar.";
  const url = data.url || "./?atualizar=1";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "pedir-atualizacao",
      renotify: true,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "./?atualizar=1";
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      // App já aberto: foca e avisa a página para atualizar na hora.
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        client.postMessage({ type: "pedir-atualizacao" });
        return;
      }
    }
    // App fechado: abre já com ?atualizar=1, que dispara a atualização
    // assim que a sessão/perfil carregam (se estiver compartilhando).
    await self.clients.openWindow(target);
  })());
});
