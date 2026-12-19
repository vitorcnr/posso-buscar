"use strict";
/*
 * Posso Buscar — PWA com dois modos:
 *
 *   MODO DEMO  (config.js vazio): amigos/mensagens simulados neste aparelho,
 *              igual ao protótipo original. Serve para mostrar a ideia.
 *   MODO REAL  (config.js preenchido): Supabase Auth (link mágico) +
 *              Postgres com RLS + Realtime. Localização e chat de verdade
 *              entre amigos. Veja SETUP.md e supabase/schema.sql.
 *
 * REGRA CENTRAL DE PRIVACIDADE
 * ------------------------------------------------
 * Cada pessoa tem um status de amizade:
 *   - "mutual"      : os dois se adicionaram/aceitaram. SÓ neste caso a
 *                     localização é visível (nos dois sentidos, e só se o
 *                     dono ligou o compartilhamento).
 *   - "pending_out" : você enviou o convite, aguardando aceite.
 *   - "pending_in"  : a pessoa te convidou, aguardando você aceitar.
 * Pendentes NUNCA veem localização. No modo real essa regra é imposta no
 * servidor (RLS na tabela locations), nunca só nesta interface.
 * Entrar no chat de um círculo NÃO expõe localização: chat é do círculo,
 * localização é só entre pares mútuos.
 */

// ---------- Configuração / modo ----------
const CONFIG = window.POSSO_BUSCAR_CONFIG || {};
const backendConfigured = Boolean(
  CONFIG.supabaseUrl && CONFIG.supabaseAnonKey &&
  !CONFIG.supabaseUrl.includes("SEU-PROJETO")
);
let mode = backendConfigured ? "real" : "demo";
let sb = null; // cliente Supabase (modo real)

// ---------- Utilidades ----------
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const initials = (name) =>
  String(name || "?").trim().split(/\s+/).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "?";
