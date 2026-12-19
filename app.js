"use strict";
/*
 * Posso Buscar — protótipo PWA (dados simulados, sem backend).
 *
 * MODELO DE DADOS / REGRA CENTRAL DE PRIVACIDADE
 * ------------------------------------------------
 * Cada pessoa tem um status de amizade:
 *   - "mutual"      : os dois se adicionaram/aceitaram. SÓ neste caso a
 *                     localização é visível (nos dois sentidos) e a pessoa
 *                     participa do chat do círculo.
 *   - "pending_out" : você enviou o convite, aguardando aceite.
 *   - "pending_in"  : a pessoa te convidou, aguardando você aceitar.
 * Pendentes NUNCA veem localização e NÃO entram no chat.
 * Na versão real, essa regra deve ser imposta no servidor (ex.: RLS no
 * Supabase), nunca só na interface. Veja o README.
 */

// ---------- Utilidades ----------
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const initials = (name) =>
  name.trim().split(/\s+/).slice(0, 2).map((p) => p[0].toUpperCase()).join("");
const COLORS = ["#ff6482", "#bf5af2", "#ff9f0a", "#30d158", "#64d2ff", "#ff453a", "#ffd60a", "#ac8e68"];
const pickColor = (seed) => COLORS[[...seed].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

function haversineKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtDistance = (km) =>
  km < 1 ? `${Math.max(10, Math.round(km * 1000 / 10) * 10)} m`
         : `${km.toFixed(1).replace(".", ",")} km`;
function fmtSeen(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return "agora";
  if (s < 3600) return `há ${Math.round(s / 60)} min`;
  return `há ${Math.round(s / 3600)} h`;
}
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; } // ex.: cota do localStorage cheia
}

// ---------- Estado ----------
const CENTER = { lat: -3.7319, lng: -38.5267 }; // Fortaleza (só ponto de partida da simulação)
const now = Date.now();
const basePeople = [
  { id: "maria", name: "Maria Clara", code: "maria#1234", status: "mutual",
    lat: CENTER.lat + 0.008, lng: CENTER.lng + 0.006, lastSeen: now - 20_000 },
  { id: "joao", name: "João Pedro", code: "joao#7788", status: "mutual",
    lat: CENTER.lat - 0.012, lng: CENTER.lng + 0.014, lastSeen: now - 90_000 },
  { id: "ana", name: "Ana Beatriz", code: "ana#2049", status: "mutual",
    lat: CENTER.lat + 0.02, lng: CENTER.lng - 0.01, lastSeen: now - 5 * 60_000 },
  { id: "lucas", name: "Lucas", code: "lucas#5510", status: "pending_out",
    lat: null, lng: null, lastSeen: null },
  { id: "rafa", name: "Rafaela", code: "rafa#9032", status: "pending_in",
    lat: null, lng: null, lastSeen: null },
];
// Amigos adicionados em sessões anteriores voltam como mútuos (protótipo local).
const savedAdded = loadJSON("bc_added_friends", []);
const state = {
  me: { name: "Você", lat: CENTER.lat, lng: CENTER.lng, realLocation: false },
  people: basePeople.concat(savedAdded.map((p) => ({
    ...p, status: "mutual",
    lat: CENTER.lat + (Math.random() - 0.5) * 0.03,
    lng: CENTER.lng + (Math.random() - 0.5) * 0.03,
    lastSeen: Date.now() - 60_000,
  }))),
  sharing: loadJSON("bc_sharing", { enabled: true, precision: "precisa" }),
  messages: loadJSON("bc_messages", null),
  customStickers: loadJSON("bc_custom_stickers", []), // data URLs (webp/png/jpg)
  unread: 0,
  activeScreen: "mapa",
};
state.people.forEach((p) => { p.color = pickColor(p.id); });

