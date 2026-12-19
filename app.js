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
};
if (mode === "demo") {
  state.me.lat = CENTER.lat;
  state.me.lng = CENTER.lng;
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
function setAppVisible(visible) {
  $("#app-main").hidden = !visible;
  $("#main-nav").hidden = !visible;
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
  if (map) return;
  if (typeof L === "undefined") { // CDN inacessível / offline
    $("#map").hidden = true;
    $("#map-fallback").hidden = false;
    renderFallbackPins();
    return;
  }
  const start = myCoordsKnown() ? state.me : CENTER;
  map = L.map("map", { zoomControl: false }).setView([start.lat, start.lng], 14);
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
    else markers.get("me").setLatLng([c.lat, c.lng]);
  }
  mutualFriends().filter(canSeeLocation).forEach((p) => {
    visible.add(p.id);
    const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, p))} de você · ` : "";
    const label = `<strong>${esc(p.name)}</strong><br>${dist}visto ${fmtSeen(p.lastSeen)}`;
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
  const pts = mutualFriends().filter(canSeeLocation)
    .concat(myCoordsKnown() && iAmSharing() ? [{ ...state.me, id: "me", color: "#0b8573" }] : []);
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
function fitMapToPeople() {
  if (!map) return;
  const pts = mutualFriends().filter(canSeeLocation).map((p) => [p.lat, p.lng]);
  if (myCoordsKnown()) pts.push([state.me.lat, state.me.lng]);
  if (pts.length > 1) map.fitBounds(pts, { padding: [48, 48], maxZoom: 15 });
  else if (pts.length === 1) map.setView(pts[0], 15);
}

// Minha localização real (só com permissão do navegador).
$("#btn-my-location").addEventListener("click", () => {
  if (!("geolocation" in navigator)) { toast("Este navegador não suporta geolocalização.", true); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      applyMyPosition(pos, { forceSend: true });
      if (map) map.setView([state.me.lat, state.me.lng], 15);
      $("#sharing-status").textContent = mode === "real" && iAmSharing()
        ? "Localização enviada para seus amigos mútuos."
        : "Usando sua localização real neste aparelho.";
    },
    () => toast(mode === "demo"
      ? "Não consegui acessar sua localização. Verifique a permissão do navegador — a simulação continua funcionando."
      : "Não consegui acessar sua localização. Verifique a permissão do navegador para este site.", true),
    { enableHighAccuracy: true, timeout: 10000 }
  );
});
function applyMyPosition(pos, { forceSend = false } = {}) {
  state.me.lat = pos.coords.latitude;
  state.me.lng = pos.coords.longitude;
  state.me.accuracy = pos.coords.accuracy ?? null;
  state.me.realLocation = true;
  syncMarkers(); renderPeople();
  if (mode === "real") maybeSendMyLocation(forceSend);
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
  return `<li>
    <div class="avatar" style="background:${p.color}">${initials(p.name)}</div>
    <div class="person-info"><strong>${esc(p.name)}</strong>
      <span class="muted small">${esc(p.code)} · ${seen}</span></div>
    ${extra || pill}
    ${p.status === "mutual" ? `<span class="dot${online ? "" : " off"}"></span>` : ""}
  </li>`;
}
function renderPeople() {
  const mutual = mutualFriends();
  const sharingMutual = mutual.filter(canSeeLocation);
  $("#map-friend-list").innerHTML = mutual.map((p) => personRow(p)).join("") ||
    (mode === "real"
      ? '<li class="muted small">Nenhum amigo compartilhando ainda. Convide alguém pelo link na aba Pessoas — a localização só aparece entre amigos mútuos que ligarem o compartilhamento.</li>'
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
  if (state.activeScreen !== "chat" && msg.from !== "me" && msg.from !== state.user?.id) {
    state.unread++; renderBadge();
  }
}
function renderMessages() {
  $("#chat-messages").innerHTML = state.messages.map((m) => {
    if (m.type === "system") return `<div class="msg system">${esc(m.text)}</div>`;
    const mine = m.from === "me" || (state.user && m.from === state.user.id);
    const senderName = m.senderName || personById(m.from)?.name ||
      state.profilesById.get(m.from)?.display_name || "Amigo";
    const who = mine ? "" : `<span class="who">${esc(senderName)}</span>`;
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
  try {
    const { data, error } = await sb.from("messages")
      .insert({ circle_id: state.activeCircleId, sender_id: state.user.id, body: text })
      .select("id, circle_id, sender_id, body, created_at").single();
    if (error) throw error;
    addMessage(rowToMessage(data));
  } catch (err) {
    $("#chat-input").value = text;
    toast(friendlyError(err, "Mensagem não enviada. Tenta de novo?"), true);
  }
});
function rowToMessage(row) {
  return {
    id: row.id, from: row.sender_id, type: "text", text: row.body,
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
  state.activeCircleId = state.activeCircleId || state.myCircleId;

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
  fitMapToPeople();
}

function syncSharingFromProfile() {
  if (!state.profile) return;
  state.sharing = {
    enabled: Boolean(state.profile.sharing_enabled),
    precision: state.profile.precision_mode || "precisa",
  };
  state.me.name = state.profile.display_name;
  syncSharingUI();
  $("#my-code").textContent = state.profile.invite_code;
  $("#account-card").hidden = false;
  $("#account-info").textContent =
    `Logado como ${state.profile.display_name} · seu código: ${state.profile.invite_code}`;
}

async function loadSocialData() {
  if (!sb || !state.user) return;
  const uid = state.user.id;
  const [profilesRes, friendshipsRes, locationsRes, membershipsRes] = await Promise.all([
    sb.from("profiles").select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode"),
    sb.from("friendships").select("requester_id, addressee_id, status, created_at")
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`),
    sb.from("locations").select("user_id, lat, lng, accuracy_m, updated_at"),
    sb.from("circle_members")
      .select("circle_id, user_id, circles(id, owner_id, name, created_at)"),
  ]);
  for (const res of [profilesRes, friendshipsRes, locationsRes, membershipsRes]) {
    if (res.error) throw res.error;
  }

  state.profilesById = new Map((profilesRes.data || []).map((p) => [p.id, p]));
  const myProfile = state.profilesById.get(uid);
  if (myProfile) { state.profile = { ...state.profile, ...myProfile }; }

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
  if (!state.circles.some((c) => c.id === state.activeCircleId)) {
    state.activeCircleId = state.myCircleId || state.circles[0]?.id || null;
  }
  renderCirclePicker();
  renderPeople();
  syncMarkers();
  await loadMessages();
}

function renderCirclePicker() {
  const picker = $("#circle-picker");
  const select = $("#circle-select");
  picker.hidden = state.circles.length <= 1;
  select.innerHTML = state.circles.map((c) => {
    const ownerName = c.owner_id === state.user?.id
      ? "Meu círculo"
      : `Círculo de ${state.profilesById.get(c.owner_id)?.display_name || "amigo"}`;
    return `<option value="${c.id}"${c.id === state.activeCircleId ? " selected" : ""}>${esc(ownerName)}</option>`;
  }).join("");
}
$("#circle-select").addEventListener("change", async (e) => {
  state.activeCircleId = e.target.value;
  state.unread = 0; renderBadge();
  renderChatMembers();
  await loadMessages();
});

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
      if (row.circle_id === state.activeCircleId) {
        addMessage(rowToMessage(row));
      } else if (state.circles.some((c) => c.id === row.circle_id)) {
        state.unread++; renderBadge();
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "circle_members" }, scheduleReload)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, (payload) => {
      const row = payload.new;
      if (!row || row.id === state.user.id) return;
      const person = personById(row.id);
      if (person) {
        person.name = row.display_name || person.name;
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
  if (mode === "real" && state.user && state.profile && !document.hidden) scheduleReload();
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