// Paleta de avatares do design system (DESIGN.md): tons doces, mas escuros
// o bastante para as iniciais brancas manterem contraste.
const COLORS = ["#d6336c", "#7c5cd6", "#b45f06", "#178a5b", "#2277b3", "#c93b2a", "#96690a", "#8a5a44"];
const pickColor = (seed) => COLORS[[...String(seed)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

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
  if (s < 3600) return `há ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `há ${Math.round(s / 3600)} h`;
  return `há ${Math.round(s / 86400)} d`;
}
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; } // ex.: cota do localStorage cheia
}

let toastTimer = null;
function toast(text, isError = false) {
  const el = $("#toast");
  el.textContent = text;
  el.className = "toast" + (isError ? " error" : "");
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 4000);
}
function friendlyError(err, fallback) {
  console.error(err);
  const msg = String(err?.message || err || "");
  if (/invalid.*email|email.*invalid/i.test(msg)) return "Esse e-mail não parece válido. Confere e tenta de novo?";
  if (/rate limit|too many/i.test(msg)) return "Muitas tentativas seguidas. Espera um pouquinho e tenta de novo.";
  if (/failed to fetch|network/i.test(msg)) return "Sem conexão com o servidor agora. Confere sua internet e tenta de novo.";
  return fallback || "Algo deu errado. Tenta de novo em instantes.";
}

// ---------- Estado ----------
const CENTER = { lat: -3.7319, lng: -38.5267 }; // Fortaleza (ponto de partida do mapa/demo)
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
// Amigos adicionados em sessões anteriores voltam como mútuos (modo demo).
const savedAdded = loadJSON("bc_added_friends", []);
const state = {
  me: { name: "Você", lat: null, lng: null, realLocation: false },
  people: [],
  sharing: loadJSON("bc_sharing", { enabled: true, precision: "precisa" }),
  messages: [],
  customStickers: loadJSON("bc_custom_stickers", []), // data URLs (webp/png/jpg)
  unread: 0,
  activeScreen: "mapa",
  // Modo real:
  user: null,
  profile: null,
  myCircleId: null,
  myInviteToken: null,
  circles: [],            // [{id, owner_id, name, memberIds:[...] }]
  activeCircleId: null,
  profilesById: new Map(),
  // Ajustes de uso real:
  followMe: true,         // mapa acompanha minha posição até eu arrastar
  hasCenteredOnMe: false,
  selectedPersonId: null, // amigo focado no mapa (pin destacado)
  myEmoji: null,
  contactEmojis: new Map(), // contactId -> emoji escolhido por mim
  unreadByCircle: new Map(),
  circlePreviews: new Map(), // circleId -> {text, ts, senderName}
  emojiTargetId: null,    // "me" ou id do contato (popup de emoji)
};
const lastKnownCoords = loadJSON("pb_last_coords", null);
if (lastKnownCoords?.lat != null && lastKnownCoords?.lng != null) {
  state.me.lat = lastKnownCoords.lat;
  state.me.lng = lastKnownCoords.lng;
}
if (mode === "demo") {
  const demoEmojis = loadJSON("bc_emojis", { me: null, contacts: {} });
  state.myEmoji = demoEmojis.me || null;
  state.contactEmojis = new Map(Object.entries(demoEmojis.contacts || {}));
  if (state.me.lat == null) { state.me.lat = CENTER.lat; state.me.lng = CENTER.lng; }
  state.people = basePeople.concat(savedAdded.map((p) => ({
    ...p, status: "mutual",
    lat: CENTER.lat + (Math.random() - 0.5) * 0.03,
    lng: CENTER.lng + (Math.random() - 0.5) * 0.03,
    lastSeen: Date.now() - 60_000,
  })));
  state.messages = loadJSON("bc_messages", null) || [
    { id: "s1", from: "system", type: "system", ts: now - 3600_000,
      text: "Chat do círculo criado. Quem você adicionar (e aceitar) entra aqui automaticamente." },
    { id: "m1", from: "maria", type: "text", ts: now - 1800_000, text: "gente, tô chegando aí 👀" },
    { id: "m2", from: "joao", type: "text", ts: now - 1700_000, text: "boa, te vi no mapa kkkk" },
    { id: "m3", from: "ana", type: "sticker", ts: now - 1600_000, sticker: { kind: "emoji", value: "🥳" } },
  ];
} else {
  // No modo real, compartilhar nasce desligado até o perfil carregar.
  state.sharing = { enabled: false, precision: "precisa" };
}
state.people.forEach((p) => { p.color = p.color || pickColor(p.id); });
const BUILTIN_STICKERS = ["😂", "🥳", "😍", "🤔", "👍", "❤️", "🔥", "😴", "🤯", "🥹", "👀", "🫶"];

const mutualFriends = () => state.people.filter((p) => p.status === "mutual");
const personById = (id) => state.people.find((p) => p.id === id);
// A regra mútua em um único lugar: localização só existe para mútuos.
const canSeeLocation = (p) => p.status === "mutual" && p.lat != null;
const iAmSharing = () => state.sharing.enabled && state.sharing.precision !== "pausada";
const myCoordsKnown = () => state.me.lat != null && state.me.lng != null;
// Emoji exibido: o que EU escolhi para o contato vence; senão o emoji que
// a própria pessoa escolheu no perfil dela; senão as iniciais.
const emojiFor = (person) =>
  state.contactEmojis.get(person.id) || person.emoji || null;
const avatarContent = (person) => emojiFor(person) || initials(person.name);
const myAvatarContent = () => state.myEmoji || "📍";
const CONTACT_EMOJIS = ["🦊","🐼","🦁","🐸","🦉","🐙","🦄","🐢","🦋","🐝","🌸","🌻",
  "⭐","🔥","💜","💙","💚","🧡","🍓","🍕","🎧","⚽","🎮","📚","🚀","🌈","☀️","🌙","💎","🎈"];

// ---------- Navegação ----------
const TITLES = { mapa: "Mapa", chat: "Chat", perfil: "Perfil", pessoas: "Pessoas" };
$$(".tab").forEach((tab) => tab.addEventListener("click", () => showScreen(tab.dataset.screen)));
function showScreen(name) {
  state.activeScreen = name;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.screen === name));
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  $("#screen-title").textContent = TITLES[name];
  if (name === "chat") {
    if (state.activeCircleId) markCircleRead(state.activeCircleId);
    renderBadge(); scrollChat();
    if (mode === "real") refreshChat().catch((err) => console.error(err));
  }
  if (name === "mapa" && map) setTimeout(() => map.invalidateSize(), 60);
}
function totalUnread() {
  let total = state.unread;
  for (const n of state.unreadByCircle.values()) total += n;
  return total;
}
function renderBadge() {
  const b = $("#chat-badge");
  const total = totalUnread();
  b.hidden = total === 0;
  b.textContent = total > 9 ? "9+" : String(total);
}
function markCircleRead(circleId) {
  state.unreadByCircle.delete(circleId);
  try {
    const lastRead = loadJSON("pb_chat_last_read", {});
    lastRead[circleId] = Date.now();
    saveJSON("pb_chat_last_read", lastRead);
  } catch { /* ok */ }
}
function setAppVisible(visible) {
  $("#app-main").hidden = !visible;
  $("#main-nav").hidden = !visible;
}

// ---------- Mapa (Leaflet + OpenStreetMap, com reserva offline) ----------
let map = null;
const markers = new Map();
function pinIcon(person, isMe) {
  const highlighted = !isMe && state.selectedPersonId === person.id;
  const content = isMe ? myAvatarContent() : avatarContent(person);
  const emojiClass = (isMe ? state.myEmoji : emojiFor(person)) ? " has-emoji" : "";
  return L.divIcon({
    className: "",
    html: `<div class="pin-avatar${isMe ? " me" : ""}${highlighted ? " highlighted" : ""}${emojiClass}" style="background:${isMe ? "" : person.color}" title="${esc(person.name)}">${esc(content)}</div>`,
    iconSize: [46, 46], iconAnchor: [23, 23],
  });
}
function personPopupHtml(person) {
  const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, person))} de você · ` : "";
  const emoji = emojiFor(person);
  return `<strong>${emoji ? esc(emoji) + " " : ""}${esc(person.name)}</strong><br>${dist}visto ${fmtSeen(person.lastSeen)}`;
}
function initMap() {
  if (map) return;
  if (typeof L === "undefined") { // CDN inacessível / offline
    $("#map").hidden = true;
    $("#map-fallback").hidden = false;
    renderFallbackPins();
    return;
  }
  const start = myCoordsKnown() ? state.me : CENTER;
  map = L.map("map", { zoomControl: false }).setView([start.lat, start.lng], myCoordsKnown() ? 15 : 14);
  // Arrastar o mapa desliga o "seguir você" (não recentraliza sozinho).
  map.on("dragstart", () => setFollowMe(false));
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  syncMarkers();
}
function sharedMyCoords() {
  // Precisão aproximada: arredonda (~1 km) ANTES de mostrar/enviar.
  if (state.sharing.precision === "aproximada") {
    return { lat: Math.round(state.me.lat * 100) / 100, lng: Math.round(state.me.lng * 100) / 100 };
  }
  return { lat: state.me.lat, lng: state.me.lng };
}
function syncMarkers() {
  if (!map) { renderFallbackPins(); return; }
  const visible = new Set();
  // Meu pin: no demo, só compartilhando; no real, sempre que eu souber onde
  // estou (é só para mim — quem recebe é controlado pelo servidor).
  const showMe = myCoordsKnown() && (mode === "real" ? state.me.realLocation : iAmSharing());
  if (showMe) {
    visible.add("me");
    const c = mode === "real" ? state.me : sharedMyCoords();
    if (!markers.has("me")) markers.set("me", L.marker([c.lat, c.lng], { icon: pinIcon(state.me, true) }).addTo(map).bindPopup("Você"));
    else { markers.get("me").setLatLng([c.lat, c.lng]); markers.get("me").setIcon(pinIcon(state.me, true)); }
  }
  mutualFriends().filter(canSeeLocation).forEach((p) => {
    visible.add(p.id);
    const label = personPopupHtml(p);
    if (!markers.has(p.id)) markers.set(p.id, L.marker([p.lat, p.lng], { icon: pinIcon(p, false) }).addTo(map).bindPopup(label));
    else { markers.get(p.id).setLatLng([p.lat, p.lng]); markers.get(p.id).setIcon(pinIcon(p, false)); markers.get(p.id).setPopupContent(label); }
  });
  for (const [id, marker] of markers) {
    if (!visible.has(id)) { marker.remove(); markers.delete(id); }
  }
}
function renderFallbackPins() {
  const box = $("#fallback-pins");
  if (!box || $("#map-fallback").hidden) return;
  const pts = mutualFriends().filter(canSeeLocation)
    .concat(myCoordsKnown() && iAmSharing() ? [{ ...state.me, id: "me", color: "#0b8573" }] : []);
  if (!pts.length) { box.innerHTML = ""; return; }
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const span = (arr) => Math.max(...arr) - Math.min(...arr) || 0.01;
  box.innerHTML = pts.map((p) => {
    const x = 12 + ((p.lng - Math.min(...lngs)) / span(lngs)) * 76;
    const y = 88 - ((p.lat - Math.min(...lats)) / span(lats)) * 68;
    const content = p.id === "me" ? myAvatarContent() : avatarContent(p);
    const highlighted = state.selectedPersonId === p.id;
    return `<div class="fallback-pin${highlighted ? " highlighted" : ""}" style="left:${x}%;top:${y}%">
      <div class="pin-avatar${highlighted ? " highlighted" : ""}" style="background:${p.color};margin:0 auto">${esc(content)}</div>${esc(p.name)}</div>`;
  }).join("");
}
function fitMapToPeople() {
  if (!map) return;
  const pts = mutualFriends().filter(canSeeLocation).map((p) => [p.lat, p.lng]);
  if (myCoordsKnown()) pts.push([state.me.lat, state.me.lng]);
  if (pts.length > 1) map.fitBounds(pts, { padding: [48, 48], maxZoom: 15 });
  else if (pts.length === 1) map.setView(pts[0], 15);
}

// Minha localização real (só com permissão do navegador).
function setFollowMe(on) {
  state.followMe = on;
  const btn = $("#btn-my-location");
  btn.classList.toggle("following", on);
  btn.setAttribute("aria-pressed", String(on));
  $("#btn-my-location-label").textContent = on ? "Seguindo você" : "Minha localização";
}
function centerOnMe(zoom) {
  if (!map || !myCoordsKnown()) return;
  map.setView([state.me.lat, state.me.lng], zoom || Math.max(map.getZoom(), 15));
}
function requestMyPosition({ center = true, silent = false } = {}) {
  if (!("geolocation" in navigator)) {
    if (!silent) toast("Este navegador não suporta geolocalização.", true);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      applyMyPosition(pos, { forceSend: true });
      if (center && state.followMe) centerOnMe(15);
    },
    () => {
      if (!silent) toast(mode === "demo"
        ? "Não consegui acessar sua localização. Verifique a permissão do navegador — a simulação continua funcionando."
        : "Não consegui acessar sua localização. Verifique a permissão do navegador para este site.", true);
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}
$("#btn-my-location").addEventListener("click", () => {
  setFollowMe(true);
  state.selectedPersonId = null;
  renderMapPersonCard(); syncMarkers(); renderFriendChips();
  requestMyPosition({ center: true });
  if (myCoordsKnown()) centerOnMe(15);
});
function applyMyPosition(pos, { forceSend = false } = {}) {
  state.me.lat = pos.coords.latitude;
  state.me.lng = pos.coords.longitude;
  state.me.accuracy = pos.coords.accuracy ?? null;
  state.me.realLocation = true;
  saveJSON("pb_last_coords", { lat: state.me.lat, lng: state.me.lng });
  syncMarkers(); renderPeople();
  // Na abertura (e enquanto "seguir" estiver ligado), o mapa abre em mim.
  if (state.followMe && map && state.activeScreen === "mapa") {
    centerOnMe(state.hasCenteredOnMe ? undefined : 15);
    state.hasCenteredOnMe = true;
  }
  if (mode === "real") maybeSendMyLocation(forceSend);
}

// Tocar num amigo (chip, lista do mapa ou Pessoas) → ver onde ele está.
function focusPerson(id) {
  const person = personById(id);
  if (!person) return;
  if (!canSeeLocation(person)) {
    state.selectedPersonId = id;
    showScreen("mapa");
    renderMapPersonCard(); renderFriendChips();
    toast(person.status === "mutual"
      ? `${person.name} não está compartilhando a localização agora.`
      : `${person.name} ainda não é seu amigo mútuo — sem localização por enquanto.`, true);
    return;
  }
  state.selectedPersonId = id;
  setFollowMe(false); // focar num amigo pausa o "seguir você"
  showScreen("mapa");
  syncMarkers(); renderMapPersonCard(); renderFriendChips();
  if (map) {
    const zoom = Math.max(map.getZoom(), 16);
    map.flyTo([person.lat, person.lng], zoom, { duration: 0.8 });
    setTimeout(() => markers.get(id)?.openPopup(), 850);
  } else {
    renderFallbackPins();
    const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, person))} de você · ` : "";
    toast(`${person.name}: ${dist}visto ${fmtSeen(person.lastSeen)}.`);
  }
}
function renderMapPersonCard() {
  const card = $("#map-person-card");
  const person = state.selectedPersonId ? personById(state.selectedPersonId) : null;
  if (!person) { card.hidden = true; return; }
  card.hidden = false;
  const avatar = $("#map-person-avatar");
  avatar.textContent = avatarContent(person);
  avatar.style.background = person.color;
  avatar.classList.toggle("has-emoji", Boolean(emojiFor(person)));
  $("#map-person-name").textContent = person.name;
  $("#map-person-detail").textContent = canSeeLocation(person)
    ? `${myCoordsKnown() ? fmtDistance(haversineKm(state.me, person)) + " de você · " : ""}visto ${fmtSeen(person.lastSeen)}`
    : (person.status === "mutual"
        ? "Não está compartilhando a localização agora"
        : "Ainda não é seu amigo mútuo");
}
$("#btn-close-person-card").addEventListener("click", () => {
  state.selectedPersonId = null;
  renderMapPersonCard(); syncMarkers(); renderFriendChips();
});
function renderFriendChips() {
  const box = $("#friend-chips");
  const mutual = mutualFriends();
  box.innerHTML = mutual.map((p) => {
    const sharing = canSeeLocation(p);
    return `<button type="button" class="friend-chip${state.selectedPersonId === p.id ? " selected" : ""}${sharing ? "" : " not-sharing"}" data-focus="${p.id}" aria-label="Ver onde ${esc(p.name)} está">
      <span class="chip-avatar" style="background:${p.color}">${esc(avatarContent(p))}</span>
      <span class="chip-name">${esc(p.name.split(" ")[0])}</span>
      <span class="chip-status">${sharing ? "📍" : "🔒"}</span>
    </button>`;
  }).join("") || '<span class="friend-chips-empty">Convide amigos para vê-los aqui 📍</span>';
  $$("#friend-chips [data-focus]").forEach((btn) =>
    btn.addEventListener("click", () => focusPerson(btn.dataset.focus)));
}

// ---------- Compartilhamento (consentimento separado do chat) ----------
const toggleSharing = $("#toggle-sharing");
toggleSharing.checked = state.sharing.enabled;
$$("#precision-controls .seg").forEach((btn) => {
  btn.classList.toggle("active", btn.dataset.precision === state.sharing.precision);
  btn.addEventListener("click", async () => {
    state.sharing.precision = btn.dataset.precision;
    $$("#precision-controls .seg").forEach((b) => b.classList.toggle("active", b === btn));
    persistSharing(); renderSharingStatus(); syncMarkers();
    if (mode === "real") await applySharingToBackend();
  });
});
toggleSharing.addEventListener("change", async () => {
  state.sharing.enabled = toggleSharing.checked;
  persistSharing(); renderSharingStatus(); syncMarkers();
  if (mode === "real") await applySharingToBackend();
});
function persistSharing() {
  if (mode === "demo") saveJSON("bc_sharing", state.sharing);
}
function syncSharingUI() {
  toggleSharing.checked = state.sharing.enabled;
  $$("#precision-controls .seg").forEach((b) =>
    b.classList.toggle("active", b.dataset.precision === state.sharing.precision));
  renderSharingStatus();
}
function renderSharingStatus() {
  const el = $("#sharing-status");
  if (!state.sharing.enabled) el.textContent = "Desligado: ninguém vê onde você está.";
  else if (state.sharing.precision === "pausada") {
    el.textContent = mode === "real"
      ? "Pausado: sua posição foi apagada do servidor."
      : "Pausado: amigos mútuos veem só sua última posição.";
  }
  else if (state.sharing.precision === "aproximada") el.textContent = "Amigos mútuos veem só sua região (~1 km).";
  else el.textContent = "Amigos mútuos veem sua localização precisa.";
}

// ---------- Pessoas ----------
function personRow(p, extra) {
  let seen;
  if (canSeeLocation(p)) {
    const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, p))} · ` : "";
    seen = `${dist}visto ${fmtSeen(p.lastSeen)}`;
  } else if (p.status === "mutual") {
    seen = "Não está compartilhando a localização agora";
  } else if (p.status === "pending_out") {
    seen = "Convite enviado — aguardando aceite";
  } else {
    seen = "Quer te adicionar";
  }
  const pill = p.status === "mutual"
    ? '<span class="pill mutual">Mútuo</span>'
    : '<span class="pill">Pendente · sem localização</span>';
  const online = p.status === "mutual" && p.lastSeen && Date.now() - p.lastSeen <= 10 * 60_000;
  const emoji = emojiFor(p);
  return `<li>
    <button type="button" class="person-main" data-focus="${p.id}" aria-label="Ver onde ${esc(p.name)} está">
      <span class="avatar${emoji ? " has-emoji" : ""}" style="background:${p.color}">${esc(avatarContent(p))}</span>
      <span class="person-info"><strong>${esc(p.name)}</strong>
        <span class="muted small">${esc(p.code)} · ${seen}</span></span>
    </button>
    ${extra || pill}
    ${p.status === "mutual" ? `<span class="dot${online ? "" : " off"}"></span>` : ""}
  </li>`;
}
function renderPeople() {
  const mutual = mutualFriends();
  const sharingMutual = mutual.filter(canSeeLocation);
  $("#map-friend-list").innerHTML = mutual.map((p) => personRow(p)).join("") ||
    (mode === "real"
      ? '<li class="muted small">Nenhum amigo compartilhando ainda. Convide alguém pelo link no Perfil — a localização só aparece entre amigos mútuos que ligarem o compartilhamento.</li>'
      : '<li class="muted small">Nenhum amigo mútuo ainda. Adicione alguém na aba Pessoas.</li>');
  if (mode === "real" && mutual.length && !sharingMutual.length) {
    $("#map-friend-list").innerHTML =
      '<li class="muted small">Nenhum amigo compartilhando ainda — quando um amigo mútuo ligar o compartilhamento, ele aparece aqui e no mapa.</li>' +
      $("#map-friend-list").innerHTML;
  }
  $("#mutual-list").innerHTML = mutual.map((p) => personRow(p,
    `<span class="person-actions"><span class="pill mutual">Mútuo</span>` +
    `<button class="ghost danger" data-remove="${p.id}">Remover</button></span>`)).join("") ||
    '<li class="muted small">Nenhum amigo mútuo ainda.</li>';
  $("#pending-list").innerHTML = state.people
    .filter((p) => p.status !== "mutual")
    .map((p) => personRow(p, p.status === "pending_in"
      ? `<span class="person-actions"><button class="primary" data-accept="${p.id}">Aceitar</button>` +
        `<button class="ghost danger" data-decline="${p.id}">Recusar</button></span>`
      : `<span class="person-actions"><span class="pill">Pendente · sem localização</span>` +
        `<button class="ghost danger" data-decline="${p.id}">Cancelar</button></span>`))
    .join("") || '<li class="muted small">Nenhum convite pendente.</li>';
  $$("#pending-list [data-accept]").forEach((btn) =>
    btn.addEventListener("click", () => acceptFriend(btn.dataset.accept)));
  $$("[data-decline]").forEach((btn) =>
    btn.addEventListener("click", () => removeFriend(btn.dataset.decline)));
  $$("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", () => removeFriend(btn.dataset.remove)));
  $$("#map-friend-list [data-focus], #mutual-list [data-focus], #pending-list [data-focus]")
    .forEach((btn) => btn.addEventListener("click", () => focusPerson(btn.dataset.focus)));
  renderFriendChips();
  renderMapPersonCard();
  renderEmojiContacts();
  renderChatMembers();
}
function activeCircle() {
  return state.circles.find((c) => c.id === state.activeCircleId) || null;
}
function renderChatMembers() {
  if (mode === "demo") {
    const mutual = mutualFriends();
    $("#chat-members").textContent =
      "Você" + (mutual.length ? ", " + mutual.map((p) => p.name).join(", ") : "") +
      " · só amigos mútuos entram aqui";
    return;
  }
  const circle = activeCircle();
  if (!circle) { $("#chat-members").textContent = ""; return; }
  const names = (circle.memberIds || []).map((id) =>
    id === state.user?.id ? "Você" : (state.profilesById.get(id)?.display_name || "Amigo"));
  $("#chat-members").textContent = names.join(", ") +
    " · entrar no chat não expõe localização (só entre mútuos)";
}