if (!state.messages) {
  state.messages = [
    { id: "s1", from: "system", type: "system", ts: now - 3600_000,
      text: "Chat do círculo criado. Quem você adicionar (e aceitar) entra aqui automaticamente." },
    { id: "m1", from: "maria", type: "text", ts: now - 1800_000, text: "gente, tô chegando aí 👀" },
    { id: "m2", from: "joao", type: "text", ts: now - 1700_000, text: "boa, te vi no mapa kkkk" },
    { id: "m3", from: "ana", type: "sticker", ts: now - 1600_000, sticker: { kind: "emoji", value: "🥳" } },
  ];
}
const BUILTIN_STICKERS = ["😂", "🥳", "😍", "🤔", "👍", "❤️", "🔥", "😴", "🤯", "🥹", "👀", "🫶"];

const mutualFriends = () => state.people.filter((p) => p.status === "mutual");
const personById = (id) => state.people.find((p) => p.id === id);
// A regra mútua em um único lugar: localização só existe para mútuos.
const canSeeLocation = (p) => p.status === "mutual" && p.lat != null;
const iAmSharing = () => state.sharing.enabled && state.sharing.precision !== "pausada";

// ---------- Navegação ----------
const TITLES = { mapa: "Mapa", pessoas: "Pessoas", chat: "Chat" };
$$(".tab").forEach((tab) => tab.addEventListener("click", () => showScreen(tab.dataset.screen)));
function showScreen(name) {
  state.activeScreen = name;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.screen === name));
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  $("#screen-title").textContent = TITLES[name];
  if (name === "chat") { state.unread = 0; renderBadge(); scrollChat(); }
  if (name === "mapa" && map) setTimeout(() => map.invalidateSize(), 60);
}
function renderBadge() {
  const b = $("#chat-badge");
  b.hidden = state.unread === 0;
  b.textContent = state.unread > 9 ? "9+" : String(state.unread);
}

// ---------- Mapa (Leaflet + OpenStreetMap, com reserva offline) ----------
let map = null;
const markers = new Map();
function pinIcon(person, isMe) {
  return L.divIcon({
    className: "",
    html: `<div class="pin-avatar${isMe ? " me" : ""}" style="background:${isMe ? "" : person.color}" title="${esc(person.name)}">${isMe ? "📍" : initials(person.name)}</div>`,
    iconSize: [42, 42], iconAnchor: [21, 21],
  });
}
function initMap() {
  if (typeof L === "undefined") { // CDN inacessível / offline
    $("#map").hidden = true;
    $("#map-fallback").hidden = false;
    renderFallbackPins();
    return;
  }
  map = L.map("map", { zoomControl: false }).setView([state.me.lat, state.me.lng], 14);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  syncMarkers();
}
function sharedMyCoords() {
  // Precisão aproximada: arredonda (~1 km) o que os amigos mútuos veriam.
  if (state.sharing.precision === "aproximada") {
    return { lat: Math.round(state.me.lat * 100) / 100, lng: Math.round(state.me.lng * 100) / 100 };
  }
  return { lat: state.me.lat, lng: state.me.lng };
}
function syncMarkers() {
  if (!map) { renderFallbackPins(); return; }
  const visible = new Set();
  if (iAmSharing()) {
    visible.add("me");
    const c = sharedMyCoords();
    if (!markers.has("me")) markers.set("me", L.marker([c.lat, c.lng], { icon: pinIcon(state.me, true) }).addTo(map).bindPopup("Você"));
    else markers.get("me").setLatLng([c.lat, c.lng]);
  }
  mutualFriends().filter(canSeeLocation).forEach((p) => {
    visible.add(p.id);
    const label = `<strong>${esc(p.name)}</strong><br>${fmtDistance(haversineKm(state.me, p))} de você · visto ${fmtSeen(p.lastSeen)}`;
    if (!markers.has(p.id)) markers.set(p.id, L.marker([p.lat, p.lng], { icon: pinIcon(p, false) }).addTo(map).bindPopup(label));
    else { markers.get(p.id).setLatLng([p.lat, p.lng]); markers.get(p.id).setPopupContent(label); }
  });
  for (const [id, marker] of markers) {
    if (!visible.has(id)) { marker.remove(); markers.delete(id); }
  }
}
function renderFallbackPins() {
  const box = $("#fallback-pins");
  if (!box || $("#map-fallback").hidden) return;
  const pts = mutualFriends().filter(canSeeLocation).concat(iAmSharing() ? [{ ...state.me, id: "me", color: "#0a84ff" }] : []);
  if (!pts.length) { box.innerHTML = ""; return; }
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const span = (arr) => Math.max(...arr) - Math.min(...arr) || 0.01;
  box.innerHTML = pts.map((p) => {
    const x = 12 + ((p.lng - Math.min(...lngs)) / span(lngs)) * 76;
    const y = 88 - ((p.lat - Math.min(...lats)) / span(lats)) * 68;
    return `<div class="fallback-pin" style="left:${x}%;top:${y}%">
      <div class="pin-avatar" style="background:${p.color};margin:0 auto">${p.id === "me" ? "📍" : initials(p.name)}</div>${esc(p.name)}</div>`;
  }).join("");
}

// Minha localização real (só com permissão do navegador).
$("#btn-my-location").addEventListener("click", () => {
  if (!("geolocation" in navigator)) { alert("Este navegador não suporta geolocalização."); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.me.lat = pos.coords.latitude;
      state.me.lng = pos.coords.longitude;
      state.me.realLocation = true;
      if (map) map.setView([state.me.lat, state.me.lng], 15);
      syncMarkers(); renderPeople();
      $("#sharing-status").textContent = "Usando sua localização real neste aparelho.";
    },
    () => alert("Não consegui acessar sua localização. Verifique a permissão do navegador — a simulação continua funcionando."),
    { enableHighAccuracy: true, timeout: 10000 }
  );
});

// ---------- Compartilhamento ----------
const toggleSharing = $("#toggle-sharing");
toggleSharing.checked = state.sharing.enabled;
$$("#precision-controls .seg").forEach((btn) => {
  btn.classList.toggle("active", btn.dataset.precision === state.sharing.precision);
  btn.addEventListener("click", () => {
    state.sharing.precision = btn.dataset.precision;
    $$("#precision-controls .seg").forEach((b) => b.classList.toggle("active", b === btn));
    persistSharing(); renderSharingStatus(); syncMarkers();
  });
});
toggleSharing.addEventListener("change", () => {
  state.sharing.enabled = toggleSharing.checked;
  persistSharing(); renderSharingStatus(); syncMarkers();
});
function persistSharing() { saveJSON("bc_sharing", state.sharing); }
function renderSharingStatus() {
  const el = $("#sharing-status");
  if (!state.sharing.enabled) el.textContent = "Desligado: ninguém vê onde você está.";
  else if (state.sharing.precision === "pausada") el.textContent = "Pausado: amigos mútuos veem só sua última posição.";
  else if (state.sharing.precision === "aproximada") el.textContent = "Amigos mútuos veem só sua região (~1 km).";
  else el.textContent = "Amigos mútuos veem sua localização precisa.";
}

// ---------- Pessoas ----------
function personRow(p, extra) {
  const seen = canSeeLocation(p)
    ? `${fmtDistance(haversineKm(state.me, p))} · visto ${fmtSeen(p.lastSeen)}`
    : (p.status === "pending_out" ? "Convite enviado — aguardando aceite" : "Quer te adicionar");
  const pill = p.status === "mutual"
    ? '<span class="pill mutual">Mútuo</span>'
    : '<span class="pill">Pendente · sem localização</span>';
  return `<li>
    <div class="avatar" style="background:${p.color}">${initials(p.name)}</div>
    <div class="person-info"><strong>${esc(p.name)}</strong>
      <span class="muted small">${esc(p.code)} · ${seen}</span></div>
    ${extra || pill}
    ${p.status === "mutual" ? `<span class="dot${Date.now() - p.lastSeen > 10 * 60_000 ? " off" : ""}"></span>` : ""}
  </li>`;
}
function renderPeople() {
  const mutual = mutualFriends();
  $("#map-friend-list").innerHTML = mutual.map((p) => personRow(p)).join("") ||
    '<li class="muted small">Nenhum amigo mútuo ainda. Adicione alguém na aba Pessoas.</li>';
  $("#mutual-list").innerHTML = mutual.map((p) => personRow(p)).join("") ||
    '<li class="muted small">Nenhum amigo mútuo ainda.</li>';
  $("#pending-list").innerHTML = state.people
    .filter((p) => p.status !== "mutual")
    .map((p) => personRow(p, p.status === "pending_in"
      ? `<button class="primary" data-accept="${p.id}">Aceitar</button>` : undefined))
    .join("") || '<li class="muted small">Nenhum convite pendente.</li>';
  $$("#pending-list [data-accept]").forEach((btn) =>
    btn.addEventListener("click", () => makeMutual(personById(btn.dataset.accept))));
  $("#chat-members").textContent =
    "Você" + (mutual.length ? ", " + mutual.map((p) => p.name).join(", ") : "") +
    " · só amigos mútuos entram aqui";
}