// ---------- Emojis dos contatos (aba Perfil) ----------
function renderEmojiContacts() {
  const box = $("#emoji-contacts");
  if (!box) return;
  const mutual = mutualFriends();
  box.innerHTML = mutual.map((p) => {
    const emoji = emojiFor(p);
    return `<li>
      <span class="avatar${emoji ? " has-emoji" : ""}" style="background:${p.color}">${esc(avatarContent(p))}</span>
      <span class="person-info"><strong>${esc(p.name)}</strong>
        <span class="muted small">${emoji ? "Emoji atual: " + esc(emoji) : "Sem emoji escolhido"}</span></span>
      <button class="ghost" type="button" data-emoji-for="${p.id}">Escolher emoji</button>
    </li>`;
  }).join("") || '<li class="muted small">Quando você tiver amigos mútuos, dá para escolher um emoji para cada um aqui.</li>';
  $$("#emoji-contacts [data-emoji-for]").forEach((btn) =>
    btn.addEventListener("click", () => openEmojiPicker(btn.dataset.emojiFor)));
  // Meu emoji no topo do Perfil
  const myBtn = $("#btn-my-emoji");
  if (myBtn) {
    myBtn.textContent = state.myEmoji || initials(state.me.name || "Você");
    myBtn.style.background = pickColor(state.user?.id || state.me.name || "me");
    myBtn.classList.toggle("has-emoji", Boolean(state.myEmoji));
  }
  const nameEl = $("#profile-my-name");
  if (nameEl) nameEl.textContent = state.profile?.display_name || state.me.name || "Você";
  const codeEl = $("#profile-my-code");
  if (codeEl) codeEl.textContent = state.profile?.invite_code || $("#my-code")?.textContent || "—";
}
function openEmojiPicker(targetId) {
  state.emojiTargetId = targetId;
  const person = targetId === "me" ? null : personById(targetId);
  $("#emoji-modal-title").textContent = targetId === "me" ? "Meu emoji" : `Emoji de ${person?.name || "contato"}`;
  $("#emoji-modal-subtitle").textContent = targetId === "me"
    ? "Aparece no seu pin, nas listas e no chat."
    : "Só você vê essa escolha. Aparece no pin, nas listas e no chat.";
  $("#emoji-grid").innerHTML = CONTACT_EMOJIS.map((emoji) =>
    `<button type="button" class="emoji-cell" data-emoji="${emoji}" aria-label="Escolher ${emoji}">${emoji}</button>`).join("");
  $$("#emoji-grid [data-emoji]").forEach((btn) =>
    btn.addEventListener("click", () => saveEmojiChoice(btn.dataset.emoji)));
  $("#emoji-modal").hidden = false;
}
function closeEmojiPicker() { $("#emoji-modal").hidden = true; state.emojiTargetId = null; }
$("#btn-close-emoji").addEventListener("click", closeEmojiPicker);
$("#btn-clear-emoji").addEventListener("click", () => saveEmojiChoice(null));
$("#btn-my-emoji").addEventListener("click", () => openEmojiPicker("me"));
$("#emoji-modal").addEventListener("click", (e) => { if (e.target.id === "emoji-modal") closeEmojiPicker(); });

async function saveEmojiChoice(emoji) {
  const targetId = state.emojiTargetId;
  closeEmojiPicker();
  if (!targetId) return;
  try {
    if (mode === "demo") {
      if (targetId === "me") state.myEmoji = emoji;
      else if (emoji) state.contactEmojis.set(targetId, emoji);
      else state.contactEmojis.delete(targetId);
      saveJSON("bc_emojis", { me: state.myEmoji, contacts: Object.fromEntries(state.contactEmojis) });
    } else if (targetId === "me") {
      const { error } = await sb.from("profiles").update({ emoji }).eq("id", state.user.id);
      if (error) throw error;
      state.myEmoji = emoji;
      if (state.profile) state.profile.emoji = emoji;
    } else if (emoji) {
      const { error } = await sb.from("contact_emojis").upsert(
        { owner_id: state.user.id, contact_id: targetId, emoji },
        { onConflict: "owner_id,contact_id" });
      if (error) throw error;
      state.contactEmojis.set(targetId, emoji);
    } else {
      const { error } = await sb.from("contact_emojis").delete()
        .eq("owner_id", state.user.id).eq("contact_id", targetId);
      if (error) throw error;
      state.contactEmojis.delete(targetId);
    }
    toast(emoji ? `Emoji ${emoji} salvo!` : "Emoji removido.");
    renderPeople(); syncMarkers(); renderMessages();
  } catch (err) {
    toast(friendlyError(err, "Não consegui salvar o emoji. Se o banco ainda não foi atualizado (migration-002), avisa o Vitor."), true);
  }
}

async function acceptFriend(id) {
  if (mode === "demo") { makeMutualDemo(personById(id)); return; }
  try {
    const { error } = await sb.rpc("accept_friendship", { p_requester_id: id });
    if (error) throw error;
    toast("Amizade aceita! Vocês já podem ver a localização um do outro (se compartilharem). 🎉");
    await loadSocialData();
  } catch (err) {
    toast(friendlyError(err, "Não consegui aceitar agora. Tenta de novo?"), true);
  }
}
async function removeFriend(id) {
  const person = personById(id);
  if (mode === "demo") {
    state.people = state.people.filter((p) => p.id !== id);
    const i = savedAdded.findIndex((p) => p.id === id);
    if (i >= 0) { savedAdded.splice(i, 1); saveJSON("bc_added_friends", savedAdded); }
    renderPeople(); syncMarkers();
    return;
  }
  if (!confirm(`Remover ${person?.name || "esta pessoa"}? Isso corta na hora o acesso à localização entre vocês.`)) return;
  try {
    // Apaga a amizade (corta a localização) e tira a pessoa do meu círculo.
    const { error } = await sb.from("friendships").delete()
      .or(`and(requester_id.eq.${state.user.id},addressee_id.eq.${id}),and(requester_id.eq.${id},addressee_id.eq.${state.user.id})`);
    if (error) throw error;
    if (state.myCircleId) {
      await sb.from("circle_members").delete()
        .eq("circle_id", state.myCircleId).eq("user_id", id);
    }
    toast("Removido. O acesso à localização foi cortado.");
    await loadSocialData();
  } catch (err) {
    toast(friendlyError(err, "Não consegui remover agora. Tenta de novo?"), true);
  }
}

// --- Modo demo: aceite simulado ---
function makeMutualDemo(person) {
  if (!person || person.status === "mutual") return;
  person.status = "mutual";
  person.lat = state.me.lat + (Math.random() - 0.5) * 0.03;
  person.lng = state.me.lng + (Math.random() - 0.5) * 0.03;
  person.lastSeen = Date.now();
  if (!basePeople.some((b) => b.id === person.id)) {
    savedAdded.push({ id: person.id, name: person.name, code: person.code });
    saveJSON("bc_added_friends", savedAdded);
  }
  addMessage({ from: "system", type: "system",
    text: `${person.name} agora é seu amigo mútuo, entrou no chat do círculo e vocês já podem ver a localização um do outro. 🎉` });
  renderPeople(); syncMarkers();
  setTimeout(() => simulateIncoming(person, "oii, entrei! já tô te vendo no mapa 📍"), 2500);
}

$("#add-friend-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = $("#add-friend-input").value.trim();
  if (!raw) return;
  if (mode === "real") { await addFriendByCode(raw); return; }
  const name = raw.split("#")[0].replace(/^\w/, (c) => c.toUpperCase());
  if (state.people.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    toast(`${name} já está na sua lista.`, true); return;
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
  setTimeout(() => makeMutualDemo(person), 4000 + Math.random() * 3000);
});