function makeMutual(person) {
  if (!person || person.status === "mutual") return;
  person.status = "mutual";
  person.lat = state.me.lat + (Math.random() - 0.5) * 0.03;
  person.lng = state.me.lng + (Math.random() - 0.5) * 0.03;
  person.lastSeen = Date.now();
  // Persiste amigos adicionados por você (não os de exemplo).
  if (!basePeople.some((b) => b.id === person.id)) {
    savedAdded.push({ id: person.id, name: person.name, code: person.code });
    saveJSON("bc_added_friends", savedAdded);
  }
  addMessage({ from: "system", type: "system",
    text: `${person.name} agora é seu amigo mútuo, entrou no chat do círculo e vocês já podem ver a localização um do outro. 🎉` });
  renderPeople(); syncMarkers();
  setTimeout(() => simulateIncoming(person, "oii, entrei! já tô te vendo no mapa 📍"), 2500);
}

$("#add-friend-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = $("#add-friend-input").value.trim();
  if (!raw) return;
  const name = raw.split("#")[0].replace(/^\w/, (c) => c.toUpperCase());
  if (state.people.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    alert(`${name} já está na sua lista.`); return;
  }
  const person = {
    id: "u" + Date.now().toString(36), name,
    code: raw.includes("#") ? raw.toLowerCase() : `${name.toLowerCase().replace(/\s+/g, "")}#${Math.floor(1000 + Math.random() * 9000)}`,
    status: "pending_out", lat: null, lng: null, lastSeen: null,
  };
  person.color = pickColor(person.id);
  state.people.push(person);
  $("#add-friend-input").value = "";
  renderPeople();
  // Aceite simulado: na versão real, a outra pessoa aceita no aparelho dela.
  setTimeout(() => makeMutual(person), 4000 + Math.random() * 3000);
});

// ---------- Chat ----------
function addMessage(msg) {
  state.messages.push({ id: "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), ...msg });
  state.messages = state.messages.slice(-200);
  saveJSON("bc_messages", state.messages);
  renderMessages();
  if (state.activeScreen !== "chat" && msg.from !== "me") { state.unread++; renderBadge(); }
}
function renderMessages() {
  $("#chat-messages").innerHTML = state.messages.map((m) => {
    if (m.type === "system") return `<div class="msg system">${esc(m.text)}</div>`;
    const mine = m.from === "me";
    const who = mine ? "" : `<span class="who">${esc(personById(m.from)?.name || "Amigo")}</span>`;
    if (m.type === "sticker") {
      const body = m.sticker.kind === "img"
        ? `<img src="${m.sticker.src}" alt="Figurinha">`
        : `<span class="emoji-sticker">${esc(m.sticker.value)}</span>`;
      return `<div class="msg sticker ${mine ? "me" : "them"}">${who}${body}</div>`;
    }
    return `<div class="msg ${mine ? "me" : "them"}">${who}${esc(m.text)}</div>`;
  }).join("");
  scrollChat();
}
function scrollChat() {
  const box = $("#chat-messages");
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; window.scrollTo(0, document.body.scrollHeight); });
}
$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("#chat-input").value.trim();
  if (!text) return;
  $("#chat-input").value = "";
  addMessage({ from: "me", type: "text", text });
  maybeReply();
});