async function addFriendByCode(raw) {
  const code = raw.toLowerCase().replace(/\s+/g, "");
  try {
    const { data: target, error: lookupError } = await sb
      .from("profiles").select("id, display_name, invite_code")
      .eq("invite_code", code).maybeSingle();
    if (lookupError) throw lookupError;
    if (!target) { toast("Não achei ninguém com esse código. Confere se digitou certinho (ex.: maria#1234).", true); return; }
    if (target.id === state.user.id) { toast("Esse código é o seu! Manda ele para um amigo 😄", true); return; }
    const existing = state.people.find((p) => p.id === target.id);
    if (existing?.status === "mutual") { toast(`${target.display_name} já é seu amigo mútuo.`); return; }
    if (existing?.status === "pending_out") { toast("Convite já enviado — aguardando aceite."); return; }
    if (existing?.status === "pending_in") {
      toast(`${target.display_name} já te convidou: aceita o pedido aqui na lista!`);
      return;
    }
    const { error } = await sb.from("friendships").insert({
      requester_id: state.user.id, addressee_id: target.id, status: "pending",
    });
    if (error) throw error;
    $("#add-friend-input").value = "";
    toast(`Convite enviado para ${target.display_name}. A localização só aparece depois do aceite.`);
    await loadSocialData();
  } catch (err) {
    toast(friendlyError(err, "Não consegui enviar o convite agora. Tenta de novo?"), true);
  }
}

// ---------- Chat ----------
function addMessage(msg, { persistDemo = true } = {}) {
  if (state.messages.some((m) => m.id === msg.id)) return; // dedupe (Realtime)
  state.messages.push({
    id: msg.id || "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ts: msg.ts || Date.now(), ...msg,
  });
  state.messages = state.messages.slice(-200);
  if (mode === "demo" && persistDemo) saveJSON("bc_messages", state.messages);
  renderMessages();
  if (msg.from !== "me" && msg.from !== state.user?.id && msg.type !== "system") {
    if (mode === "demo") {
      if (state.activeScreen !== "chat") { state.unread++; renderBadge(); }
    } else if (msg.circleId && msg.circleId !== state.activeCircleId) {
      state.unreadByCircle.set(msg.circleId, (state.unreadByCircle.get(msg.circleId) || 0) + 1);
      renderBadge(); renderCircleList();
    } else if (state.activeScreen !== "chat" && msg.circleId) {
      state.unreadByCircle.set(msg.circleId, (state.unreadByCircle.get(msg.circleId) || 0) + 1);
      renderBadge(); renderCircleList();
    }
  }
}
function renderMessages() {
  $("#chat-messages").innerHTML = state.messages.map((m) => {
    if (m.type === "system") return `<div class="msg system">${esc(m.text)}</div>`;
    const mine = m.from === "me" || (state.user && m.from === state.user.id);
    const senderName = m.senderName || personById(m.from)?.name ||
      state.profilesById.get(m.from)?.display_name || "Amigo";
    const senderPerson = personById(m.from);
    const senderEmoji = mine ? state.myEmoji
      : (senderPerson ? emojiFor(senderPerson) : state.profilesById.get(m.from)?.emoji);
    const who = mine ? "" : `<span class="who">${senderEmoji ? esc(senderEmoji) + " " : ""}${esc(senderName)}</span>`;
    if (m.type === "sticker") {
      const body = m.sticker.kind === "img"
        ? `<img src="${m.sticker.src}" alt="Figurinha">`
        : `<span class="emoji-sticker">${esc(m.sticker.value)}</span>`;
      return `<div class="msg sticker ${mine ? "me" : "them"}">${who}${body}</div>`;
    }
    return `<div class="msg ${mine ? "me" : "them"}">${who}${esc(m.text)}</div>`;
  }).join("") || '<div class="msg system">Nenhuma mensagem ainda. Manda um oi! 👋</div>';
  scrollChat();
}
function scrollChat() {
  const box = $("#chat-messages");
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; window.scrollTo(0, document.body.scrollHeight); });
}
$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#chat-input").value.trim();
  if (!text) return;
  $("#chat-input").value = "";
  if (mode === "demo") {
    addMessage({ from: "me", type: "text", text });
    maybeReply();
    return;
  }
  if (!state.activeCircleId) { toast("Você ainda não está em nenhum círculo.", true); return; }
  const send = () => sb.from("messages")
    .insert({ circle_id: state.activeCircleId, sender_id: state.user.id, body: text })
    .select("id, circle_id, sender_id, body, created_at").single();
  try {
    let { data, error } = await send();
    if (error) {
      // Círculo pode estar desatualizado (ex.: merge de círculos): recarrega e tenta 1x.
      await loadSocialData();
      ({ data, error } = await send());
    }
    if (error) throw error;
    addMessage(rowToMessage(data));
    updateCirclePreview(rowToMessage(data));
    markCircleRead(state.activeCircleId); renderBadge();
  } catch (err) {
    $("#chat-input").value = text;
    toast(friendlyError(err, "Mensagem não enviada. Tenta de novo?"), true);
  }
});
function rowToMessage(row) {
  return {
    id: row.id, from: row.sender_id, type: "text", text: row.body, circleId: row.circle_id,
    ts: new Date(row.created_at).getTime(),
    senderName: state.profilesById.get(row.sender_id)?.display_name,
  };
}

// Mensagens simuladas dos amigos mútuos (só modo demo).
const REPLIES = [
  "kkkkk verdade", "tô a caminho, olha no mapa", "manda a figurinha de novo 😂",
  "chego em 10 min", "bora marcar algo esse fds?", "vi que tu tá perto daqui 👀", "👍👍",
];
function simulateIncoming(person, text) {
  if (mode !== "demo" || person.status !== "mutual") return; // pendente não participa
  addMessage({ from: person.id, type: "text", text });
}
function maybeReply() {
  if (mode !== "demo") return;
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

// ---------- Figurinhas (locais por enquanto, nos dois modos) ----------
const drawer = $("#sticker-drawer");
$("#btn-stickers").addEventListener("click", () => {
  drawer.hidden = !drawer.hidden;
  $("#btn-stickers").setAttribute("aria-expanded", String(!drawer.hidden));
  if (!drawer.hidden) renderStickers();
});
function sendSticker(sticker) {
  // MVP: figurinha ainda não sincroniza — aparece só neste aparelho.
  addMessage({ from: "me", type: "sticker", sticker }, { persistDemo: mode === "demo" });
  if (mode === "real") toast("Figurinha só neste aparelho por enquanto (sincronizar vem depois).");
  maybeReply();
}
function renderStickers() {
  const builtin = BUILTIN_STICKERS.map((emoji) =>
    `<button type="button" class="sticker-cell" data-emoji="${emoji}" aria-label="Enviar figurinha ${emoji}">${emoji}</button>`).join("");
  const custom = state.customStickers.map((src, i) =>
    `<button type="button" class="sticker-cell" data-custom="${i}" aria-label="Enviar minha figurinha ${i + 1}"><img src="${src}" alt=""></button>`).join("");
  $("#sticker-grid").innerHTML = custom + builtin;
  $$("#sticker-grid [data-emoji]").forEach((btn) => btn.addEventListener("click", () =>
    sendSticker({ kind: "emoji", value: btn.dataset.emoji })));
  $$("#sticker-grid [data-custom]").forEach((btn) => btn.addEventListener("click", () =>
    sendSticker({ kind: "img", src: state.customStickers[Number(btn.dataset.custom)] })));
}
$("#sticker-upload").addEventListener("change", (e) => {
  [...e.target.files].forEach((file) => {
    if (!/^image\/(webp|png|jpeg)$/.test(file.type)) {
      toast(`"${file.name}" não é .webp, .png ou .jpg — pulando.`, true); return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      state.customStickers.unshift(reader.result);
      if (!saveJSON("bc_custom_stickers", state.customStickers)) {
        state.customStickers.shift();
        toast("Sem espaço no armazenamento local para essa figurinha. Tente uma menor (figurinhas do WhatsApp costumam ter ~30 KB).", true);
        return;
      }
      renderStickers();
    };
    reader.readAsDataURL(file);
  });
  e.target.value = "";
});

// ============================================================================
// MODO REAL — Supabase (Auth + RLS + Realtime)
// ============================================================================

let realtimeChannel = null;
let watchId = null;
let lastSentAt = 0;
let lastSentCoords = null;
let enteringForUserId = null;
let reloadTimer = null;

function captureInviteToken() {
  const params = new URLSearchParams(location.search);
  const token = params.get("convite");
  if (token) {
    try { localStorage.setItem("pb_pending_invite", token); } catch { /* segue sem guardar */ }
    params.delete("convite");
    const clean = location.pathname + (params.toString() ? `?${params}` : "") + location.hash;
    history.replaceState(null, "", clean);
  }
}
function pendingInviteToken() {
  try { return localStorage.getItem("pb_pending_invite"); } catch { return null; }
}
function clearPendingInvite() {
  try { localStorage.removeItem("pb_pending_invite"); } catch { /* ok */ }
}

async function initRealMode() {
  captureInviteToken();
  if (!window.supabase?.createClient) {
    $("#demo-banner").hidden = false;
    $("#demo-banner").textContent =
      "⚠️ Backend configurado, mas a biblioteca do Supabase não carregou (sem internet?). Recarregue a página para tentar de novo.";
    setAppVisible(false);
    return;
  }
  sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
  $("#sticker-local-note").hidden = false;

  sb.auth.onAuthStateChange((_event, session) => {
    // setTimeout evita travar o callback de auth com chamadas ao Supabase.
    setTimeout(() => handleSession(session), 0);
  });
  const { data } = await sb.auth.getSession();
  await handleSession(data.session);
}

async function handleSession(session) {
  if (!session?.user) {
    state.user = null; state.profile = null; enteringForUserId = null;
    stopWatchingLocation();
    setAppVisible(false);
    $("#profile-screen").hidden = true;
    $("#auth-screen").hidden = false;
    $("#screen-title").textContent = "Entrar";
    return;
  }
  if (enteringForUserId === session.user.id && state.profile) return;
  enteringForUserId = session.user.id;
  state.user = session.user;
  try {
    const { data: profile, error } = await sb.from("profiles")
      .select("*").eq("id", session.user.id).maybeSingle();
    if (error) throw error;
    $("#auth-screen").hidden = true;
    if (!profile) {
      setAppVisible(false);
      $("#profile-screen").hidden = false;
      $("#screen-title").textContent = "Seu perfil";
      const guess = session.user.user_metadata?.full_name || "";
      if (guess) $("#profile-name").value = guess;
      $("#profile-name").focus();
      return;
    }
    state.profile = profile;
    $("#profile-screen").hidden = true;
    await enterApp();
  } catch (err) {
    enteringForUserId = null;
    toast(friendlyError(err, "Não consegui carregar sua conta. Recarrega a página?"), true);
  }
}

async function enterApp() {
  setAppVisible(true);
  showScreen(state.activeScreen || "mapa");
  initMap();
  // Meu círculo padrão + token de convite (só o dono recebe o token).
  const { data: mine, error } = await sb.rpc("ensure_my_circle");
  if (error) throw error;
  const row = Array.isArray(mine) ? mine[0] : mine;
  state.myCircleId = row?.circle_id || null;
  state.myInviteToken = row?.invite_token || null;
  state.activeCircleId = state.activeCircleId ||
    loadJSON("pb_active_circle", null) || state.myCircleId;

  // Convite guardado (link aberto antes do login) entra agora.
  const token = pendingInviteToken();
  if (token) {
    clearPendingInvite();
    try {
      const { data: circleId, error: joinError } =
        await sb.rpc("join_circle_by_token", { p_token: token });
      if (joinError) throw joinError;
      state.activeCircleId = circleId || state.activeCircleId;
      toast("Você entrou no círculo! Já são amigos mútuos com quem te convidou. 🎉");
    } catch (err) {
      toast(friendlyError(err, "Esse convite não funcionou (talvez tenha expirado)."), true);
    }
  }

  syncSharingFromProfile();
  await loadSocialData();
  subscribeRealtime();
  if (iAmSharing()) startWatchingLocation();
  // Mapa abre na minha localização (sem precisar clicar no botão).
  setFollowMe(true);
  requestMyPosition({ center: true, silent: true });
  await maybeShowLocationPrompt();
}

// Popup de ativar localização: primeira abertura logado, compartilhamento
// desligado, sem insistir (dispensa vale 7 dias) e sem mostrar se a
// permissão do navegador já estiver concedida ou se já estiver ativado.
async function maybeShowLocationPrompt() {
  if (iAmSharing() || state.sharing.enabled) return;
  const dismissedAt = Number(loadJSON("pb_location_prompt_dismissed_at", 0)) || 0;
  if (Date.now() - dismissedAt < 7 * 24 * 3600_000) return;
  try {
    const perm = await navigator.permissions?.query({ name: "geolocation" });
    if (perm?.state === "granted") return;
  } catch { /* navegador sem Permissions API: mostra o popup */ }
  $("#location-modal").hidden = false;
}
$("#btn-dismiss-location").addEventListener("click", () => {
  saveJSON("pb_location_prompt_dismissed_at", Date.now());
  $("#location-modal").hidden = true;
});
$("#btn-enable-location").addEventListener("click", async () => {
  $("#location-modal").hidden = true;
  state.sharing.enabled = true;
  if (state.sharing.precision === "pausada") state.sharing.precision = "precisa";
  syncSharingUI(); syncMarkers();
  setFollowMe(true);
  requestMyPosition({ center: true });
  if (mode === "real") await applySharingToBackend();
  else persistSharing();
});
$("#location-modal").addEventListener("click", (e) => {
  if (e.target.id === "location-modal") $("#btn-dismiss-location").click();
});

function syncSharingFromProfile() {
  if (!state.profile) return;
  state.sharing = {
    enabled: Boolean(state.profile.sharing_enabled),
    precision: state.profile.precision_mode || "precisa",
  };
  state.me.name = state.profile.display_name;
  state.myEmoji = state.profile.emoji || null;
  syncSharingUI();
  $("#my-code").textContent = state.profile.invite_code;
  $("#account-card").hidden = false;
  $("#account-info").textContent =
    `Logado como ${state.profile.display_name} · seu código: ${state.profile.invite_code}`;
}

async function loadSocialData() {
  if (!sb || !state.user) return;
  const uid = state.user.id;
  let profilesQuery = sb.from("profiles")
    .select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode, emoji");
  const [profilesRes0, friendshipsRes, locationsRes, membershipsRes, contactEmojisRes] = await Promise.all([
    profilesQuery,
    sb.from("friendships").select("requester_id, addressee_id, status, created_at")
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`),
    sb.from("locations").select("user_id, lat, lng, accuracy_m, updated_at"),
    sb.from("circle_members")
      .select("circle_id, user_id, circles(id, owner_id, name, created_at)"),
    // Tabela nova (migration-002): se ainda não existir, segue sem emojis.
    sb.from("contact_emojis").select("contact_id, emoji").eq("owner_id", uid),
  ]);
  let profilesRes = profilesRes0;
  if (profilesRes.error) { // banco ainda sem a coluna emoji
    profilesRes = await sb.from("profiles")
      .select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode");
  }
  for (const res of [profilesRes, friendshipsRes, locationsRes, membershipsRes]) {
    if (res.error) throw res.error;
  }
  if (!contactEmojisRes.error) {
    state.contactEmojis = new Map((contactEmojisRes.data || []).map((r) => [r.contact_id, r.emoji]));
  }

  state.profilesById = new Map((profilesRes.data || []).map((p) => [p.id, p]));
  const myProfile = state.profilesById.get(uid);
  if (myProfile) {
    state.profile = { ...state.profile, ...myProfile };
    state.myEmoji = myProfile.emoji || null;
  }

  const locationsByUser = new Map((locationsRes.data || []).map((l) => [l.user_id, l]));
  state.people = (friendshipsRes.data || []).map((f) => {
    const otherId = f.requester_id === uid ? f.addressee_id : f.requester_id;
    const profile = state.profilesById.get(otherId) || {};
    const loc = locationsByUser.get(otherId);
    const status = f.status === "accepted" ? "mutual"
      : (f.requester_id === uid ? "pending_out" : "pending_in");
    return {
      id: otherId,
      name: profile.display_name || "Amigo",
      code: profile.invite_code || "",
      color: profile.avatar_color || pickColor(otherId),
      emoji: profile.emoji || null,
      status,
      // RLS já filtra, mas reforçamos a regra aqui também:
      lat: status === "mutual" && profile.sharing_enabled && loc ? loc.lat : null,
      lng: status === "mutual" && profile.sharing_enabled && loc ? loc.lng : null,
      lastSeen: loc ? new Date(loc.updated_at).getTime() : null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  // Círculos dos quais faço parte (+ membros de cada um).
  const circlesById = new Map();
  for (const m of membershipsRes.data || []) {
    if (!m.circles) continue;
    if (!circlesById.has(m.circle_id)) {
      circlesById.set(m.circle_id, { ...m.circles, memberIds: [] });
    }
    circlesById.get(m.circle_id).memberIds.push(m.user_id);
  }
  state.circles = [...circlesById.values()]
    .filter((c) => c.memberIds.includes(uid))
    .sort((a, b) => (a.id === state.myCircleId ? -1 : b.id === state.myCircleId ? 1
      : String(a.created_at).localeCompare(String(b.created_at))));
  await loadCirclePreviews();
  const activeCircleNow = state.circles.find((c) => c.id === state.activeCircleId);
  if (!activeCircleNow ||
      (!state.didPickDefaultCircle && activeCircleNow.memberIds.length <= 1 &&
       state.circles.some((c) => c.memberIds.length > 1))) {
    // Primeira carga: nunca abrir num círculo solo/vazio se já existe
    // conversa compartilhada (era o caso Vitor/bibia).
    state.activeCircleId = pickDefaultCircleId();
  }
  state.didPickDefaultCircle = true;
  if (state.activeCircleId) saveJSON("pb_active_circle", state.activeCircleId);
  renderCircleList();
  renderPeople();
  syncMarkers();
  await loadMessages();
}

// Conversa padrão: a que teve mensagem mais recente; senão a com mais
// membros; senão meu círculo. (Evita falar num círculo vazio enquanto a
// conversa de verdade está em outro — causa do "mandou oi e não chegou".)
function pickDefaultCircleId() {
  if (!state.circles.length) return null;
  const withPreview = state.circles
    .filter((c) => state.circlePreviews.has(c.id))
    .sort((a, b) => state.circlePreviews.get(b.id).ts - state.circlePreviews.get(a.id).ts);
  if (withPreview.length) return withPreview[0].id;
  const byMembers = [...state.circles]
    .sort((a, b) => b.memberIds.length - a.memberIds.length);
  if (byMembers[0].memberIds.length > 1) return byMembers[0].id;
  return state.myCircleId || state.circles[0].id;
}

async function loadCirclePreviews() {
  if (!state.circles.length) { state.circlePreviews = new Map(); return; }
  const ids = state.circles.map((c) => c.id);
  const { data, error } = await sb.from("messages")
    .select("id, circle_id, sender_id, body, created_at")
    .in("circle_id", ids)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) { console.error(error); return; }
  const previews = new Map();
  const lastRead = loadJSON("pb_chat_last_read", {});
  const unread = new Map();
  for (const row of data || []) {
    if (!previews.has(row.circle_id)) {
      previews.set(row.circle_id, {
        text: row.body, ts: new Date(row.created_at).getTime(),
        senderName: state.profilesById.get(row.sender_id)?.display_name,
      });
    }
    const isUnread = row.sender_id !== state.user.id &&
      new Date(row.created_at).getTime() > (lastRead[row.circle_id] || 0) &&
      !(state.activeScreen === "chat" && row.circle_id === state.activeCircleId);
    if (isUnread) unread.set(row.circle_id, (unread.get(row.circle_id) || 0) + 1);
  }
  state.circlePreviews = previews;
  // Não zera badge de mensagem que chegou via Realtime nesta sessão.
  for (const [id, n] of unread) {
    state.unreadByCircle.set(id, Math.max(n, state.unreadByCircle.get(id) || 0));
  }
  renderBadge();
}
function updateCirclePreview(msg) {
  if (!msg.circleId) return;
  state.circlePreviews.set(msg.circleId, {
    text: msg.text, ts: msg.ts,
    senderName: msg.senderName || state.profilesById.get(msg.from)?.display_name,
  });
  renderCircleList();
}
function circleTitle(circle) {
  const others = (circle.memberIds || []).filter((id) => id !== state.user?.id);
  if (!others.length) return "Meu círculo (só você por enquanto)";
  const names = others.map((id) => {
    const person = personById(id);
    const emoji = person ? emojiFor(person) : state.profilesById.get(id)?.emoji;
    const name = person?.name || state.profilesById.get(id)?.display_name || "Amigo";
    return (emoji ? emoji + " " : "") + name;
  });
  return names.join(", ");
}
function renderCircleList() {
  const box = $("#circle-list");
  if (!box) return;
  if (mode === "demo" || !state.circles.length) { box.innerHTML = ""; return; }
  const sorted = [...state.circles].sort((a, b) => {
    const ta = state.circlePreviews.get(a.id)?.ts || 0;
    const tb = state.circlePreviews.get(b.id)?.ts || 0;
    return tb - ta || b.memberIds.length - a.memberIds.length;
  });
  box.innerHTML = sorted.map((c) => {
    const preview = state.circlePreviews.get(c.id);
    const unread = state.unreadByCircle.get(c.id) || 0;
    const previewText = preview
      ? `${preview.senderName ? esc(preview.senderName.split(" ")[0]) + ": " : ""}${esc(preview.text)}`
      : "Nenhuma mensagem ainda";
    return `<button type="button" class="circle-item${c.id === state.activeCircleId ? " active" : ""}" data-circle="${c.id}">
      <span class="circle-item-main">
        <strong>${esc(circleTitle(c))}</strong>
        <span class="muted small circle-preview">${previewText}</span>
      </span>
      ${unread ? `<span class="circle-unread">${unread > 9 ? "9+" : unread}</span>` : ""}
    </button>`;
  }).join("");
  $$("#circle-list [data-circle]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      state.activeCircleId = btn.dataset.circle;
      saveJSON("pb_active_circle", state.activeCircleId);
      markCircleRead(state.activeCircleId);
      renderBadge(); renderCircleList(); renderChatMembers();
      await loadMessages();
    }));
}
async function refreshChat() {
  await loadCirclePreviews();
  renderCircleList();
  await loadMessages();
  if (state.activeCircleId) { markCircleRead(state.activeCircleId); renderBadge(); renderCircleList(); }
}

async function loadMessages() {
  if (!state.activeCircleId) { state.messages = []; renderMessages(); return; }
  const { data, error } = await sb.from("messages")
    .select("id, circle_id, sender_id, body, created_at")
    .eq("circle_id", state.activeCircleId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    toast(friendlyError(error, "Não consegui carregar as mensagens."), true);
    return;
  }
  const localStickers = state.messages.filter((m) => m.type === "sticker");
  state.messages = (data || []).reverse().map(rowToMessage).concat(localStickers);
  if (state.activeScreen === "chat") markCircleRead(state.activeCircleId);
  renderMessages();
}

function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    loadSocialData().catch((err) => console.error(err));
  }, 350);
}

function subscribeRealtime() {
  if (realtimeChannel) return;
  realtimeChannel = sb.channel("posso-buscar")
    .on("postgres_changes", { event: "*", schema: "public", table: "locations" }, (payload) => {
      const row = payload.new && Object.keys(payload.new).length ? payload.new : null;
      const userId = row?.user_id || payload.old?.user_id;
      if (!userId || userId === state.user.id) return;
      const person = personById(userId);
      if (!person || person.status !== "mutual") return;
      if (payload.eventType === "DELETE" || !row) {
        person.lat = null; person.lng = null;
      } else {
        person.lat = row.lat; person.lng = row.lng;
        person.lastSeen = new Date(row.updated_at).getTime();
      }
      syncMarkers(); renderPeople();
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
      const row = payload.new;
      if (!row || row.sender_id === state.user.id) return;
      if (!state.circles.some((c) => c.id === row.circle_id)) {
        scheduleReload(); // círculo novo para mim: recarrega tudo
        return;
      }
      const msg = rowToMessage(row);
      updateCirclePreview(msg);
      if (row.circle_id === state.activeCircleId && state.activeScreen === "chat") {
        addMessage(msg);
        markCircleRead(row.circle_id); renderBadge(); renderCircleList();
      } else if (row.circle_id === state.activeCircleId) {
        addMessage(msg); // addMessage cuida do badge por círculo
      } else {
        state.unreadByCircle.set(row.circle_id,
          (state.unreadByCircle.get(row.circle_id) || 0) + 1);
        renderBadge(); renderCircleList();
        const sender = state.profilesById.get(row.sender_id)?.display_name || "Alguém";
        toast(`💬 ${sender}: ${row.body.slice(0, 60)}`);
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "contact_emojis" }, (payload) => {
      const row = payload.new && Object.keys(payload.new).length ? payload.new : null;
      const contactId = row?.contact_id || payload.old?.contact_id;
      if (!contactId) return;
      if (payload.eventType === "DELETE" || !row) state.contactEmojis.delete(contactId);
      else state.contactEmojis.set(contactId, row.emoji);
      renderPeople(); syncMarkers();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "circle_members" }, scheduleReload)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, (payload) => {
      const row = payload.new;
      if (!row || row.id === state.user.id) return;
      const person = personById(row.id);
      if (person) {
        person.name = row.display_name || person.name;
        person.emoji = row.emoji || null;
        if (!row.sharing_enabled || row.precision_mode === "pausada") { person.lat = null; person.lng = null; }
        syncMarkers(); renderPeople();
      }
    })
    .subscribe();
}

// ---------- Localização real: enviar (com consentimento) ----------
async function applySharingToBackend() {
  if (!state.profile) return;
  try {
    const { error } = await sb.from("profiles").update({
      sharing_enabled: state.sharing.enabled,
      precision_mode: state.sharing.precision,
    }).eq("id", state.user.id);
    if (error) throw error;
    state.profile.sharing_enabled = state.sharing.enabled;
    state.profile.precision_mode = state.sharing.precision;

    if (iAmSharing()) {
      toast(state.sharing.precision === "aproximada"
        ? "Compartilhando só sua região (~1 km) com amigos mútuos."
        : "Compartilhando sua localização com amigos mútuos.");
      startWatchingLocation();
      maybeSendMyLocation(true);
    } else {
      stopWatchingLocation();
      // Pausar/desligar apaga minha posição do servidor.
      const { error: delError } = await sb.from("locations")
        .delete().eq("user_id", state.user.id);
      if (delError) throw delError;
      lastSentCoords = null;
      toast("Compartilhamento pausado e posição apagada. 🔒");
    }
  } catch (err) {
    toast(friendlyError(err, "Não consegui salvar essa preferência. Tenta de novo?"), true);
    syncSharingFromProfile();
  }
}

function startWatchingLocation() {
  if (watchId !== null || !("geolocation" in navigator)) {
    if (!("geolocation" in navigator)) toast("Este navegador não suporta geolocalização.", true);
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (pos) => applyMyPosition(pos),
    (err) => {
      console.error(err);
      toast("Sem acesso à sua localização. Libere a permissão do navegador para compartilhar.", true);
      stopWatchingLocation();
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
  );
}
function stopWatchingLocation() {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
}

async function maybeSendMyLocation(force = false) {
  if (mode !== "real" || !sb || !state.user || !iAmSharing() || !myCoordsKnown()) return;
  const coords = sharedMyCoords();
  const nowMs = Date.now();
  // Throttle: no máximo a cada ~5s, e só se andou ~10m (ou forçado).
  if (!force && nowMs - lastSentAt < 5000) return;
  if (!force && lastSentCoords &&
      haversineKm(lastSentCoords, coords) < 0.01 && nowMs - lastSentAt < 30000) return;
  lastSentAt = nowMs;
  lastSentCoords = coords;
  const accuracy = state.sharing.precision === "aproximada"
    ? Math.max(state.me.accuracy || 0, 1000)
    : state.me.accuracy;
  const { error } = await sb.from("locations").upsert({
    user_id: state.user.id,
    lat: coords.lat,
    lng: coords.lng,
    accuracy_m: accuracy,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (error) console.error("Erro ao enviar localização:", error);
}

// ---------- Login / perfil / convite / sair ----------
$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#auth-email").value.trim();
  if (!email) return;
  const btn = $("#auth-submit");
  btn.disabled = true;
  $("#auth-status").textContent = "Enviando o link…";
  try {
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) throw error;
    $("#auth-status").textContent =
      `Link enviado para ${email}! Abre seu e-mail neste aparelho e toca no link para entrar. (Pode cair no spam.)`;
    toast("Link mágico enviado ✉️");
  } catch (err) {
    $("#auth-status").textContent = friendlyError(err, "Não consegui enviar o link. Confere o e-mail e tenta de novo.");
  } finally {
    btn.disabled = false;
  }
});

function slugifyName(name) {
  const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20);
  return slug || "amigo";
}
$("#profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#profile-name").value.trim();
  if (!name || !state.user) return;
  const btn = $("#profile-submit");
  btn.disabled = true;
  $("#profile-status").textContent = "Criando seu perfil…";
  try {
    let profile = null;
    for (let attempt = 0; attempt < 6 && !profile; attempt++) {
      const code = `${slugifyName(name)}#${Math.floor(1000 + Math.random() * 9000)}`;
      const { data, error } = await sb.from("profiles").insert({
        id: state.user.id,
        display_name: name,
        invite_code: code,
        avatar_color: pickColor(state.user.id),
        sharing_enabled: false,
        precision_mode: "precisa",
      }).select("*").single();
      if (!error) profile = data;
      else if (error.code !== "23505") throw error; // 23505 = código repetido, tenta outro
    }
    if (!profile) throw new Error("Não consegui gerar um código único. Tenta de novo?");
    state.profile = profile;
    $("#profile-screen").hidden = true;
    toast(`Bem-vindo(a), ${name}! Seu código é ${profile.invite_code}`);
    await enterApp();
  } catch (err) {
    $("#profile-status").textContent = friendlyError(err, "Não consegui criar o perfil. Tenta de novo?");
  } finally {
    btn.disabled = false;
  }
});