// Mensagens simuladas dos amigos mútuos.
const REPLIES = [
  "kkkkk verdade", "tô a caminho, olha no mapa", "manda a figurinha de novo 😂",
  "chego em 10 min", "bora marcar algo esse fds?", "vi que tu tá perto daqui 👀", "👍👍",
];
function simulateIncoming(person, text) {
  if (person.status !== "mutual") return; // pendente não participa do chat
  addMessage({ from: person.id, type: "text", text });
}
function maybeReply() {
  const friends = mutualFriends();
  if (!friends.length || Math.random() < 0.35) return;
  const friend = friends[Math.floor(Math.random() * friends.length)];
  setTimeout(() => {
    if (Math.random() < 0.25) {
      addMessage({ from: friend.id, type: "sticker",
        sticker: { kind: "emoji", value: BUILTIN_STICKERS[Math.floor(Math.random() * BUILTIN_STICKERS.length)] } });
    } else {
      simulateIncoming(friend, REPLIES[Math.floor(Math.random() * REPLIES.length)]);
    }
  }, 1500 + Math.random() * 2500);
}
setInterval(() => { // conversa de fundo, de vez em quando
  const friends = mutualFriends();
  if (friends.length && Math.random() < 0.5) {
    simulateIncoming(friends[Math.floor(Math.random() * friends.length)],
      REPLIES[Math.floor(Math.random() * REPLIES.length)]);
  }
}, 45000);

// ---------- Figurinhas ----------
const drawer = $("#sticker-drawer");
$("#btn-stickers").addEventListener("click", () => {
  drawer.hidden = !drawer.hidden;
  $("#btn-stickers").setAttribute("aria-expanded", String(!drawer.hidden));
  if (!drawer.hidden) renderStickers();
});
function renderStickers() {
  const builtin = BUILTIN_STICKERS.map((emoji) =>
    `<button type="button" class="sticker-cell" data-emoji="${emoji}" aria-label="Enviar figurinha ${emoji}">${emoji}</button>`).join("");
  const custom = state.customStickers.map((src, i) =>
    `<button type="button" class="sticker-cell" data-custom="${i}" aria-label="Enviar minha figurinha ${i + 1}"><img src="${src}" alt=""></button>`).join("");
  $("#sticker-grid").innerHTML = custom + builtin;
  $$("#sticker-grid [data-emoji]").forEach((btn) => btn.addEventListener("click", () => {
    addMessage({ from: "me", type: "sticker", sticker: { kind: "emoji", value: btn.dataset.emoji } });
    maybeReply();
  }));
  $$("#sticker-grid [data-custom]").forEach((btn) => btn.addEventListener("click", () => {
    addMessage({ from: "me", type: "sticker",
      sticker: { kind: "img", src: state.customStickers[Number(btn.dataset.custom)] } });
    maybeReply();
  }));
}
$("#sticker-upload").addEventListener("change", (e) => {
  [...e.target.files].forEach((file) => {
    if (!/^image\/(webp|png|jpeg)$/.test(file.type)) {
      alert(`"${file.name}" não é .webp, .png ou .jpg — pulando.`); return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      state.customStickers.unshift(reader.result);
      if (!saveJSON("bc_custom_stickers", state.customStickers)) {
        state.customStickers.shift();
        alert("Sem espaço no armazenamento local para essa figurinha. Tente uma menor (figurinhas do WhatsApp costumam ter ~30 KB).");
        return;
      }
      renderStickers();
    };
    reader.readAsDataURL(file);
  });
  e.target.value = "";
});

// ---------- Simulação de movimento em tempo real ----------
setInterval(() => {
  mutualFriends().forEach((p) => {
    p.lat += (Math.random() - 0.5) * 0.0009;   // ~50 m por passo
    p.lng += (Math.random() - 0.5) * 0.0009;
    if (Math.random() < 0.7) p.lastSeen = Date.now();
  });
  syncMarkers(); renderPeople();
}, 3000);

// ---------- Início ----------
renderSharingStatus();
renderPeople();
renderMessages();
initMap();

if ("serviceWorker" in navigator &&
    (location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname))) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* protótipo segue sem cache offline */ });
}