$("#btn-copy-invite").addEventListener("click", async () => {
  if (!state.myInviteToken) { toast("Convite ainda carregando… tenta de novo em instantes.", true); return; }
  const link = `${location.origin}${location.pathname}?convite=${state.myInviteToken}`;
  try {
    await navigator.clipboard.writeText(link);
    toast("Link de convite copiado! Manda para seus amigos 💌");
  } catch {
    prompt("Copia seu link de convite:", link);
  }
});

$("#btn-sign-out").addEventListener("click", async () => {
  stopWatchingLocation();
  if (realtimeChannel) { await sb.removeChannel(realtimeChannel); realtimeChannel = null; }
  try { localStorage.removeItem("pb_active_circle"); } catch { /* ok */ }
  await sb.auth.signOut();
  location.reload();
});

// ---------- Simulação (só modo demo) ----------
if (mode === "demo") {
  setInterval(() => { // movimento dos amigos simulados
    mutualFriends().forEach((p) => {
      p.lat += (Math.random() - 0.5) * 0.0009;   // ~50 m por passo
      p.lng += (Math.random() - 0.5) * 0.0009;
      if (Math.random() < 0.7) p.lastSeen = Date.now();
    });
    syncMarkers(); renderPeople();
  }, 3000);
  setInterval(() => { // conversa de fundo, de vez em quando
    const friends = mutualFriends();
    if (friends.length && Math.random() < 0.5) {
      simulateIncoming(friends[Math.floor(Math.random() * friends.length)],
        REPLIES[Math.floor(Math.random() * REPLIES.length)]);
    }
  }, 45000);
}

// Reconciliação periódica no modo real: garante que pins/pedidos reflitam o
// servidor mesmo se algum evento de Realtime se perder (ex.: DELETE).
setInterval(() => {
  if (mode === "real" && state.user && state.profile && !document.hidden) scheduleReload();
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (mode === "real" && state.user && state.profile && !document.hidden) {
    scheduleReload();
    if (state.activeScreen === "chat") refreshChat().catch((err) => console.error(err));
  }
});

// ---------- Início ----------
async function init() {
  if (mode === "demo") {
    $("#demo-banner").hidden = false;
    $("#add-friend-help").textContent =
      "Adicione por nome ou código. A localização só aparece depois que a pessoa aceitar — aí vocês viram amigos mútuos e ela entra automaticamente no chat do círculo. (Aceite simulado no modo demonstração.)";
    syncSharingUI();
    renderPeople();
    renderMessages();
    initMap();
    setFollowMe(true);
    requestMyPosition({ center: true, silent: true });
    maybeShowLocationPrompt();
  } else {
    setAppVisible(false);
    try {
      await initRealMode();
    } catch (err) {
      console.error(err);
      $("#demo-banner").hidden = false;
      $("#demo-banner").textContent =
        "⚠️ Não consegui conectar ao backend. Confere o config.js e sua internet, e recarrega a página.";
    }
  }
  if ("serviceWorker" in navigator &&
      (location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname))) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* segue sem cache offline */ });
  }
}
init();
