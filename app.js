"use strict";
/*
 * Posso Buscar — PWA com dois modos:
 *
 *   MODO DEMO  (config.js vazio): amigos/mensagens simulados neste aparelho,
 *              igual ao protótipo original. Serve para mostrar a ideia.
 *   MODO REAL  (config.js preenchido): Supabase Auth (sessão persistente; link mágico no primeiro acesso e senha obrigatória logo em seguida) +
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
 * CHAT GERAL: uma conversa só para todo mundo que criar perfil, mesmo
 * sem amizade mútua entre todos (uso pessoal, só amigos do dono).
 * Entrar no chat NÃO expõe localização: localização é só entre pares
 * mútuos com compartilhamento ligado.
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
const COLORS = ["#2563a8", "#8a5a33", "#3f6f8f", "#a06a2c", "#4a5a9e", "#96613f", "#2f7f8f", "#7a4a5e"];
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
// Frescor da posição: "agora" é ao vivo; passando de 10 min é a última
// posição conhecida (ex.: a pessoa fechou o app) e o pin fica apagado.
const STALE_AFTER_MS = 10 * 60_000;
const isStale = (person) => !person?.lastSeen || Date.now() - person.lastSeen > STALE_AFTER_MS;
function freshnessText(person) {
  if (!person?.lastSeen) return "sem posição ainda";
  const seen = fmtSeen(person.lastSeen);
  return isStale(person) ? `visto ${seen} · última posição conhecida` : `visto ${seen}`;
}
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; } // ex.: cota do localStorage cheia
}

// Conta lembrada NESTE aparelho (só nome/código/e-mail, nunca senha):
// serve para a tela de login já vir preenchida e mostrar "continuar
// como fulano" em vez de parecer primeira vez toda vez.
const REMEMBERED_ACCOUNT_KEY = "pb_remembered_account";
const rememberedAccount = () => loadJSON(REMEMBERED_ACCOUNT_KEY, null);
function rememberAccount({ name, code, email } = {}) {
  const prev = rememberedAccount() || {};
  const next = {
    name: name || prev.name || null,
    code: code || prev.code || null,
    email: email || prev.email || null,
  };
  if (next.name || next.code || next.email) saveJSON(REMEMBERED_ACCOUNT_KEY, next);
  renderRememberedAccount();
}
let lastKnownSession = null;
function renderRememberedAccount() {
  const box = $("#remembered-account");
  if (!box) return;
  const acc = rememberedAccount();
  const hasSession = Boolean(lastKnownSession?.user);
  box.hidden = !(acc?.name || acc?.code || acc?.email);
  if (box.hidden) return;
  $("#remembered-title").textContent = acc.name
    ? `Continuar como ${acc.name}${acc.code ? ` (${acc.code})` : ""}`
    : "Conta lembrada neste aparelho";
  $("#remembered-detail").textContent = hasSession
    ? "Sessão ativa neste aparelho."
    : (acc.email || "");
  $("#btn-continue-session").hidden = !hasSession;
  if (acc.email) {
    if (!$("#auth-email").value) $("#auth-email").value = acc.email;
    if (!$("#auth-email-new").value) $("#auth-email-new").value = acc.email;
  }
}
function setAuthMode(modeName) {
  $$("[data-auth-mode]").forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.authMode === modeName));
  $("#auth-returning").hidden = modeName !== "returning";
  $("#auth-new").hidden = modeName !== "new";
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
  if (/invalid login credentials/i.test(msg)) return "E-mail ou senha não conferem. Se ainda não definiu sua senha, entra pelo link/código do e-mail desta vez e cria a senha logo em seguida.";
  if (/email not confirmed/i.test(msg)) return "Seu e-mail ainda não foi confirmado. Entra pelo link/código que chegou no e-mail e tenta de novo.";
  if (/password should be at least|weak password|password.*too short/i.test(msg)) return "Essa senha é curta/fraca demais. Escolhe uma com pelo menos 8 caracteres.";
  if (/same password|different from the old/i.test(msg)) return "Essa já é sua senha atual. Escolhe uma diferente para trocar.";
  if (/invalid.*email|email.*invalid/i.test(msg)) return "Esse e-mail não parece válido. Confere e tenta de novo?";
  if (/rate limit|too many/i.test(msg)) return "Muitas tentativas seguidas. Espera um pouquinho e tenta de novo.";
  if (/failed to fetch|network/i.test(msg)) return "Sem conexão com o servidor agora. Confere sua internet e tenta de novo.";
  return fallback || "Algo deu errado. Tenta de novo em instantes.";
}

// ---------- Estado ----------
const CENTER = { lat: -3.7319, lng: -38.5267 }; // Fortaleza (ponto de partida do mapa/demo)
const now = Date.now();
const basePeople = [
  { id: "maria", name: "Maria Clara", code: "maria#1234", email: "maria@exemplo.com", status: "mutual", sharing: true,
    lat: CENTER.lat + 0.008, lng: CENTER.lng + 0.006, lastSeen: now - 20_000 },
  { id: "joao", name: "João Pedro", code: "joao#7788", email: "joao@exemplo.com", status: "mutual", sharing: true,
    lat: CENTER.lat - 0.012, lng: CENTER.lng + 0.014, lastSeen: now - 90_000 },
  { id: "ana", name: "Ana Beatriz", code: "ana#2049", email: "ana@exemplo.com", status: "mutual", sharing: true,
    lat: CENTER.lat + 0.02, lng: CENTER.lng - 0.01, lastSeen: now - 5 * 60_000 },
  { id: "lucas", name: "Lucas", code: "lucas#5510", email: "lucas@exemplo.com", status: "pending_out",
    lat: null, lng: null, lastSeen: null },
  { id: "rafa", name: "Rafaela", code: "rafa#9032", email: "rafa@exemplo.com", status: "pending_in",
    lat: null, lng: null, lastSeen: null },
];
// Perfis que existem no "banco" demo mas ainda não são amigos: servem
// para testar a busca por nome/código/e-mail sem servidor.
const demoDirectory = [
  { id: "bia", name: "Beatriz Lima", code: "bia#3141", email: "bia@exemplo.com", emoji: "🦋" },
  { id: "carlos", name: "Carlos Eduardo", code: "carlos#2718", email: "carlos@exemplo.com", emoji: "⚽" },
  { id: "mariana", name: "Mariana Souza", code: "mari#1618", email: "mari@exemplo.com", emoji: "🌻" },
];
// Amigos adicionados em sessões anteriores voltam como mútuos (modo demo).
const savedAdded = loadJSON("bc_added_friends", []);
const state = {
  me: { name: "Você", lat: null, lng: null, realLocation: false },
  people: [],
  sharing: loadJSON("bc_sharing", { enabled: true, precision: "precisa" }),
  messages: [],
  customStickers: loadJSON("bc_custom_stickers", []), // demo: data URLs locais
  myStickers: [], // real: figurinhas da conta [{id,url,packName}]
  unread: 0,
  activeScreen: "mapa",
  // Modo real:
  user: null,
  profile: null,
  globalCircleId: null,   // o único chat (geral, para todo mundo com perfil)
  myInviteCode: null,
  chatMemberIds: [],      // ids de todo mundo no chat geral
  profilesById: new Map(),
  // Ajustes de uso real:
  followMe: true,         // mapa acompanha minha posição até eu arrastar
  hasCenteredOnMe: false,
  selectedPersonId: null, // amigo focado no mapa (pin destacado)
  myEmoji: null,
  myAvatarUrl: null,      // minha foto de perfil (vence meu emoji)
  contactEmojis: new Map(), // contactId -> emoji escolhido por mim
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
  state.myAvatarUrl = loadJSON("bc_avatar_photo", null);
  state.contactEmojis = new Map(Object.entries(demoEmojis.contacts || {}));
  if (state.me.lat == null) { state.me.lat = CENTER.lat; state.me.lng = CENTER.lng; }
  state.people = basePeople.concat(savedAdded.map((p) => ({
    ...p, status: "mutual", sharing: true,
    lat: CENTER.lat + (Math.random() - 0.5) * 0.03,
    lng: CENTER.lng + (Math.random() - 0.5) * 0.03,
    lastSeen: Date.now() - 60_000,
  })));
  state.messages = loadJSON("bc_messages", null) || [
    { id: "s1", from: "system", type: "system", ts: now - 3600_000,
      text: "Chat geral: todo mundo que criar perfil entra aqui automaticamente. Localização, só entre amigos mútuos. 🔒" },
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
// Prioridade do avatar de um contato: emoji que EU escolhi para ele
// vence; senão a foto de perfil dele; senão o emoji dele; senão iniciais.
// Para mim mesmo: foto > meu emoji > iniciais.
const chosenEmojiFor = (person) => state.contactEmojis.get(person?.id) || null;
const emojiFor = (person) => chosenEmojiFor(person) || person?.emoji || null;
function avatarVisual(person) {
  const chosen = chosenEmojiFor(person);
  if (chosen) return { kind: "emoji", value: chosen };
  if (person?.avatarUrl) return { kind: "photo", value: person.avatarUrl };
  if (person?.emoji) return { kind: "emoji", value: person.emoji };
  return { kind: "initials", value: initials(person?.name) };
}
function myAvatarVisual() {
  if (state.myAvatarUrl) return { kind: "photo", value: state.myAvatarUrl };
  if (state.myEmoji) return { kind: "emoji", value: state.myEmoji };
  return { kind: "initials", value: initials(state.me.name || "Você") };
}
function avatarInnerHtml(visual, alt = "") {
  return visual.kind === "photo"
    ? `<img class="avatar-img" src="${esc(visual.value)}" alt="${esc(alt)}" loading="lazy" decoding="async">`
    : esc(visual.value);
}
function avatarHtml(person, extraClass = "") {
  const visual = avatarVisual(person);
  const classes = ["avatar", visual.kind === "emoji" ? "has-emoji" : "",
    visual.kind === "photo" ? "has-photo" : "", extraClass].filter(Boolean).join(" ");
  const style = visual.kind === "photo" ? "" : ` style="background:${esc(person.color || pickColor(person.id || person.name))}"`;
  return `<span class="${classes}"${style}>${avatarInnerHtml(visual)}</span>`;
}
function myAvatarHtml(extraClass = "") {
  const visual = myAvatarVisual();
  const classes = ["avatar", visual.kind === "emoji" ? "has-emoji" : "",
    visual.kind === "photo" ? "has-photo" : "", extraClass].filter(Boolean).join(" ");
  const style = visual.kind === "photo" ? "" :
    ` style="background:${pickColor(state.user?.id || state.me.name || "me")}"`;
  return `<span class="${classes}"${style}>${avatarInnerHtml(visual)}</span>`;
}
function paintAvatarElement(el, visual, color) {
  if (!el) return;
  el.innerHTML = avatarInnerHtml(visual);
  el.style.background = visual.kind === "photo" ? "transparent" : (color || "");
  el.classList.toggle("has-emoji", visual.kind === "emoji");
  el.classList.toggle("has-photo", visual.kind === "photo");
}
// Grade curada de avatares: carinhas/personagens, animais e coisas.
// A mesma grade serve para mim e para cada contato.
const AVATAR_EMOJI_SECTIONS = [
  { title: "Carinhas", emojis: ["😀","😁","😂","🤣","😊","😍","😘","😎","🤩","🥳","😇","🙂","🙃","😉","😌","😴","🤠","🥸","😺","😸","😻","🙈","🙉","🙊","👽","🤖","🎃","👻","👾","💀"] },
  { title: "Animais", emojis: ["🦊","🐼","🐨","🦁","🐯","🐸","🐵","🐶","🐱","🐭","🐹","🐰","🦉","🦄","🐙","🦋","🐝","🐢","🐬","🐳","🦩","🦜","🦔","🦥","🦦","🐺","🦝","🐷","🐮","🐔","🐧","🦆","🦅","🦇","🐴","🦓"] },
  { title: "Coisas", emojis: ["🌸","🌻","🌈","⭐","🔥","💜","💙","💚","🧡","❤️","🍓","🍕","🎧","⚽","🎮","📚","🚀","🌙","💎","🎈","🎸","🎨","🏀","🚲","✈️","🏖️","🍀","🍩","☕","🎁","👑","⚡"] },
];
const CONTACT_EMOJIS = AVATAR_EMOJI_SECTIONS.flatMap((section) => section.emojis);

// ---------- Navegação ----------
const TITLES = { mapa: "POSSO BUSCAR", chat: "POSSO CONVERSAR", perfil: "Perfil", pessoas: "Pessoas" };
$$(".tab").forEach((tab) => tab.addEventListener("click", () => showScreen(tab.dataset.screen)));
// Fecha o teclado tirando o foco do campo (toque fora, troca de aba, busca).
function dismissKeyboard() {
  const el = document.activeElement;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) el.blur();
}
// Toque fora do campo baixa o teclado, sem bloquear botões/resultados.
// Exceção: compositor do chat (enviar/figurinhas mantêm o teclado).
document.addEventListener("pointerdown", (e) => {
  const el = document.activeElement;
  if (!el || !(el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
  if (e.target === el || el.contains(e.target)) return;
  if (el.id === "chat-input" && e.target.closest(".chat-bar")) return;
  el.blur();
}, true);
function showScreen(name) {
  dismissKeyboard();
  state.activeScreen = name;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.screen === name));
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === `screen-${name}`));
  $("#screen-title").textContent = TITLES[name];
  $("#screen-title").classList.toggle("brand-title", name === "mapa" || name === "chat");
  $("#screen-subtitle").hidden = name === "mapa" || name === "chat";
  if (name === "chat") {
    markChatRead();
    renderBadge(); scrollChat();
    if (mode === "real") refreshChat().catch((err) => console.error(err));
  }
  if (name === "mapa" && map) setTimeout(() => map.invalidateSize(), 60);
}
function totalUnread() {
  return state.unread;
}
function renderBadge() {
  const b = $("#chat-badge");
  const total = totalUnread();
  b.hidden = total === 0;
  b.textContent = total > 9 ? "9+" : String(total);
}
function chatLastReadKey() {
  return state.user ? `pb_chat_last_read_${state.user.id}` : "pb_chat_last_read_demo";
}
function markChatRead() {
  state.unread = 0;
  saveJSON(chatLastReadKey(), Date.now());
}
function setAppVisible(visible) {
  $("#app-main").hidden = !visible;
  $("#main-nav").hidden = !visible;
}

// ---------- Mapa (Leaflet + Esri Light Gray simplificado, com reserva offline) ----------
let map = null;
const markers = new Map();
let spiderLayer = null; // linhas dos pins separados visualmente (spiderfy)
function pinIcon(person, isMe) {
  const highlighted = !isMe && state.selectedPersonId === person.id;
  const stale = !isMe && isStale(person);
  const visual = isMe ? myAvatarVisual() : avatarVisual(person);
  const visualClass = visual.kind === "emoji" ? " has-emoji"
    : visual.kind === "photo" ? " has-photo" : "";
  return L.divIcon({
    className: "",
    html: `<div class="pin-avatar${isMe ? " me" : ""}${highlighted ? " highlighted" : ""}${stale ? " stale" : ""}${visualClass}" style="background:${isMe || visual.kind === "photo" ? "" : person.color}">${avatarInnerHtml(visual)}</div>`,
    iconSize: [46, 46], iconAnchor: [23, 23],
  });
}
function personPopupHtml(person) {
  const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, person))} de você · ` : "";
  return `<strong>${esc(person.name)}</strong><br>${dist}${freshnessText(person)}`;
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
  // Arrastar o mapa desliga o acompanhamento da minha posição
  // (não recentraliza sozinho).
  map.on("dragstart", () => setFollowMe(false));
  // A separação de pins próximos é calculada em pixels: ao mudar o
  // zoom (ou o tamanho da tela), ela precisa ser refeita.
  map.on("zoomend resize", () => syncMarkers());
  // Mapa simplificado estilo Find My: base cinza clarinha da Esri
  // (grátis, sem chave) + referência discreta de rótulos por cima.
  // Se os tiles falharem, cai para o OpenStreetMap padrão — o mapa
  // nunca fica em branco nem com marca d'água pedindo chave.
  const esriAttribution = 'Tiles &copy; <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
  const baseLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 16, attribution: esriAttribution });
  const labelLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 16, attribution: esriAttribution });
  let tileErrors = 0;
  let fellBackToOsm = false;
  const onTileError = () => {
    tileErrors += 1;
    if (fellBackToOsm || tileErrors < 4) return;
    fellBackToOsm = true;
    map.removeLayer(baseLayer);
    map.removeLayer(labelLayer);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
  };
  baseLayer.on("tileerror", onTileError);
  labelLayer.on("tileerror", onTileError);
  baseLayer.addTo(map);
  labelLayer.addTo(map);
  syncMarkers();
}
function sharedMyCoords() {
  // Precisão aproximada: arredonda (~1 km) ANTES de mostrar/enviar.
  if (state.sharing.precision === "aproximada") {
    return { lat: Math.round(state.me.lat * 100) / 100, lng: Math.round(state.me.lng * 100) / 100 };
  }
  return { lat: state.me.lat, lng: state.me.lng };
}
// Separação visual (spiderfy) de pins muito próximos.
//
// A entrada usa pontos em pixels da tela ({ id, x, y }); a saída diz
// onde cada pin deve ser DESENHADO. As coordenadas reais das pessoas
// nunca mudam — só a posição visual do ícone, em círculo ao redor do
// ponto real, para ninguém ficar escondido atrás de outro pin.
function computeSpiderfyPositions(entries, bounds = null) {
  const result = new Map(entries.map((e) => [e.id, {
    x: e.x, y: e.y, displaced: false, centerX: e.x, centerY: e.y,
  }]));
  if (entries.length < 2) return result;

  // Agrupa por proximidade em pixels (pin tem 46px + anel/sombra).
  const parent = entries.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  const CLOSE_PX = 54;
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const dx = entries[i].x - entries[j].x;
      const dy = entries[i].y - entries[j].y;
      if (Math.hypot(dx, dy) < CLOSE_PX) union(i, j);
    }
  }
  const groups = new Map();
  entries.forEach((entry, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(entry);
  });

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    let centerX = group.reduce((sum, e) => sum + e.x, 0) / group.length;
    let centerY = group.reduce((sum, e) => sum + e.y, 0) / group.length;
    const radius = Math.max(42, Math.min(96, 38 + group.length * 4));
    if (bounds?.width > 0 && bounds?.height > 0) {
      // Perto da borda, desloca o círculo inteiro para dentro em vez
      // de espremer os pins um contra o outro.
      const margin = 30;
      centerX = Math.min(Math.max(centerX, margin + radius),
        Math.max(margin + radius, bounds.width - margin - radius));
      centerY = Math.min(Math.max(centerY, margin + radius),
        Math.max(margin + radius, bounds.height - margin - radius));
    }
    group.forEach((entry, i) => {
      // Dois pins ficam lado a lado; três ou mais formam um círculo.
      const angle = group.length === 2
        ? (i === 0 ? Math.PI : 0)
        : -Math.PI / 2 + (i * 2 * Math.PI) / group.length;
      let x = centerX + Math.cos(angle) * radius;
      let y = centerY + Math.sin(angle) * radius;
      if (bounds?.width > 0 && bounds?.height > 0) {
        const margin = 30;
        x = Math.min(Math.max(x, margin), Math.max(margin, bounds.width - margin));
        y = Math.min(Math.max(y, margin), Math.max(margin, bounds.height - margin));
      }
      result.set(entry.id, { x, y, displaced: true, centerX, centerY });
    });
  }
  return result;
}
function bindMarkerClick(marker, id) {
  if (marker._pbClickBound) return;
  marker._pbClickBound = true;
  marker.on("click", () => {
    if (id === "me") return;
    state.selectedPersonId = id;
    setFollowMe(false);
    renderMapPersonCard();
    syncMarkers();
    markers.get(id)?.openPopup();
  });
}
function syncMarkers() {
  if (!map) { renderFallbackPins(); return; }
  const visible = new Set();
  const entries = [];

  // Meu pin: no demo, só compartilhando; no real, sempre que eu souber onde
  // estou (é só para mim — quem recebe é controlado pelo servidor).
  const showMe = myCoordsKnown() && (mode === "real" ? state.me.realLocation : iAmSharing());
  if (showMe) {
    const c = mode === "real" ? state.me : sharedMyCoords();
    entries.push({ id: "me", person: state.me, isMe: true, lat: c.lat, lng: c.lng });
  }
  mutualFriends().filter(canSeeLocation).forEach((p) => {
    entries.push({ id: p.id, person: p, isMe: false, lat: p.lat, lng: p.lng });
  });

  const mapSize = map.getSize();
  const pixelEntries = entries.map((entry) => {
    const point = map.latLngToContainerPoint([entry.lat, entry.lng]);
    return { ...entry, x: point.x, y: point.y };
  });
  const positions = (mapSize.x > 0 && mapSize.y > 0)
    ? computeSpiderfyPositions(pixelEntries, { width: mapSize.x, height: mapSize.y })
    : new Map(pixelEntries.map((e) => [e.id, { x: e.x, y: e.y, displaced: false }]));

  if (!spiderLayer) spiderLayer = L.layerGroup().addTo(map);
  spiderLayer.clearLayers();

  for (const entry of pixelEntries) {
    visible.add(entry.id);
    const pos = positions.get(entry.id);
    const displayLatLng = pos?.displaced
      ? map.containerPointToLatLng(L.point(pos.x, pos.y))
      : L.latLng(entry.lat, entry.lng);
    const label = entry.isMe ? "Você" : personPopupHtml(entry.person);
    const zIndexOffset = state.selectedPersonId === entry.id ? 1000 : (entry.isMe ? 500 : 0);

    if (pos?.displaced) {
      L.polyline([[entry.lat, entry.lng], displayLatLng], {
        color: "#2563a8", weight: 2, opacity: 0.55,
        dashArray: "3 5", interactive: false,
      }).addTo(spiderLayer);
      L.circleMarker([entry.lat, entry.lng], {
        radius: 4, color: "#fffaf0", weight: 2,
        fillColor: "#2563a8", fillOpacity: 1, interactive: false,
      }).addTo(spiderLayer);
    }

    if (!markers.has(entry.id)) {
      const marker = L.marker(displayLatLng, {
        icon: pinIcon(entry.person, entry.isMe), zIndexOffset,
      }).addTo(map).bindPopup(label);
      bindMarkerClick(marker, entry.id);
      markers.set(entry.id, marker);
    } else {
      const marker = markers.get(entry.id);
      marker.setLatLng(displayLatLng);
      marker.setIcon(pinIcon(entry.person, entry.isMe));
      marker.setPopupContent(label);
      marker.setZIndexOffset(zIndexOffset);
      bindMarkerClick(marker, entry.id);
    }
  }
  for (const [id, marker] of markers) {
    if (!visible.has(id)) { marker.remove(); markers.delete(id); }
  }
}
function renderFallbackPins() {
  const box = $("#fallback-pins");
  if (!box || $("#map-fallback").hidden) return;
  const pts = mutualFriends().filter(canSeeLocation)
    .concat(myCoordsKnown() && iAmSharing() ? [{ ...state.me, id: "me", color: "#2563a8" }] : []);
  if (!pts.length) { box.innerHTML = ""; return; }
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const span = (arr) => Math.max(...arr) - Math.min(...arr) || 0.01;
  const width = box.clientWidth || 360;
  const height = box.clientHeight || 420;
  const pixelPts = pts.map((p) => {
    const xPct = 12 + ((p.lng - Math.min(...lngs)) / span(lngs)) * 76;
    const yPct = 88 - ((p.lat - Math.min(...lats)) / span(lats)) * 68;
    return { ...p, xPct, yPct, x: (xPct / 100) * width, y: (yPct / 100) * height };
  });
  const positions = computeSpiderfyPositions(pixelPts, { width, height });
  box.innerHTML = pixelPts.map((p) => {
    const pos = positions.get(p.id);
    const dx = Math.round((pos?.x ?? p.x) - p.x);
    const dy = Math.round((pos?.y ?? p.y) - p.y);
    const transform = pos?.displaced
      ? `transform:translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px));`
      : "";
    const visual = p.id === "me" ? myAvatarVisual() : avatarVisual(p);
    const visualClass = visual.kind === "emoji" ? " has-emoji"
      : visual.kind === "photo" ? " has-photo" : "";
    const highlighted = state.selectedPersonId === p.id;
    const stale = p.id !== "me" && isStale(p);
    return `<div class="fallback-pin${highlighted ? " highlighted" : ""}" data-fallback-person="${esc(p.id)}" style="left:${p.xPct}%;top:${p.yPct}%;${transform}">
      <div class="pin-avatar${highlighted ? " highlighted" : ""}${stale ? " stale" : ""}${visualClass}" style="background:${visual.kind === "photo" ? "" : p.color};margin:0 auto">${avatarInnerHtml(visual)}</div></div>`;
  }).join("");
  box.querySelectorAll("[data-fallback-person]").forEach((el) => {
    el.addEventListener("click", () => {
      const id = el.dataset.fallbackPerson;
      if (id === "me") return;
      state.selectedPersonId = id;
      setFollowMe(false);
      renderMapPersonCard();
      renderFallbackPins();
    });
  });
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
  // O nome do botão não muda: o estado ativo é o preenchimento azul.
  $("#btn-my-location-label").textContent = "Minha localização";
  btn.title = on ? "Minha localização (centralizado)" : "Minha localização";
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
  renderMapPersonCard(); syncMarkers();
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
  // Na abertura (e enquanto o acompanhamento estiver ligado), o mapa abre em mim.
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
    renderMapPersonCard();
    toast(person.status === "mutual"
      ? `${person.name} não está compartilhando a localização agora.`
      : `${person.name} ainda não é seu amigo mútuo — sem localização por enquanto.`, true);
    return;
  }
  state.selectedPersonId = id;
  setFollowMe(false); // focar num amigo pausa o acompanhamento
  showScreen("mapa");
  syncMarkers(); renderMapPersonCard();
  if (map) {
    const zoom = Math.max(map.getZoom(), 16);
    map.flyTo([person.lat, person.lng], zoom, { duration: 0.8 });
    setTimeout(() => markers.get(id)?.openPopup(), 850);
  } else {
    renderFallbackPins();
    const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, person))} de você · ` : "";
    toast(`${person.name}: ${dist}${freshnessText(person)}.`);
  }
}
function renderMapPersonCard() {
  const card = $("#map-person-card");
  const person = state.selectedPersonId ? personById(state.selectedPersonId) : null;
  if (!person) { card.hidden = true; return; }
  card.hidden = false;
  paintAvatarElement($("#map-person-avatar"), avatarVisual(person), person.color);
  $("#map-person-name").textContent = person.name;
  $("#map-person-detail").textContent = canSeeLocation(person)
    ? `${myCoordsKnown() ? fmtDistance(haversineKm(state.me, person)) + " de você · " : ""}${freshnessText(person)}`
    : (person.status === "mutual"
        ? "Não está compartilhando a localização agora"
        : "Ainda não é seu amigo mútuo");
  const pedirBtn = $("#btn-pedir-atualizacao-card");
  if (pedirBtn) {
    const show = person.status === "mutual" && person.sharing;
    pedirBtn.hidden = !show;
    if (show) {
      const fresh = person.lastSeen && Date.now() - person.lastSeen < FRESH_ENOUGH_MS;
      const lastAsk = Number(loadJSON(`pb_pedir_${person.id}`, 0)) || 0;
      const cooling = Date.now() - lastAsk < PEDIR_COOLDOWN_MS;
      pedirBtn.disabled = Boolean(fresh || cooling);
      pedirBtn.textContent = fresh ? "Atualizado agora"
        : cooling ? "Pedido enviado" : "Pedir atualização";
    }
  }
}
$("#btn-close-person-card").addEventListener("click", () => {
  state.selectedPersonId = null;
  renderMapPersonCard(); syncMarkers();
});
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

// ---------- Notificações (Web Push) e "pedir atualização" ----------
// No iPhone, Web Push só funciona com o PWA adicionado à tela inicial,
// aberto pelo ícone e com permissão concedida por toque do usuário.
// Nunca pedimos permissão sem toque. Quem recebe a notificação toca
// nela, o app abre e a localização atualiza na hora (se compartilhando).
const isStandaloneApp = () =>
  window.matchMedia?.("(display-mode: standalone)").matches ||
  window.navigator.standalone === true;
const isNativeApp = () => Boolean(window.Capacitor?.isNativePlatform?.());
const isNativeAndroid = () =>
  isNativeApp() && window.Capacitor?.getPlatform?.() === "android";
const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

let swRegistrationPromise = null;
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!(location.protocol === "https:" ||
        ["localhost", "127.0.0.1"].includes(location.hostname) || isNativeApp())) {
    return Promise.resolve(null);
  }
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker.register("sw.js")
      .catch((err) => { console.error("Service worker não registrou:", err); return null; });
  }
  return swRegistrationPromise;
}
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function renderNotificationsCard() {
  const status = $("#notifications-status");
  const btnOn = $("#btn-enable-notifications");
  const btnOff = $("#btn-disable-notifications");
  if (!status || !btnOn || !btnOff) return;
  if (mode === "demo") {
    status.textContent = "Simulado na demonstração.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  if (isNativeAndroid()) {
    status.textContent = "No Android, sua localização já fica sempre ligada.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  if (!pushSupported()) {
    status.textContent = "Adicione à tela inicial e abra pelo ícone.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  if (!isStandaloneApp() && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
    status.textContent = "Abra pelo ícone da tela inicial para ativar.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  if (!CONFIG.vapidPublicKey) {
    status.textContent = "Notificações ainda não configuradas.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  if (Notification.permission === "denied") {
    status.textContent = "Bloqueadas nos ajustes do aparelho.";
    btnOn.disabled = true; btnOff.hidden = true;
    return;
  }
  let subscription = null;
  try {
    const reg = await registerServiceWorker();
    subscription = reg ? await reg.pushManager.getSubscription() : null;
  } catch { /* segue como não assinado */ }
  if (Notification.permission === "granted" && subscription) {
    status.textContent = "Ativadas neste aparelho ✅";
    btnOn.hidden = true; btnOff.hidden = false;
  } else {
    status.textContent = Notification.permission === "granted"
      ? "Toque para concluir a ativação."
      : "Desativadas neste aparelho.";
    btnOn.hidden = false; btnOn.disabled = false; btnOff.hidden = true;
  }
}

async function savePushSubscription(subscription) {
  if (mode !== "real" || !sb || !state.user || !subscription) return;
  const json = subscription.toJSON();
  const { error } = await sb.from("push_subscriptions").upsert({
    user_id: state.user.id,
    endpoint: json.endpoint,
    p256dh: json.keys?.p256dh,
    auth: json.keys?.auth,
    user_agent: navigator.userAgent.slice(0, 300),
    updated_at: new Date().toISOString(),
  }, { onConflict: "endpoint" });
  if (error) throw error;
}
// Ao abrir já logado: se a permissão já foi concedida antes, garante a
// assinatura salva no servidor (endpoint pode ter rotacionado). Sem
// pedir permissão nova — isso só acontece no botão do Perfil.
async function syncPushSubscription() {
  if (mode !== "real" || !pushSupported() || isNativeAndroid()) return;
  if (Notification.permission !== "granted") { renderNotificationsCard(); return; }
  try {
    const reg = await registerServiceWorker();
    const subscription = reg ? await reg.pushManager.getSubscription() : null;
    if (subscription) await savePushSubscription(subscription);
  } catch (err) { console.error("Não consegui sincronizar a assinatura push:", err); }
  renderNotificationsCard();
}
$("#btn-enable-notifications")?.addEventListener("click", async () => {
  const btn = $("#btn-enable-notifications");
  btn.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      toast("Sem permissão de notificação, o pedido de atualização não chega neste aparelho.", true);
      await renderNotificationsCard();
      return;
    }
    const reg = await registerServiceWorker();
    if (!reg) throw new Error("service worker indisponível");
    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(CONFIG.vapidPublicKey),
      });
    }
    await savePushSubscription(subscription);
    toast("Notificações ativadas 🔔");
  } catch (err) {
    toast(friendlyError(err, "Não consegui ativar as notificações. Se o banco ainda não foi atualizado (migration-004), avisa o Vitor."), true);
  } finally {
    btn.disabled = false;
    renderNotificationsCard();
  }
});
$("#btn-disable-notifications")?.addEventListener("click", async () => {
  try {
    const reg = await registerServiceWorker();
    const subscription = reg ? await reg.pushManager.getSubscription() : null;
    if (subscription) {
      if (mode === "real" && sb) {
        await sb.from("push_subscriptions").delete().eq("endpoint", subscription.endpoint);
      }
      await subscription.unsubscribe();
    }
    toast("Notificações desativadas neste aparelho.");
  } catch (err) {
    toast(friendlyError(err, "Não consegui desativar agora. Tenta de novo?"), true);
  }
  renderNotificationsCard();
});

// "Pedir atualização": só para amigo mútuo com compartilhamento ligado.
// Trava anti-spam no cliente (1 pedido por pessoa a cada 2 min); o
// servidor (Edge Function) confere mútuo/compartilhamento de novo e
// também limita a frequência.
const PEDIR_COOLDOWN_MS = 2 * 60_000;
const FRESH_ENOUGH_MS = 2 * 60_000;
function pedirButtonHtml(p) {
  if (p.status !== "mutual" || !p.sharing) return "";
  const fresh = p.lastSeen && Date.now() - p.lastSeen < FRESH_ENOUGH_MS;
  const lastAsk = Number(loadJSON(`pb_pedir_${p.id}`, 0)) || 0;
  const cooling = Date.now() - lastAsk < PEDIR_COOLDOWN_MS;
  if (fresh) {
    return `<button class="ghost pedir-btn" type="button" disabled title="A posição já está atualizada" aria-label="Posição de ${esc(p.name)} já atualizada">✓ Agora</button>`;
  }
  return `<button class="ghost pedir-btn" type="button" data-pedir="${p.id}" ${cooling ? "disabled" : ""} aria-label="Pedir atualização da localização de ${esc(p.name)}">${cooling ? "✓ Pedido" : "↻ Atualizar"}</button>`;
}
async function pedirAtualizacao(person) {
  if (!person) return;
  if (mode === "demo") {
    saveJSON(`pb_pedir_${person.id}`, Date.now());
    toast(`Pedido enviado para ${person.name} (simulação) 🔔`);
    renderPeople();
    return;
  }
  saveJSON(`pb_pedir_${person.id}`, Date.now());
  renderPeople(); renderMapPersonCard();
  try {
    const { data, error } = await sb.functions.invoke("pedir-atualizacao", {
      body: { target_id: person.id },
    });
    if (error) {
      let reason = null;
      try { reason = (await error.context?.json())?.reason; } catch { /* sem corpo */ }
      if (reason === "rate_limited") {
        toast(`Calma 😅 Você já pediu a atualização de ${person.name} há pouco. Espera um pouquinho.`, true);
      } else if (reason === "not_mutual") {
        toast(`${person.name} não é seu amigo mútuo — sem pedido de localização.`, true);
      } else if (reason === "not_sharing") {
        toast(`${person.name} não está compartilhando a localização agora.`, true);
      } else {
        throw error;
      }
      return;
    }
    if (data?.sent > 0) {
      toast(`Pedido enviado para ${person.name} 🔔 Quando ela tocar na notificação, a posição atualiza aqui.`);
    } else if (data?.reason === "no_subscription") {
      toast(`${person.name} ainda não ativou as notificações no app (Perfil → Notificações, com o app na tela inicial).`, true);
    } else {
      toast("Pedido registrado, mas nenhuma notificação foi entregue agora.", true);
    }
  } catch (err) {
    toast(friendlyError(err, "Não consegui enviar o pedido. A função de notificações pode ainda não estar publicada — avisa o Vitor."), true);
  } finally {
    renderPeople(); renderMapPersonCard();
  }
}
$("#btn-pedir-atualizacao-card")?.addEventListener("click", () => {
  pedirAtualizacao(personById(state.selectedPersonId));
});

// Chegou pelo toque na notificação (?atualizar=1 ou mensagem do SW):
// atualiza minha posição na hora, se eu estiver compartilhando.
function handleUpdateRequestArrival() {
  if (!iAmSharing()) {
    toast("Um amigo pediu sua atualização, mas seu compartilhamento está desligado/pausado. Ligue no Perfil se quiser compartilhar.");
    return;
  }
  toast("Atualizando sua localização para seus amigos mútuos 📍");
  if (mode === "real") startWatchingLocation();
  requestMyPosition({ center: false, silent: false });
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "pedir-atualizacao") handleUpdateRequestArrival();
  });
}
const arrivedFromNotification =
  new URLSearchParams(location.search).get("atualizar") === "1";
if (arrivedFromNotification) {
  const params = new URLSearchParams(location.search);
  params.delete("atualizar");
  history.replaceState(null, "",
    location.pathname + (params.toString() ? `?${params}` : "") + location.hash);
}

// ---------- Android nativo (Capacitor): localização sempre ligada ----------
// Só roda dentro do APK Android. No navegador/PWA, nada muda: quem
// manda é o watchPosition comum, com o app aberto.
let nativeWatcherId = null;
let nativeLastSentAt = 0;
let nativeLastSentCoords = null;
function nativeBackgroundGeolocation() {
  try {
    return window.Capacitor?.registerPlugin?.("BackgroundGeolocation") ||
      window.Capacitor?.Plugins?.BackgroundGeolocation || null;
  } catch { return null; }
}
function nativeHttp() {
  return window.Capacitor?.Plugins?.CapacitorHttp || null;
}
// Token da sessão guardada pelo supabase-js; renova via HTTP nativo se
// tiver vencido em segundo plano. Se a renovação falhar (ex.: refresh
// token revogado), a posição volta a enviar ao reabrir o app e logar.
async function nativeAccessToken() {
  try {
    const raw = localStorage.getItem("posso-buscar-auth");
    const session = raw ? JSON.parse(raw) : null;
    if (!session?.access_token) return null;
    if (session.expires_at && session.expires_at * 1000 > Date.now() + 60_000) {
      return session.access_token;
    }
    const http = nativeHttp();
    if (!http || !session.refresh_token) return session.access_token;
    const res = await http.post({
      url: `${CONFIG.supabaseUrl}/auth/v1/token?grant_type=refresh_token`,
      headers: { apikey: CONFIG.supabaseAnonKey, "Content-Type": "application/json" },
      data: { refresh_token: session.refresh_token },
    });
    const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
    if (res.status >= 200 && res.status < 300 && data?.access_token) {
      localStorage.setItem("posso-buscar-auth", JSON.stringify({ ...session, ...data }));
      return data.access_token;
    }
    return session.access_token;
  } catch (err) {
    console.error("Token nativo:", err);
    return null;
  }
}
async function sendNativeLocation(coords, accuracy) {
  if (mode !== "real" || !state.user || !iAmSharing()) return;
  const nowMs = Date.now();
  // Bateria: envia no máximo a cada 5 min parado, ou ao andar ~75 m
  // (o distanceFilter do watcher já limita os callbacks).
  if (nativeLastSentCoords &&
      haversineKm(nativeLastSentCoords, coords) < 0.075 &&
      nowMs - nativeLastSentAt < 5 * 60_000) return;
  const http = nativeHttp();
  const token = await nativeAccessToken();
  if (!http || !token) { maybeSendMyLocation(true); return; }
  const shared = state.sharing.precision === "aproximada"
    ? { lat: Math.round(coords.lat * 100) / 100, lng: Math.round(coords.lng * 100) / 100 }
    : coords;
  try {
    const res = await http.post({
      url: `${CONFIG.supabaseUrl}/rest/v1/locations?on_conflict=user_id`,
      headers: {
        apikey: CONFIG.supabaseAnonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      data: {
        user_id: state.user.id,
        lat: shared.lat,
        lng: shared.lng,
        accuracy_m: state.sharing.precision === "aproximada"
          ? Math.max(accuracy || 0, 1000) : accuracy,
        updated_at: new Date().toISOString(),
      },
    });
    if (res.status >= 200 && res.status < 300) {
      nativeLastSentAt = nowMs;
      nativeLastSentCoords = coords;
    } else {
      console.error("Envio nativo de localização falhou:", res.status, res.data);
    }
  } catch (err) {
    console.error("Envio nativo de localização:", err);
  }
}
async function startNativeWatcher() {
  if (!isNativeAndroid() || nativeWatcherId !== null) return;
  const plugin = nativeBackgroundGeolocation();
  if (!plugin) { console.warn("Plugin de localização em segundo plano indisponível."); return; }
  try {
    nativeWatcherId = await plugin.addWatcher({
      backgroundTitle: "Posso Buscar",
      backgroundMessage: "Compartilhando sua localização com amigos mútuos. Toque para abrir.",
      requestPermissions: true,
      stale: false,
      distanceFilter: 75,
    }, (location, error) => {
      if (error) {
        console.error("Localização em segundo plano:", error);
        if (error.code === "NOT_AUTHORIZED") {
          toast("Permita a localização “o tempo todo” nos ajustes do Android para compartilhar com o app fechado.", true);
        }
        return;
      }
      if (!location || !iAmSharing()) return;
      state.me.lat = location.latitude;
      state.me.lng = location.longitude;
      state.me.accuracy = location.accuracy ?? null;
      state.me.realLocation = true;
      saveJSON("pb_last_coords", { lat: state.me.lat, lng: state.me.lng });
      sendNativeLocation(
        { lat: location.latitude, lng: location.longitude }, location.accuracy ?? null);
      if (!document.hidden) { syncMarkers(); renderPeople(); }
    });
  } catch (err) {
    console.error("Não consegui iniciar a localização em segundo plano:", err);
    nativeWatcherId = null;
  }
}
async function stopNativeWatcher() {
  if (nativeWatcherId === null) return;
  const plugin = nativeBackgroundGeolocation();
  const id = nativeWatcherId;
  nativeWatcherId = null;
  nativeLastSentCoords = null;
  try { await plugin?.removeWatcher({ id }); } catch { /* já parado */ }
}

// ---------- Pessoas ----------
function personRow(p, extra, opts = {}) {
  let seen;
  if (canSeeLocation(p)) {
    const dist = myCoordsKnown() ? `${fmtDistance(haversineKm(state.me, p))} · ` : "";
    seen = `${dist}${freshnessText(p)}`;
  } else if (p.status === "mutual") {
    seen = "Sem compartilhar agora";
  } else if (p.status === "pending_out") {
    seen = "Aguardando aceite";
  } else {
    seen = "Quer te adicionar";
  }
  // Sem selo "Mútuo": se a localização aparece, já é mútuo.
  const pill = p.status === "mutual"
    ? ""
    : '<span class="pill">Pendente</span>';
  const online = p.status === "mutual" && canSeeLocation(p) && !isStale(p);
  return `<li>
    <button type="button" class="person-main" data-focus="${p.id}" aria-label="Ver onde ${esc(p.name)} está">
      ${avatarHtml(p)}
      <span class="person-info"><strong>${esc(p.name)}</strong>
        <span class="muted small">${opts.showCode ? esc(p.code) + " · " : ""}${seen}</span></span>
    </button>
    ${pedirButtonHtml(p)}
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
    `<span class="person-actions">` +
    `<button class="ghost danger" data-remove="${p.id}">Remover</button></span>`,
    { showCode: true })).join("") ||
    '<li class="muted small">Nenhum amigo mútuo ainda.</li>';
  $("#pending-list").innerHTML = state.people
    .filter((p) => p.status !== "mutual")
    .map((p) => personRow(p, p.status === "pending_in"
      ? `<span class="person-actions"><button class="primary" data-accept="${p.id}">Aceitar</button>` +
        `<button class="ghost danger" data-decline="${p.id}">Recusar</button></span>`
      : `<span class="person-actions"><span class="pill">Pendente</span>` +
        `<button class="ghost danger" data-decline="${p.id}">Cancelar</button></span>`,
      { showCode: true }))
    .join("") || '<li class="muted small">Nenhum convite pendente.</li>';
  $$("#pending-list [data-accept]").forEach((btn) =>
    btn.addEventListener("click", () => acceptFriend(btn.dataset.accept)));
  $$("[data-decline]").forEach((btn) =>
    btn.addEventListener("click", () => removeFriend(btn.dataset.decline)));
  $$("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", () => removeFriend(btn.dataset.remove)));
  $$("#map-friend-list [data-focus], #mutual-list [data-focus], #pending-list [data-focus]")
    .forEach((btn) => btn.addEventListener("click", () => focusPerson(btn.dataset.focus)));
  $$("[data-pedir]").forEach((btn) =>
    btn.addEventListener("click", () => pedirAtualizacao(personById(btn.dataset.pedir))));
 
  renderMapPersonCard();
  renderEmojiContacts();
  renderChatMembers();
  // Mantém os botões da busca em dia (aceitar/remover/pedido novo).
  renderFriendSearchResults();
  // E a sheet de perfil aberta pelo chat, se estiver aberta.
  renderPersonProfile();
}
function renderChatMembers() {
  const el = $("#chat-members");
  if (mode === "demo") {
    const names = ["Você", ...state.people.map((p) => p.name)];
    el.textContent = `· ${names.length} ${names.length === 1 ? "pessoa" : "pessoas"}`;
    el.title = names.join(", ");
    return;
  }
  const ids = state.chatMemberIds.length
    ? state.chatMemberIds
    : [...state.profilesById.keys()];
  const names = ids.map((id) =>
    id === state.user?.id ? "Você" : (state.profilesById.get(id)?.display_name || "Amigo"));
  const count = names.length;
  el.textContent = count
    ? `· ${count} ${count === 1 ? "pessoa" : "pessoas"}`
    : "";
  el.title = names.join(", ");
}

// ---------- Emojis dos contatos (aba Perfil) ----------
function renderEmojiContacts() {
  const box = $("#emoji-contacts");
  if (!box) return;
  const mutual = mutualFriends();
  box.innerHTML = mutual.map((p) => {
    const chosen = chosenEmojiFor(p);
    const status = chosen ? `Emoji escolhido: ${chosen}`
      : p.avatarUrl ? "Foto de perfil"
      : p.emoji ? `Emoji dele(a): ${p.emoji}` : "Iniciais";
    return `<li>
      ${avatarHtml(p)}
      <span class="person-info"><strong>${esc(p.name)}</strong>
        <span class="muted small">${esc(status)}</span></span>
      <button class="ghost" type="button" data-emoji-for="${p.id}">Trocar</button>
    </li>`;
  }).join("") || '<li class="muted small">Quando você tiver amigos mútuos, dá para escolher um avatar para cada um aqui.</li>';
  $$("#emoji-contacts [data-emoji-for]").forEach((btn) =>
    btn.addEventListener("click", () => openEmojiPicker(btn.dataset.emojiFor)));
  // Meu emoji no topo do Perfil
  paintAvatarElement($("#btn-my-emoji"), myAvatarVisual(),
    pickColor(state.user?.id || state.me.name || "me"));
  const nameEl = $("#profile-my-name");
  if (nameEl) nameEl.textContent = state.profile?.display_name || state.me.name || "Você";
  const codeEl = $("#profile-my-code");
  if (codeEl) codeEl.textContent = state.profile?.invite_code || $("#my-code")?.textContent || "—";
}
let pendingAvatarPhoto = null; // { blob, previewUrl } aguardando confirmação

function renderAvatarPhotoBox() {
  const isMe = state.emojiTargetId === "me";
  const box = $("#avatar-photo-box");
  if (!box) return;
  box.hidden = !isMe;
  if (!isMe) return;
  const visual = pendingAvatarPhoto
    ? { kind: "photo", value: pendingAvatarPhoto.previewUrl }
    : myAvatarVisual();
  paintAvatarElement($("#avatar-photo-preview"), visual,
    pickColor(state.user?.id || state.me.name || "me"));
  $("#btn-remove-photo").hidden = !state.myAvatarUrl || Boolean(pendingAvatarPhoto);
  $("#avatar-photo-confirm").hidden = !pendingAvatarPhoto;
  $("#btn-choose-photo").textContent = pendingAvatarPhoto ? "Trocar imagem" : "Escolher foto";
}
function openEmojiPicker(targetId) {
  state.emojiTargetId = targetId;
  pendingAvatarPhoto = null;
  const person = targetId === "me" ? null : personById(targetId);
  const selected = targetId === "me" ? state.myEmoji : chosenEmojiFor(person);
  $("#emoji-modal-title").textContent = targetId === "me" ? "Meu avatar" : `Avatar de ${person?.name || "contato"}`;
  $("#emoji-modal-subtitle").textContent = targetId === "me"
    ? "Foto ou emoji — aparece no pin, nas listas e no chat."
    : "Só você vê essa escolha. Ela vale mais que a foto dele(a).";
  $("#btn-clear-emoji").textContent = targetId === "me" ? "Remover emoji" : "Remover escolha";
  renderAvatarPhotoBox();
  $("#emoji-grid").innerHTML = AVATAR_EMOJI_SECTIONS.map((section) => `
    <div class="emoji-section">
      <h3>${esc(section.title)}</h3>
      <div class="emoji-grid">${section.emojis.map((emoji) =>
        `<button type="button" class="emoji-cell${emoji === selected ? " selected" : ""}" data-emoji="${emoji}" aria-label="Escolher ${emoji}" aria-pressed="${emoji === selected}">${emoji}</button>`).join("")}
      </div>
    </div>`).join("");
  $$("#emoji-grid [data-emoji]").forEach((btn) =>
    btn.addEventListener("click", () => saveEmojiChoice(btn.dataset.emoji)));
  $("#emoji-modal").hidden = false;
}
function closeEmojiPicker() {
  $("#emoji-modal").hidden = true;
  state.emojiTargetId = null;
  pendingAvatarPhoto = null;
  const input = $("#avatar-photo-input");
  if (input) input.value = "";
}
$("#btn-close-emoji").addEventListener("click", closeEmojiPicker);
$("#btn-clear-emoji").addEventListener("click", () => saveEmojiChoice(null));
$("#btn-my-emoji").addEventListener("click", () => openEmojiPicker("me"));
$("#btn-choose-emoji-profile")?.addEventListener("click", () => openEmojiPicker("me"));
$("#btn-choose-photo-profile")?.addEventListener("click", () => {
  openEmojiPicker("me");
  $("#avatar-photo-input")?.click();
});
$("#emoji-modal").addEventListener("click", (e) => { if (e.target.id === "emoji-modal") closeEmojiPicker(); });

// Foto de perfil: recorte quadrado central + 512×512 JPEG no cliente,
// para caber folgado no plano grátis (bucket limita a 1 MB também).
async function prepareAvatarPhoto(file) {
  if (!file?.type?.startsWith("image/")) throw new Error("Escolhe uma imagem, por favor.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Essa imagem é grande demais (máx. 20 MB).");
  let bitmap = null;
  let objectUrl = null;
  try {
    if ("createImageBitmap" in window) {
      try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
      catch { bitmap = await createImageBitmap(file); }
    } else {
      objectUrl = URL.createObjectURL(file);
      bitmap = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Não consegui abrir essa imagem."));
        img.src = objectUrl;
      });
    }
    const sourceW = bitmap.width || bitmap.naturalWidth;
    const sourceH = bitmap.height || bitmap.naturalHeight;
    const side = Math.min(sourceW, sourceH);
    const sx = Math.round((sourceW - side) / 2);
    const sy = Math.round((sourceH - side) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fffaf0";
    ctx.fillRect(0, 0, 512, 512);
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, 512, 512);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("Não consegui preparar essa imagem.");
    const previewUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Não consegui mostrar a prévia."));
      reader.readAsDataURL(blob);
    });
    return { blob, previewUrl };
  } finally {
    bitmap?.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
function avatarStoragePathFromUrl(url) {
  const marker = "/storage/v1/object/public/avatars/";
  const index = String(url || "").indexOf(marker);
  if (index < 0) return null;
  return decodeURIComponent(String(url).slice(index + marker.length).split(/[?#]/)[0]);
}
async function deleteAvatarFile(url) {
  const path = avatarStoragePathFromUrl(url);
  if (!path || mode !== "real" || !sb) return;
  const { error } = await sb.storage.from("avatars").remove([path]);
  if (error) console.error("Não consegui apagar a foto antiga:", error);
}
function refreshAvatarViews() {
  renderPeople();
  syncMarkers();
  renderMessages();
  renderAvatarPhotoBox();
}
async function saveAvatarPhoto() {
  if (!pendingAvatarPhoto) return;
  const { blob, previewUrl } = pendingAvatarPhoto;
  const confirmBtn = $("#btn-confirm-photo");
  confirmBtn.disabled = true;
  confirmBtn.textContent = "Enviando…";
  try {
    if (mode === "demo") {
      state.myAvatarUrl = previewUrl; // data URL local, sem servidor
      saveJSON("bc_avatar_photo", previewUrl);
    } else {
      if (!state.user) throw new Error("Você precisa estar logado para trocar a foto.");
      const oldUrl = state.myAvatarUrl;
      // Pasta do dono ({user_id}/...): é o que a política do bucket exige.
      const path = `${state.user.id}/avatar-${Date.now()}.jpg`;
      const { error: uploadError } = await sb.storage.from("avatars")
        .upload(path, blob, { contentType: "image/jpeg", cacheControl: "3600", upsert: false });
      if (uploadError) throw uploadError;
      const { data } = sb.storage.from("avatars").getPublicUrl(path);
      const publicUrl = data?.publicUrl;
      if (!publicUrl) throw new Error("Upload feito, mas não consegui pegar o link da foto.");
      const { error: updateError } = await sb.from("profiles")
        .update({ avatar_url: publicUrl }).eq("id", state.user.id);
      if (updateError) {
        await deleteAvatarFile(publicUrl);
        throw updateError;
      }
      state.myAvatarUrl = publicUrl;
      if (state.profile) state.profile.avatar_url = publicUrl;
      if (oldUrl && oldUrl !== publicUrl) await deleteAvatarFile(oldUrl);
    }
    pendingAvatarPhoto = null;
    toast("Foto de perfil atualizada! 📸");
    refreshAvatarViews();
  } catch (err) {
    toast(friendlyError(err,
      "Não consegui salvar a foto. Se o banco ainda não foi atualizado (migration-005), avisa o Vitor."), true);
  } finally {
    confirmBtn.disabled = false;
    confirmBtn.textContent = "Usar esta foto";
    renderAvatarPhotoBox();
  }
}
async function removeAvatarPhoto() {
  const oldUrl = state.myAvatarUrl;
  if (!oldUrl) return;
  const btn = $("#btn-remove-photo");
  btn.disabled = true;
  try {
    if (mode === "demo") {
      state.myAvatarUrl = null;
      saveJSON("bc_avatar_photo", null);
    } else {
      const { error } = await sb.from("profiles")
        .update({ avatar_url: null }).eq("id", state.user.id);
      if (error) throw error;
      state.myAvatarUrl = null;
      if (state.profile) state.profile.avatar_url = null;
      await deleteAvatarFile(oldUrl);
    }
    pendingAvatarPhoto = null;
    toast("Foto removida. Voltou para o emoji/iniciais.");
    refreshAvatarViews();
  } catch (err) {
    toast(friendlyError(err,
      "Não consegui remover a foto. Se o banco ainda não foi atualizado (migration-005), avisa o Vitor."), true);
  } finally {
    btn.disabled = false;
    renderAvatarPhotoBox();
  }
}
$("#btn-choose-photo")?.addEventListener("click", () => $("#avatar-photo-input")?.click());
$("#avatar-photo-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    pendingAvatarPhoto = await prepareAvatarPhoto(file);
    renderAvatarPhotoBox();
  } catch (err) {
    toast(friendlyError(err, "Não consegui usar essa imagem."), true);
  }
});
$("#btn-cancel-photo")?.addEventListener("click", () => {
  pendingAvatarPhoto = null;
  renderAvatarPhotoBox();
});
$("#btn-confirm-photo")?.addEventListener("click", saveAvatarPhoto);
$("#btn-remove-photo")?.addEventListener("click", removeAvatarPhoto);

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
  if (!confirm(`Remover ${person?.name || "esta pessoa"}? Isso corta na hora o acesso à localização entre vocês. (O chat geral continua para todo mundo.)`)) return;
  try {
    // Apaga a amizade (corta a localização). O chat é geral: remover
    // amigo NÃO tira ninguém dele.
    const { error } = await sb.from("friendships").delete()
      .or(`and(requester_id.eq.${state.user.id},addressee_id.eq.${id}),and(requester_id.eq.${id},addressee_id.eq.${state.user.id})`);
    if (error) throw error;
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
  person.sharing = true;
  person.lat = state.me.lat + (Math.random() - 0.5) * 0.03;
  person.lng = state.me.lng + (Math.random() - 0.5) * 0.03;
  person.lastSeen = Date.now();
  if (!basePeople.some((b) => b.id === person.id)) {
    savedAdded.push({ id: person.id, name: person.name, code: person.code });
    saveJSON("bc_added_friends", savedAdded);
  }
  addMessage({ from: "system", type: "system",
    text: `${person.name} agora é seu amigo mútuo e vocês já podem ver a localização um do outro. 🎉 (No chat geral ela já estava.)` });
  renderPeople(); syncMarkers();
  setTimeout(() => simulateIncoming(person, "oii, entrei! já tô te vendo no mapa 📍"), 2500);
}

// ---------- Adicionar amigo: busca por nome, código ou e-mail ----------
// Um campo só. Nome/código consultam `profiles` (leitura autenticada já
// permitida pela RLS). E-mail NÃO é consultável em massa: vai pela RPC
// buscar_perfil_por_email (migration-007), que devolve só o perfil de
// quem tem exatamente aquele e-mail, sem expor e-mail de ninguém.
let friendSearchResults = []; // [{ id, name, code, color, emoji, avatarUrl }]
let friendSearchBusy = false;

const isEmailLike = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
// Escapa curingas do ilike para a busca ser literal.
const escapeIlike = (s) => s.replace(/[\\%_]/g, (c) => "\\" + c);
const profileToSearchResult = (p) => ({
  id: p.id,
  name: p.display_name || "Amigo",
  code: p.invite_code || p.code || "",
  color: p.avatar_color || p.color || pickColor(p.id),
  emoji: p.emoji ?? p.avatar_emoji ?? null,
  avatarUrl: p.avatar_url || null,
});

function setFriendSearchStatus(text) {
  const el = $("#friend-search-status");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
}

function renderFriendSearchResults() {
  const box = $("#friend-search-results");
  if (!box) return;
  box.innerHTML = friendSearchResults.map((r) => {
    const existing = personById(r.id);
    const isMe = mode === "real" ? r.id === state.user?.id : r.id === "me";
    let action;
    if (isMe) action = '<span class="pill">Você</span>';
    else if (existing?.status === "mutual") action = '<span class="pill mutual">Já é amigo</span>';
    else if (existing?.status === "pending_out") action = '<span class="pill">Pedido enviado</span>';
    else if (existing?.status === "pending_in") {
      action = `<button class="primary" type="button" data-search-accept="${esc(r.id)}">Aceitar</button>`;
    } else {
      action = `<button class="primary" type="button" data-search-add="${esc(r.id)}">Adicionar</button>`;
    }
    return `<li>
      ${avatarHtml(r)}
      <span class="person-info"><strong>${esc(r.name)}</strong>
        <span class="muted small">${esc(r.code)}</span></span>
      ${action}
    </li>`;
  }).join("");
  $$("#friend-search-results [data-search-add]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const target = friendSearchResults.find((r) => r.id === btn.dataset.searchAdd);
      if (target) sendFriendRequest(target);
    }));
  $$("#friend-search-results [data-search-accept]").forEach((btn) =>
    btn.addEventListener("click", () => acceptFriend(btn.dataset.searchAccept)));
}

async function searchFriends(raw) {
  const term = raw.trim();
  if (!term || friendSearchBusy) return;
  if (!isEmailLike(term) && term.replace(/\s+/g, "").length < 2) {
    toast("Digita pelo menos 2 letras do nome, o código completo ou o e-mail.", true);
    return;
  }
  friendSearchBusy = true;
  const btn = $("#btn-search-friend");
  if (btn) { btn.disabled = true; btn.textContent = "Buscando…"; }
  setFriendSearchStatus("");
  try {
    friendSearchResults = mode === "real"
      ? await searchFriendsReal(term)
      : searchFriendsDemo(term);
    renderFriendSearchResults();
    if (!friendSearchResults.length) {
      setFriendSearchStatus(isEmailLike(term)
        ? "Ninguém com esse e-mail por aqui. Confere se é o e-mail que a pessoa usou pra criar a conta."
        : "Não achei ninguém assim. Confere o nome ou código — ou busca pelo e-mail da pessoa.");
    }
  } catch (err) {
    friendSearchResults = [];
    renderFriendSearchResults();
    toast(friendlyError(err, "Não consegui buscar agora. Tenta de novo?"), true);
  } finally {
    friendSearchBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = "Buscar"; }
  }
}

async function searchFriendsReal(term) {
  if (isEmailLike(term)) {
    // E-mail exato via RPC (security definer). Se a migration-007 ainda
    // não rodou, avisa sem quebrar a busca por nome/código.
    const { data, error } = await sb.rpc("buscar_perfil_por_email", { p_email: term });
    if (error) {
      console.error(error);
      setFriendSearchStatus("A busca por e-mail ainda não está ativa no servidor. Busca pelo nome ou pelo código (ex.: maria#1234) que funciona.");
      return [];
    }
    return (data || []).map(profileToSearchResult);
  }
  // Nome (parcial) ou código: duas consultas ilike e junta sem repetir.
  // Código completo (nome#1234) também cai aqui e vem primeiro.
  const like = `%${escapeIlike(term)}%`;
  const codeLike = `%${escapeIlike(term.toLowerCase().replace(/\s+/g, ""))}%`;
  const fields = "id, display_name, invite_code, avatar_color, emoji, avatar_url";
  let [byName, byCode] = await Promise.all([
    sb.from("profiles").select(fields).ilike("display_name", like).limit(10),
    sb.from("profiles").select(fields).ilike("invite_code", codeLike).limit(10),
  ]);
  if (byName.error || byCode.error) { // banco antigo, sem emoji/foto
    const basic = "id, display_name, invite_code, avatar_color";
    [byName, byCode] = await Promise.all([
      sb.from("profiles").select(basic).ilike("display_name", like).limit(10),
      sb.from("profiles").select(basic).ilike("invite_code", codeLike).limit(10),
    ]);
  }
  if (byName.error) throw byName.error;
  if (byCode.error) throw byCode.error;
  const seen = new Map();
  for (const p of [...(byCode.data || []), ...(byName.data || [])]) {
    if (!seen.has(p.id)) seen.set(p.id, profileToSearchResult(p));
  }
  const exact = term.toLowerCase().replace(/\s+/g, "");
  return [...seen.values()]
    .sort((a, b) =>
      (b.code.toLowerCase() === exact) - (a.code.toLowerCase() === exact) ||
      a.name.localeCompare(b.name, "pt-BR"))
    .slice(0, 10);
}

function searchFriendsDemo(term) {
  const q = term.toLowerCase();
  const me = { id: "me", name: state.me.name || "Você", code: $("#my-code")?.textContent || "vitor#2026",
    email: "voce@exemplo.com", emoji: state.myEmoji, avatarUrl: state.myAvatarUrl,
    color: pickColor("me") };
  const everyone = [me, ...state.people, ...demoDirectory
    .filter((d) => !state.people.some((p) => p.id === d.id))];
  const matches = isEmailLike(term)
    ? everyone.filter((p) => (p.email || "").toLowerCase() === q)
    : everyone.filter((p) =>
        p.name.toLowerCase().includes(q) ||
        (p.code || "").toLowerCase().includes(q.replace(/\s+/g, "")));
  return matches.slice(0, 10).map((p) => ({
    id: p.id, name: p.name, code: p.code || "", email: p.email || null,
    color: p.color || pickColor(p.id), emoji: p.emoji || null,
    avatarUrl: p.avatarUrl || null,
  }));
}

async function sendFriendRequest(target) {
  const existing = personById(target.id);
  if (existing?.status === "mutual") { toast(`${target.name} já é seu amigo mútuo.`); return; }
  if (existing?.status === "pending_out") { toast("Pedido já enviado — aguardando aceite."); return; }
  if (existing?.status === "pending_in") { await acceptFriend(target.id); return; }
  if (mode === "demo") {
    const person = {
      id: target.id, name: target.name, code: target.code, email: target.email || null,
      emoji: target.emoji || null, avatarUrl: target.avatarUrl || null,
      color: target.color || pickColor(target.id),
      status: "pending_out", lat: null, lng: null, lastSeen: null,
    };
    state.people.push(person);
    toast(`Pedido enviado para ${target.name}. A localização só aparece depois do aceite.`);
    renderPeople(); renderFriendSearchResults();
    // Aceite simulado: na versão real, a outra pessoa aceita no aparelho dela.
    setTimeout(() => makeMutualDemo(person), 4000 + Math.random() * 3000);
    return;
  }
  try {
    const { error } = await sb.from("friendships").insert({
      requester_id: state.user.id, addressee_id: target.id, status: "pending",
    });
    if (error) throw error;
    toast(`Pedido enviado para ${target.name}. A localização só aparece depois do aceite.`);
    await loadSocialData(); // renderPeople atualiza o estado do resultado
    renderFriendSearchResults();
  } catch (err) {
    toast(friendlyError(err, "Não consegui enviar o pedido agora. Tenta de novo?"), true);
  }
}

// ---------- Perfil de quem falou no chat ----------
// Toque no nome/avatar abre uma sheet só com o perfil público
// (foto/emoji, nome e código) e a ação de amizade do momento.
// Nunca mostra e-mail nem localização de quem não é mútuo.
let personProfileTarget = null;

function chatPersonTarget(id) {
  const isMe = id === "me" || (state.user && id === state.user.id);
  if (isMe) {
    return {
      id, isMe: true,
      name: state.profile?.display_name || state.me.name || "Você",
      code: state.profile?.invite_code || $("#my-code")?.textContent || "",
      color: pickColor(state.user?.id || "me"),
      emoji: state.myEmoji, avatarUrl: state.myAvatarUrl,
    };
  }
  const known = personById(id) ||
    (mode === "demo" ? demoDirectory.find((p) => p.id === id) : null);
  if (known) {
    return {
      id, name: known.name, code: known.code || "",
      email: known.email || null,
      color: known.color || pickColor(id),
      emoji: known.emoji || null, avatarUrl: known.avatarUrl || null,
    };
  }
  const profile = state.profilesById.get(id);
  if (profile) return profileToSearchResult(profile);
  return { id, name: "Amigo", code: "", color: pickColor(id), emoji: null, avatarUrl: null };
}

function renderPersonProfile() {
  const modal = $("#person-profile-modal");
  if (!modal || modal.hidden || !personProfileTarget) return;
  const target = chatPersonTarget(personProfileTarget.id);
  personProfileTarget = target;
  const existing = personById(target.id);
  $("#person-profile-avatar").innerHTML = target.isMe
    ? myAvatarHtml() : avatarHtml(target);
  $("#person-profile-name").textContent = target.isMe ? "Você" : target.name;
  $("#person-profile-code").textContent = target.code || "";
  let status, action;
  if (target.isMe) {
    status = "Esse é você.";
    action = '<span class="pill">Você</span>';
  } else if (existing?.status === "mutual") {
    status = "Já é seu amigo mútuo.";
    action = '<span class="pill mutual">Já é amigo</span>';
  } else if (existing?.status === "pending_out") {
    status = "Pedido enviado — aguardando aceite.";
    action = '<span class="pill">Pedido enviado</span>';
  } else if (existing?.status === "pending_in") {
    status = "Quer te adicionar.";
    action = '<button class="primary" type="button" data-profile-accept>Aceitar</button>';
  } else {
    status = "Ainda não é seu amigo. A localização só aparece depois do aceite.";
    action = '<button class="primary" type="button" data-profile-add>Adicionar</button>';
  }
  $("#person-profile-status").textContent = status;
  $("#person-profile-action").innerHTML = action;
  $("[data-profile-add]")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    await sendFriendRequest(personProfileTarget);
    renderPersonProfile();
  });
  $("[data-profile-accept]")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    await acceptFriend(personProfileTarget.id);
    renderPersonProfile();
  });
}

function openPersonProfile(id) {
  if (!id || id === "system") return;
  personProfileTarget = chatPersonTarget(id);
  $("#person-profile-modal").hidden = false;
  renderPersonProfile();
  $("#btn-close-person-profile")?.focus();
}
function closePersonProfile() {
  $("#person-profile-modal").hidden = true;
  personProfileTarget = null;
}
$("#btn-close-person-profile")?.addEventListener("click", closePersonProfile);
$("#person-profile-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "person-profile-modal") closePersonProfile();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#person-profile-modal")?.hidden) closePersonProfile();
});

$("#add-friend-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const term = $("#add-friend-input").value;
  dismissKeyboard(); // mostra os resultados sem o teclado por cima
  await searchFriends(term);
});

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
    if (state.activeScreen === "chat") markChatRead();
    else { state.unread++; renderBadge(); }
  }
}
const fmtClock = (secs) => {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
function renderMessages() {
  $("#chat-messages").innerHTML = state.messages.map((m) => {
    if (m.type === "system") return `<div class="msg system">${esc(m.text)}</div>`;
    const mine = m.from === "me" || (state.user && m.from === state.user.id);
    const senderName = m.senderName || personById(m.from)?.name ||
      (mode === "demo" ? demoDirectory.find((p) => p.id === m.from)?.name : null) ||
      state.profilesById.get(m.from)?.display_name || "Amigo";
    const senderPerson = chatPersonTarget(m.from);
    const avatarInner = mine ? myAvatarHtml("chat-avatar") : avatarHtml(senderPerson, "chat-avatar");
    const avatar = `<button type="button" class="chat-person-btn chat-avatar-btn" data-chat-profile="${esc(m.from)}" aria-label="Ver perfil de ${esc(mine ? "você" : senderName)}">${avatarInner}</button>`;
    const who = mine ? "" :
      `<button type="button" class="who chat-person-btn" data-chat-profile="${esc(m.from)}" aria-label="Ver perfil de ${esc(senderName)}">${esc(senderName)}</button>`;
    const caption = m.text ? `<div class="msg-caption">${esc(m.text)}</div>` : "";
    if (m.type === "sticker") {
      const body = m.sticker?.kind === "img" || m.mediaUrl
        ? `<img src="${esc(m.mediaUrl || m.sticker.src)}" alt="Figurinha" loading="lazy">`
        : `<span class="emoji-sticker">${esc(m.sticker?.value || m.text || "😂")}</span>`;
      return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg sticker ${mine ? "me" : "them"}">${who}${body}</div></div>`;
    }
    if (m.type === "image" && m.mediaUrl) {
      return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg media ${mine ? "me" : "them"}">${who}<button type="button" class="msg-photo-btn" data-media-view="${esc(m.mediaUrl)}" aria-label="Ampliar foto"><img src="${esc(m.mediaUrl)}" alt="Foto enviada no chat" loading="lazy"></button>${caption}</div></div>`;
    }
    if (m.type === "video" && m.mediaUrl) {
      return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg media ${mine ? "me" : "them"}">${who}<video class="msg-video" src="${esc(m.mediaUrl)}" controls playsinline preload="metadata"></video>${caption}</div></div>`;
    }
    if (m.type === "audio" && m.mediaUrl) {
      const dur = Number(m.duration) || (Number(m.text) > 0 ? Number(m.text) : 0);
      return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg audio-msg ${mine ? "me" : "them"}">${who}<div class="audio-player" data-audio-player data-duration="${dur || ""}"><button type="button" class="audio-play-btn" data-audio-toggle aria-label="Ouvir áudio">▶</button><button type="button" class="audio-progress" data-audio-seek aria-label="Progresso do áudio"><span class="audio-progress-fill"></span></button><span class="audio-time">${dur ? fmtClock(dur) : "0:00"}</span><audio src="${esc(m.mediaUrl)}" preload="metadata"></audio></div></div></div>`;
    }
    if (m.type === "video_note" && m.mediaUrl) {
      return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg video-note ${mine ? "me" : "them"}">${who}<button type="button" class="video-note-btn" data-video-note aria-label="Tocar vídeo bola"><video src="${esc(m.mediaUrl)}" playsinline preload="metadata"></video><span class="video-note-play" aria-hidden="true">▶</span></button>${caption}</div></div>`;
    }
    return `<div class="msg-row ${mine ? "me" : "them"}">${avatar}<div class="msg ${mine ? "me" : "them"}">${who}${esc(m.text)}</div></div>`;
  }).join("") || '<div class="msg system">Nenhuma mensagem ainda. Manda um oi! 👋</div>';
  scrollChat();
}
function scrollChat() {
  const box = $("#chat-messages");
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}
// Toque no nome/avatar de uma mensagem abre o perfil da pessoa.
$("#chat-messages").addEventListener("click", (e) => {
  const photo = e.target.closest("[data-media-view]");
  if (photo) {
    $("#media-viewer-img").src = photo.dataset.mediaView;
    $("#media-viewer-modal").hidden = false;
    return;
  }
  const note = e.target.closest("[data-video-note]");
  if (note) {
    const video = note.querySelector("video");
    const play = note.querySelector(".video-note-play");
    if (video.paused) {
      $$("#chat-messages video").forEach((v) => { if (v !== video) v.pause(); });
      video.play().catch(() => toast("Não consegui tocar esse vídeo bola.", true));
      if (play) play.hidden = true;
      video.onpause = video.onended = () => { if (play) play.hidden = false; };
    } else {
      video.pause();
      if (play) play.hidden = false;
    }
    return;
  }
  const audioBtn = e.target.closest("[data-audio-toggle]");
  const seekBtn = e.target.closest("[data-audio-seek]");
  if (audioBtn || seekBtn) {
    const box = (audioBtn || seekBtn).closest("[data-audio-player]");
    const audio = box?.querySelector("audio");
    if (!audio) return;
    if (!audio.dataset.bound) {
      audio.dataset.bound = "1";
      const fill = box.querySelector(".audio-progress-fill");
      const time = box.querySelector(".audio-time");
      const toggle = box.querySelector("[data-audio-toggle]");
      const total = () => (Number.isFinite(audio.duration) && audio.duration > 0)
        ? audio.duration : (Number(box.dataset.duration) || 0);
      audio.addEventListener("timeupdate", () => {
        const t = total();
        if (fill) fill.style.width = t ? `${Math.min(100, (audio.currentTime / t) * 100)}%` : "0%";
        if (time) time.textContent = fmtClock(audio.currentTime || t);
      });
      audio.addEventListener("loadedmetadata", () => {
        if (time && audio.paused) time.textContent = fmtClock(total());
      });
      const reset = () => {
        if (toggle) toggle.textContent = "▶";
        if (fill) fill.style.width = "0%";
        if (time) time.textContent = fmtClock(total());
      };
      audio.addEventListener("pause", () => { if (toggle) toggle.textContent = "▶"; });
      audio.addEventListener("ended", reset);
      audio.addEventListener("play", () => { if (toggle) toggle.textContent = "❚❚"; });
    }
    if (seekBtn) {
      const rect = seekBtn.getBoundingClientRect();
      const total = (Number.isFinite(audio.duration) && audio.duration > 0)
        ? audio.duration : (Number(box.dataset.duration) || 0);
      if (total && rect.width) {
        audio.currentTime = Math.min(total, Math.max(0, ((e.clientX - rect.left) / rect.width) * total));
      }
      return;
    }
    if (audio.paused) {
      $$("#chat-messages audio, #chat-messages video").forEach((v) => { if (v !== audio) v.pause(); });
      audio.play().catch(() => toast("Não consegui tocar esse áudio.", true));
    } else audio.pause();
    return;
  }
  const btn = e.target.closest("[data-chat-profile]");
  if (btn) openPersonProfile(btn.dataset.chatProfile);
});
$("#btn-close-media-viewer")?.addEventListener("click", () => { $("#media-viewer-modal").hidden = true; });
$("#media-viewer-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "media-viewer-modal") e.target.hidden = true;
});
function syncChatComposerButtons() {
  const hasText = $("#chat-input").value.trim().length > 0;
  $("#btn-chat-mic").hidden = hasText;
  $("#chat-form .chat-send-btn").hidden = !hasText;
}
$("#chat-input").addEventListener("input", syncChatComposerButtons);
$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#chat-input").value.trim();
  if (!text) return;
  $("#chat-input").value = "";
  syncChatComposerButtons();
  if (mode === "demo") {
    addMessage({ from: "me", type: "text", text });
    maybeReply();
    return;
  }
  if (!state.globalCircleId) {
    // Garante entrada no chat geral e tenta de novo (ex.: perfil novo).
    await ensureGlobalChat().catch((err) => console.error(err));
  }
  if (!state.globalCircleId) {
    $("#chat-input").value = text;
    syncChatComposerButtons();
    toast("Chat geral ainda carregando… tenta de novo em instantes.", true);
    return;
  }
  const send = () => sb.from("messages")
    .insert({ circle_id: state.globalCircleId, sender_id: state.user.id, body: text })
    .select("*").single();
  try {
    let { data, error } = await send();
    if (error) {
      // Id do chat pode estar desatualizado: regarante e tenta 1x.
      await ensureGlobalChat();
      await loadSocialData();
      ({ data, error } = await send());
    }
    if (error) throw error;
    addMessage(rowToMessage(data));
    markChatRead(); renderBadge();
  } catch (err) {
    $("#chat-input").value = text;
    syncChatComposerButtons();
    toast(friendlyError(err, "Mensagem não enviada. Tenta de novo?"), true);
  }
});
function rowToMessage(row) {
  const kind = row.kind || "text";
  return {
    id: row.id, from: row.sender_id, type: kind, text: row.body || "",
    mediaUrl: row.media_url || null, circleId: row.circle_id,
    duration: kind === "audio" && Number(row.body) > 0 ? Number(row.body) : undefined,
    sticker: kind === "sticker"
      ? (row.media_url ? { kind: "img", src: row.media_url } : { kind: "emoji", value: row.body || "😂" })
      : undefined,
    ts: new Date(row.created_at).getTime(),
    senderName: state.profilesById.get(row.sender_id)?.display_name,
  };
}
const messagePreviewText = (row) => {
  if (row.kind === "image") return "📷 Foto";
  if (row.kind === "video") return "🎬 Vídeo";
  if (row.kind === "video_note") return "⭕ Vídeo bola";
  if (row.kind === "audio") return "🎙️ Áudio";
  if (row.kind === "sticker") return row.media_url ? "Figurinha" : (row.body || "Figurinha");
  return String(row.body || "").slice(0, 60);
};

// Mensagens simuladas dos amigos mútuos (só modo demo).
const REPLIES = [
  "kkkkk verdade", "tô a caminho, olha no mapa", "manda a figurinha de novo 😂",
  "chego em 10 min", "bora marcar algo esse fds?", "vi que tu tá perto daqui 👀", "👍👍",
];
function simulateIncoming(person, text) {
  if (mode !== "demo") return; // chat geral: todo mundo com perfil participa
  addMessage({ from: person.id, type: "text", text });
}
function maybeReply() {
  if (mode !== "demo") return;
  const friends = state.people; // chat geral, mesmo sem amizade mútua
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

// ---------- Chat estilo Telegram: mídia, vídeo bola e figurinhas ----------
// Anexos e vídeo bola sobem para o bucket chat-media (migration-008);
// figurinhas importadas ficam na conta (tabela stickers) e aparecem em
// qualquer aparelho. No demo, tudo é simulado com data/object URLs.
const CHAT_MEDIA_MAX_BYTES = 25 * 1024 * 1024; // limite do bucket/plano grátis
let pendingChatMedia = null; // { file, kind: image|video|video_note, previewUrl }

async function ensureChatReady() {
  if (mode === "demo") return true;
  if (!state.globalCircleId) await ensureGlobalChat().catch((err) => console.error(err));
  if (!state.globalCircleId) {
    toast("Chat geral ainda carregando… tenta de novo em instantes.", true);
    return false;
  }
  return true;
}
async function insertChatMessage(payload) {
  const send = () => sb.from("messages")
    .insert({ circle_id: state.globalCircleId, sender_id: state.user.id, ...payload })
    .select("*").single();
  let { data, error } = await send();
  if (error) {
    await ensureGlobalChat();
    await loadSocialData();
    ({ data, error } = await send());
  }
  if (error) throw error;
  addMessage(rowToMessage(data));
  markChatRead(); renderBadge();
  return data;
}
const chatMediaExt = (file) => {
  const fromName = String(file.name || "").split(".").pop()?.toLowerCase();
  if (fromName && /^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
    "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm",
    "video/quicktime": "mov", "audio/webm": "webm", "audio/mp4": "m4a",
    "audio/x-m4a": "m4a", "audio/mpeg": "mp3", "audio/ogg": "ogg" })[String(file.type || "").split(";")[0]] || "bin";
};
async function uploadChatMedia(file, folder) {
  const path = `${state.user.id}/${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${chatMediaExt(file)}`;
  const { error } = await sb.storage.from("chat-media")
    .upload(path, file, { contentType: String(file.type || "application/octet-stream").split(";")[0], cacheControl: "3600", upsert: false });
  if (error) throw error;
  const { data } = sb.storage.from("chat-media").getPublicUrl(path);
  if (!data?.publicUrl) throw new Error("Upload feito, mas não consegui pegar o link do arquivo.");
  return data.publicUrl;
}
// Foto grande de celular vira JPEG de no máximo 1600px (economiza o
// plano grátis e sobe rápido). GIF e foto já pequena passam direto.
async function compressChatPhoto(file) {
  if (file.type === "image/gif" || file.size < 500 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 2 * 1024 * 1024) { bitmap.close?.(); return file; }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    return blob ? new File([blob], "foto.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}
function closeAttachMenu() {
  $("#chat-attach-menu").hidden = true;
  $("#btn-chat-plus").setAttribute("aria-expanded", "false");
}
$("#btn-chat-plus")?.addEventListener("click", () => {
  const menu = $("#chat-attach-menu");
  menu.hidden = !menu.hidden;
  $("#btn-chat-plus").setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) { drawer.hidden = true; $("#btn-stickers").setAttribute("aria-expanded", "false"); }
});
$("#btn-attach-media")?.addEventListener("click", () => { closeAttachMenu(); $("#chat-media-input").click(); });
$("#btn-attach-stickers")?.addEventListener("click", () => {
  closeAttachMenu();
  drawer.hidden = false;
  $("#btn-stickers").setAttribute("aria-expanded", "true");
  renderStickers();
});
function clearPendingChatMedia() {
  if (pendingChatMedia?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(pendingChatMedia.previewUrl);
  pendingChatMedia = null;
  $("#chat-media-preview").hidden = true;
  $("#chat-media-preview-body").innerHTML = "";
  $("#chat-media-caption").value = "";
  $("#chat-media-status").textContent = "";
}
function showPendingChatMedia(file, kind) {
  clearPendingChatMedia();
  const previewUrl = URL.createObjectURL(file);
  pendingChatMedia = { file, kind, previewUrl };
  $("#chat-media-preview-body").innerHTML = kind === "image"
    ? `<img src="${previewUrl}" alt="Prévia da foto">`
    : `<video src="${previewUrl}" controls playsinline></video>`;
  $("#chat-media-preview").hidden = false;
  $("#chat-media-status").textContent = file.size > CHAT_MEDIA_MAX_BYTES
    ? "Arquivo maior que 25 MB — escolhe um menor." : "";
}
$("#chat-media-input")?.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (!/^(image|video)\//.test(file.type)) { toast("Só dá para enviar foto ou vídeo.", true); return; }
  if (file.size > CHAT_MEDIA_MAX_BYTES) { toast("Arquivo maior que 25 MB — escolhe um menor.", true); return; }
  showPendingChatMedia(file, file.type.startsWith("image/") ? "image" : "video");
});
$("#btn-cancel-media")?.addEventListener("click", clearPendingChatMedia);
$("#btn-send-media")?.addEventListener("click", async () => {
  if (!pendingChatMedia) return;
  const { file, kind, previewUrl } = pendingChatMedia;
  const caption = $("#chat-media-caption").value.trim();
  const btn = $("#btn-send-media");
  btn.disabled = true; btn.textContent = "Enviando…";
  $("#chat-media-status").textContent = "Enviando…";
  try {
    if (mode === "demo") {
      addMessage({ from: "me", type: kind, text: caption, mediaUrl: previewUrl });
      pendingChatMedia = null; // mantém a object URL viva na mensagem
      $("#chat-media-preview").hidden = true;
      $("#chat-media-caption").value = "";
      maybeReply();
      return;
    }
    if (!(await ensureChatReady())) return;
    const toUpload = kind === "image" ? await compressChatPhoto(file) : file;
    const url = await uploadChatMedia(toUpload, kind === "image" ? "fotos" : "videos");
    await insertChatMessage({ kind, media_url: url, body: caption || null });
    clearPendingChatMedia();
  } catch (err) {
    // Prévia continua aberta: nada se perde, é só tentar de novo.
    $("#chat-media-status").textContent = "Não enviou. Confere a conexão e toca em Enviar de novo.";
    toast(friendlyError(err, "Não consegui enviar. Se o banco ainda não foi atualizado (migration-008), avisa o Vitor."), true);
  } finally {
    btn.disabled = false; btn.textContent = "Enviar";
  }
});

// ----- Vídeo bola (video note redondo, até 60s) -----
// A prévia e a gravação NÃO são espelhadas: o quadro da câmera é
// desenhado num canvas sem inversão e é esse canvas que é gravado,
// então esquerda/direita ficam do lado certo na frontal e na
// traseira. Virar a câmera troca só a fonte do canvas (o áudio e o
// MediaRecorder continuam), sem perder a gravação em andamento.
let videoNoteStream = null;      // stream de vídeo atual (só vídeo)
let videoNoteAudioTrack = null;  // microfone, mantido ao virar a câmera
let videoNoteRecorder = null, videoNoteChunks = [];
let videoNoteBlob = null, videoNoteTimerId = null, videoNoteStartedAt = 0;
let videoNoteFacing = "user";    // "user" (frontal) | "environment" (traseira)
let videoNoteDrawRaf = null, videoNoteFlipping = false;

function drawVideoNoteFrame() {
  const preview = $("#video-note-preview");
  const canvas = $("#video-note-canvas");
  if (preview.readyState >= 2 && preview.videoWidth) {
    const side = Math.min(preview.videoWidth, preview.videoHeight);
    const sx = (preview.videoWidth - side) / 2;
    const sy = (preview.videoHeight - side) / 2;
    // Sem scale(-1, 1): imagem do lado certo, nunca espelhada.
    canvas.getContext("2d").drawImage(preview, sx, sy, side, side, 0, 0, canvas.width, canvas.height);
  }
  videoNoteDrawRaf = requestAnimationFrame(drawVideoNoteFrame);
}
function stopVideoNoteStream() {
  cancelAnimationFrame(videoNoteDrawRaf);
  videoNoteDrawRaf = null;
  videoNoteStream?.getTracks().forEach((t) => t.stop());
  videoNoteStream = null;
  videoNoteAudioTrack?.stop();
  videoNoteAudioTrack = null;
  clearInterval(videoNoteTimerId);
}
function closeVideoNote() {
  if (videoNoteRecorder?.state === "recording") videoNoteRecorder.stop();
  stopVideoNoteStream();
  videoNoteBlob = null;
  const preview = $("#video-note-preview");
  preview.pause(); preview.removeAttribute("src"); preview.srcObject = null; preview.load();
  preview.hidden = true; preview.muted = true; preview.controls = false;
  $("#video-note-placeholder").hidden = false;
  $("#video-note-timer").hidden = true;
  $("#btn-flip-video-note").hidden = true;
  $("#btn-record-video-note").hidden = false;
  $("#btn-record-video-note").textContent = "● Gravar";
  $("#btn-send-video-note").hidden = true;
  $("#video-note-status").textContent = "Até 60 segundos.";
  $("#video-note-modal").hidden = true;
}
async function openVideoNoteCamera(facing) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 480 }, height: { ideal: 480 } },
    audio: !videoNoteAudioTrack,
  });
  if (!videoNoteAudioTrack) videoNoteAudioTrack = stream.getAudioTracks()[0] || null;
  const old = videoNoteStream;
  videoNoteStream = new MediaStream(stream.getVideoTracks());
  videoNoteFacing = facing;
  const preview = $("#video-note-preview");
  preview.srcObject = videoNoteStream;
  preview.muted = true; preview.hidden = false; preview.controls = false;
  $("#video-note-placeholder").hidden = true;
  $("#btn-flip-video-note").hidden = false;
  await preview.play().catch(() => {});
  old?.getTracks().forEach((t) => t.stop());
  if (!videoNoteDrawRaf) drawVideoNoteFrame();
}
$("#btn-video-note")?.addEventListener("click", async () => {
  closeAttachMenu();
  $("#video-note-modal").hidden = false;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    $("#video-note-status").textContent = "Este navegador não grava vídeo aqui. Tenta pelo Chrome/Safari atualizado ou anexa um vídeo da galeria.";
    $("#btn-record-video-note").disabled = true;
    return;
  }
  $("#btn-record-video-note").disabled = false;
  try {
    await openVideoNoteCamera(videoNoteFacing);
    $("#video-note-status").textContent = "Pronto. Toca em Gravar quando quiser. O botão ↻ vira a câmera.";
  } catch (err) {
    console.error(err);
    $("#video-note-status").textContent = "Sem permissão de câmera/microfone. Libera nas configurações do navegador/app e tenta de novo.";
  }
});
$("#btn-flip-video-note")?.addEventListener("click", async () => {
  if (videoNoteFlipping || videoNoteBlob) return;
  videoNoteFlipping = true;
  const next = videoNoteFacing === "user" ? "environment" : "user";
  try {
    // Só troca a fonte do canvas: se estiver gravando, continua gravando.
    await openVideoNoteCamera(next);
    $("#video-note-status").textContent = videoNoteRecorder?.state === "recording"
      ? "Gravando… câmera virada, sem parar."
      : (next === "user" ? "Câmera frontal (sem espelhar)." : "Câmera traseira.");
  } catch (err) {
    console.error(err);
    toast("Não consegui virar a câmera neste aparelho.", true);
  } finally {
    videoNoteFlipping = false;
  }
});
$("#btn-cancel-video-note")?.addEventListener("click", closeVideoNote);
$("#video-note-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "video-note-modal") closeVideoNote();
});
$("#btn-record-video-note")?.addEventListener("click", () => {
  if (videoNoteRecorder?.state === "recording") { videoNoteRecorder.stop(); return; }
  if (!videoNoteStream) { toast("A câmera ainda não abriu.", true); return; }
  const mime = ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm"]
    .find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
  // Grava o canvas (lado certo, virar a câmera não interrompe) + microfone.
  const canvas = $("#video-note-canvas");
  let recordStream = null;
  try {
    recordStream = canvas.captureStream(30);
    if (videoNoteAudioTrack) recordStream.addTrack(videoNoteAudioTrack);
  } catch { recordStream = null; }
  if (!recordStream) {
    recordStream = new MediaStream([
      ...videoNoteStream.getVideoTracks(),
      ...(videoNoteAudioTrack ? [videoNoteAudioTrack] : []),
    ]);
  }
  videoNoteChunks = []; videoNoteBlob = null;
  videoNoteRecorder = new MediaRecorder(recordStream,
    mime ? { mimeType: mime, videoBitsPerSecond: 800_000 } : undefined);
  videoNoteRecorder.ondataavailable = (e) => { if (e.data.size) videoNoteChunks.push(e.data); };
  videoNoteRecorder.onstop = () => {
    clearInterval(videoNoteTimerId);
    const type = (videoNoteRecorder.mimeType || mime || "video/webm").split(";")[0];
    videoNoteBlob = new Blob(videoNoteChunks, { type });
    stopVideoNoteStream();
    const preview = $("#video-note-preview");
    preview.srcObject = null;
    preview.src = URL.createObjectURL(videoNoteBlob);
    preview.muted = false; preview.controls = true; preview.loop = true; preview.hidden = false;
    preview.play().catch(() => {});
    $("#btn-flip-video-note").hidden = true;
    $("#btn-record-video-note").hidden = true;
    $("#btn-send-video-note").hidden = false;
    $("#video-note-status").textContent = "Ficou bom? Envia ou cancela e grava outro.";
  };
  videoNoteRecorder.start(250);
  videoNoteStartedAt = Date.now();
  const timer = $("#video-note-timer");
  timer.hidden = false; timer.textContent = "0:00";
  videoNoteTimerId = setInterval(() => {
    const secs = Math.floor((Date.now() - videoNoteStartedAt) / 1000);
    timer.textContent = fmtClock(secs);
    if (secs >= 60 && videoNoteRecorder?.state === "recording") videoNoteRecorder.stop();
  }, 250);
  $("#btn-record-video-note").textContent = "■ Parar";
  $("#video-note-status").textContent = "Gravando… ↻ vira a câmera sem parar.";
});
$("#btn-send-video-note")?.addEventListener("click", async () => {
  if (!videoNoteBlob) return;
  const btn = $("#btn-send-video-note");
  btn.disabled = true; btn.textContent = "Enviando…";
  try {
    const ext = videoNoteBlob.type.includes("mp4") ? "mp4" : "webm";
    const file = new File([videoNoteBlob], `video-bola.${ext}`, { type: videoNoteBlob.type });
    if (mode === "demo") {
      addMessage({ from: "me", type: "video_note", mediaUrl: URL.createObjectURL(file) });
      closeVideoNote(); maybeReply(); return;
    }
    if (!(await ensureChatReady())) return;
    const url = await uploadChatMedia(file, "video-bola");
    await insertChatMessage({ kind: "video_note", media_url: url, body: null });
    closeVideoNote();
  } catch (err) {
    toast(friendlyError(err, "Não consegui enviar o vídeo bola. Tenta de novo?"), true);
  } finally {
    btn.disabled = false; btn.textContent = "Enviar";
  }
});

// ----- Mensagem de voz (áudio estilo Telegram, até 5 min) -----
let audioNoteStream = null, audioNoteRecorder = null, audioNoteChunks = [];
let audioNoteBlob = null, audioNoteTimerId = null, audioNoteStartedAt = 0, audioNoteDuration = 0;
function stopAudioNoteStream() {
  audioNoteStream?.getTracks().forEach((t) => t.stop());
  audioNoteStream = null;
  clearInterval(audioNoteTimerId);
}
function closeAudioNote() {
  if (audioNoteRecorder?.state === "recording") audioNoteRecorder.stop();
  stopAudioNoteStream();
  audioNoteBlob = null; audioNoteDuration = 0;
  const preview = $("#audio-note-preview");
  preview.pause(); preview.removeAttribute("src"); preview.load(); preview.hidden = true;
  $("#audio-note-timer").textContent = "0:00";
  $("#audio-note-dot").classList.remove("recording");
  $("#btn-record-audio-note").hidden = false;
  $("#btn-record-audio-note").textContent = "● Gravar";
  $("#btn-send-audio-note").hidden = true;
  $("#audio-note-status").textContent = "Toca em Gravar e fala pertinho do microfone.";
  $("#audio-note-modal").hidden = true;
}
async function openAudioNote() {
  closeAttachMenu();
  $("#audio-note-modal").hidden = false;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    $("#audio-note-status").textContent = "Este navegador não grava áudio aqui. Tenta pelo Chrome/Safari atualizado.";
    $("#btn-record-audio-note").disabled = true;
    return;
  }
  $("#btn-record-audio-note").disabled = false;
  try {
    audioNoteStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    $("#audio-note-status").textContent = "Pronto. Toca em Gravar quando quiser.";
  } catch (err) {
    console.error(err);
    $("#audio-note-status").textContent = "Sem permissão de microfone. Libera nas configurações do navegador/app e tenta de novo.";
  }
}
$("#btn-chat-mic")?.addEventListener("click", openAudioNote);
$("#btn-attach-audio")?.addEventListener("click", openAudioNote);
$("#btn-cancel-audio-note")?.addEventListener("click", closeAudioNote);
$("#audio-note-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "audio-note-modal") closeAudioNote();
});
$("#btn-record-audio-note")?.addEventListener("click", () => {
  if (audioNoteRecorder?.state === "recording") { audioNoteRecorder.stop(); return; }
  if (!audioNoteStream) { toast("O microfone ainda não abriu.", true); return; }
  const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]
    .find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
  audioNoteChunks = []; audioNoteBlob = null;
  audioNoteRecorder = new MediaRecorder(audioNoteStream,
    mime ? { mimeType: mime, audioBitsPerSecond: 64_000 } : undefined);
  audioNoteRecorder.ondataavailable = (e) => { if (e.data.size) audioNoteChunks.push(e.data); };
  audioNoteRecorder.onstop = () => {
    clearInterval(audioNoteTimerId);
    audioNoteDuration = Math.max(1, Math.round((Date.now() - audioNoteStartedAt) / 1000));
    const type = (audioNoteRecorder.mimeType || mime || "audio/webm").split(";")[0];
    audioNoteBlob = new Blob(audioNoteChunks, { type });
    stopAudioNoteStream();
    const preview = $("#audio-note-preview");
    preview.src = URL.createObjectURL(audioNoteBlob);
    preview.hidden = false;
    $("#audio-note-dot").classList.remove("recording");
    $("#btn-record-audio-note").hidden = true;
    $("#btn-send-audio-note").hidden = false;
    $("#audio-note-status").textContent = "Ouviu e ficou bom? Envia ou cancela e grava outro.";
  };
  audioNoteRecorder.start(250);
  audioNoteStartedAt = Date.now();
  $("#audio-note-dot").classList.add("recording");
  $("#audio-note-timer").textContent = "0:00";
  audioNoteTimerId = setInterval(() => {
    const secs = Math.floor((Date.now() - audioNoteStartedAt) / 1000);
    $("#audio-note-timer").textContent = fmtClock(secs);
    if (secs >= 300 && audioNoteRecorder?.state === "recording") audioNoteRecorder.stop();
  }, 250);
  $("#btn-record-audio-note").textContent = "■ Parar";
  $("#audio-note-status").textContent = "Gravando… toca em Parar quando terminar.";
});
$("#btn-send-audio-note")?.addEventListener("click", async () => {
  if (!audioNoteBlob) return;
  const btn = $("#btn-send-audio-note");
  btn.disabled = true; btn.textContent = "Enviando…";
  try {
    const ext = chatMediaExt({ name: "", type: audioNoteBlob.type });
    const file = new File([audioNoteBlob], `audio.${ext}`, { type: audioNoteBlob.type });
    if (mode === "demo") {
      addMessage({ from: "me", type: "audio", mediaUrl: URL.createObjectURL(file), duration: audioNoteDuration });
      closeAudioNote(); maybeReply(); return;
    }
    if (!(await ensureChatReady())) return;
    const url = await uploadChatMedia(file, "audios");
    // body guarda a duração (s): o player mostra sem depender do arquivo.
    await insertChatMessage({ kind: "audio", media_url: url, body: String(audioNoteDuration || 1) });
    closeAudioNote();
  } catch (err) {
    toast(friendlyError(err, "Não consegui enviar o áudio. Se o banco ainda não foi atualizado (migration-009), avisa o Vitor."), true);
  } finally {
    btn.disabled = false; btn.textContent = "Enviar";
  }
});

// ----- Figurinhas sincronizadas na conta -----
const drawer = $("#sticker-drawer");
$("#btn-stickers").addEventListener("click", () => {
  drawer.hidden = !drawer.hidden;
  $("#btn-stickers").setAttribute("aria-expanded", String(!drawer.hidden));
  if (!drawer.hidden) { closeAttachMenu(); renderStickers(); }
});
async function loadMyStickers() {
  if (mode !== "real" || !sb || !state.user) return;
  const { data, error } = await sb.from("stickers")
    .select("id, url, pack_name, created_at")
    .eq("owner_id", state.user.id)
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) { console.warn("Figurinhas da conta indisponíveis (migration-008 pendente?):", error); return; }
  state.myStickers = (data || []).map((r) => ({ id: r.id, url: r.url, packName: r.pack_name }));
  if (!drawer.hidden) renderStickers();
}
async function sendSticker(sticker) {
  if (mode === "demo") {
    addMessage({ from: "me", type: "sticker", sticker });
    maybeReply();
    return;
  }
  if (!(await ensureChatReady())) return;
  try {
    await insertChatMessage(sticker.kind === "img"
      ? { kind: "sticker", media_url: sticker.src, body: null }
      : { kind: "sticker", media_url: null, body: sticker.value });
  } catch (err) {
    toast(friendlyError(err, "Figurinha não enviada. Se o banco ainda não foi atualizado (migration-008), avisa o Vitor."), true);
  }
}
function renderStickers() {
  const builtin = BUILTIN_STICKERS.map((emoji) =>
    `<button type="button" class="sticker-cell" data-emoji="${emoji}" aria-label="Enviar figurinha ${emoji}">${emoji}</button>`).join("");
  const mine = mode === "real"
    ? state.myStickers.map((st, i) =>
      `<button type="button" class="sticker-cell" data-my-sticker="${i}" title="${esc(st.packName || "Minha figurinha")}" aria-label="Enviar figurinha ${esc(st.packName || i + 1)}"><img src="${esc(st.url)}" alt="" loading="lazy"></button>`).join("")
    : state.customStickers.map((src, i) =>
      `<button type="button" class="sticker-cell" data-custom="${i}" aria-label="Enviar minha figurinha ${i + 1}"><img src="${src}" alt=""></button>`).join("");
  $("#sticker-grid").innerHTML = mine + builtin;
  $$("#sticker-grid [data-emoji]").forEach((btn) => btn.addEventListener("click", () =>
    sendSticker({ kind: "emoji", value: btn.dataset.emoji })));
  $$("#sticker-grid [data-my-sticker]").forEach((btn) => btn.addEventListener("click", () =>
    sendSticker({ kind: "img", src: state.myStickers[Number(btn.dataset.mySticker)].url })));
  $$("#sticker-grid [data-custom]").forEach((btn) => btn.addEventListener("click", () =>
    sendSticker({ kind: "img", src: state.customStickers[Number(btn.dataset.custom)] })));
}
$("#sticker-upload").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  const packName = $("#sticker-pack-name").value.trim() || null;
  let imported = 0;
  for (const file of files) {
    if (!/^image\/(webp|png|jpeg|gif)$/.test(file.type)) {
      toast(`"${file.name}" não é .webp, .png, .jpg ou .gif — pulando.`, true); continue;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast(`"${file.name}" passa de 2 MB — figurinha precisa ser leve, pulando.`, true); continue;
    }
    try {
      if (mode === "demo") {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        state.customStickers.unshift(dataUrl);
        if (!saveJSON("bc_custom_stickers", state.customStickers)) {
          state.customStickers.shift();
          throw new Error("Sem espaço no armazenamento local para essa figurinha.");
        }
      } else {
        if (!state.user) throw new Error("Você precisa estar logado para importar figurinhas.");
        const url = await uploadChatMedia(file, "stickers");
        const { data, error } = await sb.from("stickers")
          .insert({ owner_id: state.user.id, url, pack_name: packName })
          .select("id, url, pack_name").single();
        if (error) throw error;
        state.myStickers.unshift({ id: data.id, url: data.url, packName: data.pack_name });
      }
      imported++;
    } catch (err) {
      toast(friendlyError(err, `Não consegui importar "${file.name}".`), true);
    }
  }
  if (imported) {
    $("#sticker-pack-name").value = "";
    toast(imported === 1 ? "Figurinha importada! 🎉" : `${imported} figurinhas importadas! 🎉`);
    renderStickers();
  }
});

// ============================================================================
// MODO REAL — Supabase (Auth + RLS + Realtime)
// ============================================================================

let realtimeChannel = null;
let watchId = null;
let lastSentAt = 0;
let lastSentCoords = null;
let enteringForUserId = null;
let passwordGateForUserId = null;
let appEnteredForUserId = null;
let appEntryPromise = null;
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


// Antes a sessão ficava na chave padrão do Supabase (sb-<ref>-auth-token).
// Ao passar para a chave própria, copia a sessão antiga para ninguém ser
// deslogado só por causa da atualização.
function migrateLegacyAuthStorage() {
  try {
    if (localStorage.getItem("posso-buscar-auth")) return;
    const ref = new URL(CONFIG.supabaseUrl).hostname.split(".")[0];
    const legacy = localStorage.getItem(`sb-${ref}-auth-token`);
    if (legacy) localStorage.setItem("posso-buscar-auth", legacy);
  } catch { /* sem storage: segue e pede login normalmente */ }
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
  // Sessão persistente EXPLÍCITA: sem isso a gente dependia dos padrões
  // da biblioteca. persistSession + autoRefreshToken + localStorage com
  // chave própria fazem o login sobreviver ao fechar/reabrir o app neste
  // aparelho (o PWA instalado e o navegador têm storages separados no
  // iOS — por isso abrir o link no navegador pede login mesmo já estando
  // logado no app instalado; a senha criada no primeiro acesso resolve esse caso).
  migrateLegacyAuthStorage();
  sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: window.localStorage,
      storageKey: "posso-buscar-auth",
    },
  });
  renderRememberedAccount();
  setAuthMode(rememberedAccount() ? "returning" : "new");

  sb.auth.onAuthStateChange((_event, session) => {
    // setTimeout evita travar o callback de auth com chamadas ao Supabase.
    setTimeout(() => handleSession(session), 0);
  });
  const { data } = await sb.auth.getSession();
  await handleSession(data.session);
}

async function handleSession(session) {
  lastKnownSession = session || null;
  // Sessão aberta com senha (claim amr) prova que a senha existe,
  // mesmo se foi criada em outro aparelho/contexto.
  if (session?.user && sessionUsedPassword(session)) {
    sessionPasswordUserId = session.user.id;
    markHasPassword(session.user.id);
  }
  if (!session?.user) {
    sessionPasswordUserId = null;
    passwordGateForUserId = null;
    appEnteredForUserId = null;
    appEntryPromise = null;
    renderRememberedAccount();
    setAuthMode(rememberedAccount() ? "returning" : "new");
    state.user = null; state.profile = null; enteringForUserId = null;
    stopWatchingLocation();
    setAppVisible(false);
    $("#profile-screen").hidden = true;
    $("#password-required-screen").hidden = true;
    $("#auth-screen").hidden = false;
    $("#screen-title").textContent = "Entrar";
    $("#screen-title").classList.remove("brand-title");
    $("#screen-subtitle").hidden = true;
    return;
  }
  if (enteringForUserId === session.user.id && state.profile) {
    syncHasPasswordToProfile();
    if ($("#password-change-form")?.hidden) renderPasswordCard(false);
    // updateUser pode disparar um evento de auth antes de o formulário
    // obrigatório terminar: se a senha já foi salva, libera o app uma
    // única vez; se ainda falta, mantém a trava na frente.
    if (passwordGateForUserId === session.user.id) {
      await continueAfterProfile();
    }
    return;
  }
  enteringForUserId = session.user.id;
  state.user = session.user;
  rememberAccount({ email: session.user.email });
  try {
    const { data: profile, error } = await sb.from("profiles")
      .select("*").eq("id", session.user.id).maybeSingle();
    if (error) throw error;
    $("#auth-screen").hidden = true;
    if (!profile) {
      setAppVisible(false);
      $("#password-required-screen").hidden = true;
      $("#profile-screen").hidden = false;
      $("#screen-title").textContent = "Seu perfil";
      $("#screen-title").classList.remove("brand-title");
      $("#screen-subtitle").hidden = true;
      const guess = session.user.user_metadata?.full_name || "";
      if (guess) $("#profile-name").value = guess;
      $("#profile-name").focus();
      return;
    }
    state.profile = profile;
    syncHasPasswordToProfile();
    rememberAccount({ name: profile.display_name, code: profile.invite_code, email: session.user.email });
    $("#profile-screen").hidden = true;
    await continueAfterProfile();
  } catch (err) {
    enteringForUserId = null;
    toast(friendlyError(err, "Não consegui carregar sua conta. Recarrega a página?"), true);
  }
}

// Garante minha entrada no chat geral (o trigger no banco já coloca
// perfil novo lá dentro; esta RPC é a garantia ao abrir o app e também
// devolve meu código de convite). Fallback para a RPC antiga enquanto a
// migration-003 não foi rodada no banco.
async function ensureGlobalChat() {
  const { data, error } = await sb.rpc("ensure_global_chat");
  if (!error) {
    const row = Array.isArray(data) ? data[0] : data;
    state.globalCircleId = row?.circle_id || state.globalCircleId;
    state.myInviteCode = row?.invite_code || state.profile?.invite_code || null;
    return state.globalCircleId;
  }
  console.warn("ensure_global_chat indisponível (migration-003 pendente?):", error);
  const { data: legacy, error: legacyError } = await sb.rpc("ensure_my_circle");
  if (legacyError) throw legacyError;
  const row = Array.isArray(legacy) ? legacy[0] : legacy;
  state.globalCircleId = row?.circle_id || state.globalCircleId;
  state.myInviteCode = state.profile?.invite_code || null;
  return state.globalCircleId;
}

async function enterApp() {
  setAppVisible(true);
  showScreen(state.activeScreen || "mapa");
  initMap();
  await ensureGlobalChat();

  // Convite guardado (link aberto antes do login) entra agora: vira
  // amigo mútuo de quem convidou (o chat geral já é de todo mundo).
  const token = pendingInviteToken();
  if (token) {
    clearPendingInvite();
    try {
      const { data: circleId, error: joinError } =
        await sb.rpc("join_circle_by_token", { p_token: token });
      if (joinError) throw joinError;
      if (circleId) state.globalCircleId = circleId;
      toast("Convite aceito! Vocês já são amigos mútuos. 🎉");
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
  syncPushSubscription();
  if (arrivedFromNotification) handleUpdateRequestArrival();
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
  state.myAvatarUrl = state.profile.avatar_url || null;
  syncSharingUI();
  $("#my-code").textContent = state.profile.invite_code;
  $("#password-card").hidden = false;
  $("#sign-out-zone").hidden = false;
  renderPasswordCard();
  rememberAccount({ name: state.profile.display_name, code: state.profile.invite_code, email: state.user?.email });
  $("#account-info").textContent = state.user?.email
    ? `Logado como ${state.user.email}` : "";
}

async function loadSocialData() {
  if (!sb || !state.user) return;
  const uid = state.user.id;
  let profilesQuery = sb.from("profiles")
    .select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode, emoji, avatar_url, has_password");
  const [profilesRes0, friendshipsRes, locationsRes, membershipsRes, contactEmojisRes] = await Promise.all([
    profilesQuery,
    sb.from("friendships").select("requester_id, addressee_id, status, created_at")
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`),
    sb.from("locations").select("user_id, lat, lng, accuracy_m, updated_at"),
    sb.from("circle_members").select("circle_id, user_id"),
    // Tabela nova (migration-002): se ainda não existir, segue sem emojis.
    sb.from("contact_emojis").select("contact_id, emoji").eq("owner_id", uid),
  ]);
  let profilesRes = profilesRes0;
  if (profilesRes.error) { // banco ainda sem has_password (migration-006)
    profilesRes = await sb.from("profiles")
      .select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode, emoji, avatar_url");
  }
  if (profilesRes.error) { // banco ainda sem avatar_url (migration-005)
    profilesRes = await sb.from("profiles")
      .select("id, display_name, invite_code, avatar_color, sharing_enabled, precision_mode, emoji");
  }
  if (profilesRes.error) { // banco ainda sem a coluna emoji (migration-002)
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
    state.myAvatarUrl = myProfile.avatar_url || null;
    syncHasPasswordToProfile();
    // Atualiza o card sem fechar um formulário que a pessoa abriu.
    if ($("#password-change-form")?.hidden) renderPasswordCard(false);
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
      avatarUrl: profile.avatar_url || null,
      status,
      sharing: Boolean(profile.sharing_enabled) && profile.precision_mode !== "pausada",
      // RLS já filtra, mas reforçamos a regra aqui também:
      lat: status === "mutual" && profile.sharing_enabled && loc ? loc.lat : null,
      lng: status === "mutual" && profile.sharing_enabled && loc ? loc.lng : null,
      lastSeen: loc ? new Date(loc.updated_at).getTime() : null,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  // Chat geral: um só. Membros = todo mundo com perfil (o banco garante
  // via trigger; aqui só refletimos). Se a leitura de membros vier vazia
  // (ex.: migration ainda não rodada), usa todos os perfis conhecidos.
  const memberIds = (membershipsRes.data || [])
    .filter((m) => !state.globalCircleId || m.circle_id === state.globalCircleId)
    .map((m) => m.user_id);
  state.chatMemberIds = [...new Set(memberIds.length ? memberIds : [...state.profilesById.keys()])];
  if (!state.chatMemberIds.includes(uid)) state.chatMemberIds.push(uid);
  renderPeople();
  syncMarkers();
  await loadMessages();
  loadMyStickers().catch((err) => console.error(err));
}

async function refreshChat() {
  // Busca ao abrir/voltar para a aba: nada fica escondido esperando
  // um evento de Realtime que pode ter se perdido.
  await ensureGlobalChat().catch((err) => console.error(err));
  await loadMessages();
  markChatRead(); renderBadge();
}

async function loadMessages() {
  if (!state.globalCircleId) { state.messages = []; renderMessages(); renderChatMembers(); return; }
  const { data, error } = await sb.from("messages")
    .select("*")
    .eq("circle_id", state.globalCircleId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    toast(friendlyError(error, "Não consegui carregar as mensagens."), true);
    return;
  }
  const rows = (data || []).reverse();
  state.messages = rows.map(rowToMessage);
  if (state.activeScreen === "chat") {
    markChatRead();
  } else {
    const lastRead = Number(loadJSON(chatLastReadKey(), 0)) || 0;
    state.unread = rows.filter((r) =>
      r.sender_id !== state.user.id &&
      new Date(r.created_at).getTime() > lastRead).length;
  }
  renderBadge();
  renderMessages();
  renderChatMembers();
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
      if (state.globalCircleId && row.circle_id !== state.globalCircleId) {
        scheduleReload(); // mensagem fora do chat geral (pré-migration): recarrega
        return;
      }
      const msg = rowToMessage(row);
      addMessage(msg); // badge/toast conforme a aba ativa
      if (state.activeScreen !== "chat") {
        const sender = state.profilesById.get(row.sender_id)?.display_name || "Alguém";
        toast(`💬 ${sender}: ${messagePreviewText(row)}`);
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
    .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, (payload) => {
      const row = payload.new;
      if (!row) return;
      if (row.id === state.user.id) {
        state.myEmoji = row.emoji || null;
        state.myAvatarUrl = row.avatar_url || null;
        if (state.profile) {
          state.profile.emoji = state.myEmoji;
          state.profile.avatar_url = state.myAvatarUrl;
          // Senha criada em outro aparelho/contexto reflete aqui.
          if (row.has_password === true) {
            state.profile.has_password = true;
            markHasPassword(state.user.id);
            hasPasswordPersistedFor.add(state.user.id);
            if ($("#password-change-form")?.hidden) renderPasswordCard(false);
          }
        }
        renderPeople(); syncMarkers(); renderMessages();
        return;
      }
      if (payload.eventType === "INSERT") { scheduleReload(); return; } // perfil novo no chat geral
      const knownProfile = state.profilesById.get(row.id);
      if (knownProfile) {
        knownProfile.display_name = row.display_name || knownProfile.display_name;
        knownProfile.emoji = row.emoji || null;
        knownProfile.avatar_url = row.avatar_url || null;
        knownProfile.avatar_color = row.avatar_color || knownProfile.avatar_color;
      }
      const person = personById(row.id);
      if (person) {
        person.name = row.display_name || person.name;
        person.emoji = row.emoji || null;
        person.avatarUrl = row.avatar_url || null;
        person.sharing = Boolean(row.sharing_enabled) && row.precision_mode !== "pausada";
        if (!row.sharing_enabled || row.precision_mode === "pausada") { person.lat = null; person.lng = null; }
        syncMarkers(); renderPeople(); renderMessages();
      } else {
        renderMessages();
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
  // No APK Android, quem mantém a localização sempre ligada é o
  // watcher nativo em segundo plano (com notificação fixa).
  if (isNativeAndroid()) { startNativeWatcher(); }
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
  stopNativeWatcher();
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
$$("[data-auth-mode]").forEach((btn) =>
  btn.addEventListener("click", () => setAuthMode(btn.dataset.authMode)));
$("#btn-continue-session").addEventListener("click", () => {
  if (lastKnownSession?.user) handleSession(lastKnownSession);
});

async function sendMagicLink(email, btn) {
  if (!email) return;
  btn.disabled = true;
  $("#auth-status").textContent = "Enviando o link…";
  try {
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) throw error;
    rememberAccount({ email });
    $("#auth-status").textContent =
      `Link enviado para ${email}! Abre seu e-mail neste aparelho e toca no link para entrar. (Pode cair no spam.) Depois de entrar, você continua logado neste aparelho.`;
    toast("Link mágico enviado ✉️");
  } catch (err) {
    $("#auth-status").textContent = friendlyError(err, "Não consegui enviar o link. Confere o e-mail e tenta de novo.");
  } finally {
    btn.disabled = false;
  }
}
$("#auth-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendMagicLink($("#auth-email-new").value.trim(), $("#auth-submit"));
});
$("#auth-otp-submit").addEventListener("click", () => {
  const email = $("#auth-email").value.trim();
  if (!email) { $("#auth-status").textContent = "Digita seu e-mail primeiro, aí eu mando o link/código."; return; }
  sendMagicLink(email, $("#auth-otp-submit"));
});

// Senha obrigatória no primeiro acesso: quem entrou pelo link/código
// do e-mail define a senha antes de o app liberar, para depois entrar
// no app da tela inicial sem voltar ao loop de pedir link. No Perfil
// fica só a troca de senha.
// O código de amigo (nome#1234) é público e NUNCA é credencial.
// Depois de criada, o formulário some da frente. O estado "já tem
// senha" mora no PERFIL (profiles.has_password, migration-006), para
// valer em qualquer aparelho/contexto — no iOS, Safari e app da tela
// inicial têm armazenamentos separados, então flag local sozinha não
// basta. A flag local e a detecção da sessão (claim amr) são só
// evidências extras que também marcam o perfil. A senha em si nunca
// é guardada: só o booleano.
const hasPasswordKey = (uid) => `pb_has_password_${uid}`;
let sessionPasswordUserId = null; // sessão atual aberta com senha (amr)
const hasPasswordPersistedFor = new Set(); // evita update repetido
function markHasPassword(uid) {
  if (!uid) return;
  saveJSON(hasPasswordKey(uid), true);
  if (uid === state.user?.id && state.profile) state.profile.has_password = true;
}
// Marca has_password=true no próprio perfil. Tolerante: banco ainda
// sem a migration-006 (ou perfil ainda não criado) não quebra nada —
// a flag local segura o estado neste aparelho até a coluna existir.
async function persistHasPassword(uid, { force = false } = {}) {
  markHasPassword(uid);
  if (!sb || !uid) return;
  if (!force && hasPasswordPersistedFor.has(uid)) return;
  try {
    const { data, error } = await sb.from("profiles")
      .update({ has_password: true }).eq("id", uid).select("id");
    if (error) throw error;
    // Sem linha atualizada = perfil ainda não existe; tenta de novo
    // depois que ele for criado (não marca como persistido).
    if (data?.length) hasPasswordPersistedFor.add(uid);
  } catch (err) {
    // Coluna ausente (migration-006 pendente): não repete a tentativa
    // a cada carregamento nesta sessão.
    if (/has_password|PGRST204|42703/i.test(String(err?.message || err?.code || ""))) {
      hasPasswordPersistedFor.add(uid);
    }
    console.warn("Não consegui marcar has_password no perfil (migration-006 pendente?):", err);
  }
}
// A sessão atual foi aberta com senha? O access token do Supabase
// traz o claim amr (métodos de autenticação). Só lemos o método —
// o token nunca vai para log nem para fora daqui.
function sessionUsedPassword(session) {
  try {
    const payloadPart = String(session?.access_token || "").split(".")[1];
    if (!payloadPart) return false;
    const base64 = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))));
    const amr = Array.isArray(payload?.amr) ? payload.amr : [];
    return amr.some((entry) =>
      entry === "password" || entry?.method === "password");
  } catch {
    return false;
  }
}
function userHasPassword() {
  if (!state.user) return false;
  return Boolean(
    state.profile?.has_password === true ||
    sessionPasswordUserId === state.user.id ||
    loadJSON(hasPasswordKey(state.user.id), false));
}
// Se há evidência local/da sessão de que a senha existe mas o perfil
// ainda não sabe (criou/logou em outro contexto ou antes da
// migration-006), sincroniza para o perfil uma vez.
function syncHasPasswordToProfile() {
  if (!state.user || !state.profile) return;
  if (state.profile.has_password === true) {
    markHasPassword(state.user.id);
    hasPasswordPersistedFor.add(state.user.id);
    return;
  }
  if (userHasPassword()) {
    state.profile.has_password = true;
    void persistHasPassword(state.user.id);
  }
}
// Trava do primeiro acesso: com perfil criado, mas sem nenhuma
// evidência de senha (profiles.has_password, sessão amr=password ou
// flag local), o app não libera até a pessoa definir a senha. Quem já
// tinha senha antes da migration-006 e está sem evidência pode ser
// pedido a definir de novo uma vez; se escolher a mesma, o envio
// reconhece e libera (ver formulário abaixo).
function needsPasswordSetup() {
  return mode === "real" && Boolean(state.user && state.profile) &&
    !userHasPassword();
}
function showPasswordGate() {
  if (!state.user) return;
  const alreadyVisible = passwordGateForUserId === state.user.id &&
    !$("#password-required-screen").hidden;
  passwordGateForUserId = state.user.id;
  setAppVisible(false);
  $("#auth-screen").hidden = true;
  $("#profile-screen").hidden = true;
  $("#password-required-screen").hidden = false;
  $("#password-required-email").value = state.user.email || "";
  $("#screen-title").textContent = "Crie sua senha";
  $("#screen-title").classList.remove("brand-title");
  $("#screen-subtitle").hidden = true;
  // Evento de auth/refresh de token não pode roubar o foco de quem
  // já está digitando a senha.
  if (!alreadyVisible) $("#required-password").focus();
}
function hidePasswordGate() {
  passwordGateForUserId = null;
  $("#password-required-screen").hidden = true;
  $("#required-password").value = "";
  $("#required-password-confirm").value = "";
  $("#password-required-status").textContent = "";
  $("#required-password").type = "password";
  $("#required-password-confirm").type = "password";
  const toggle = $("#btn-toggle-required-password");
  toggle.textContent = "Mostrar";
  toggle.setAttribute("aria-pressed", "false");
}
// Entra no app uma única vez por usuário nesta página, mesmo se um
// evento de auth e o formulário obrigatório chamarem ao mesmo tempo.
// Convite pendente e popup de localização moram em enterApp(), então
// continuam acontecendo depois que a senha é salva.
async function enterAppOnce() {
  const uid = state.user?.id;
  if (!uid) return;
  if (appEnteredForUserId === uid) return appEntryPromise;
  appEnteredForUserId = uid;
  appEntryPromise = (async () => {
    hidePasswordGate();
    await enterApp();
  })();
  try {
    await appEntryPromise;
  } catch (err) {
    appEnteredForUserId = null;
    throw err;
  } finally {
    appEntryPromise = null;
  }
}
// Ponto único depois que o perfil existe: sincroniza evidências de
// senha, mostra a trava se faltar senha ou libera o app.
async function continueAfterProfile() {
  syncHasPasswordToProfile();
  if (needsPasswordSetup()) {
    showPasswordGate();
    return false;
  }
  await enterAppOnce();
  return true;
}
$("#btn-toggle-required-password").addEventListener("click", () => {
  const show = $("#required-password").type === "password";
  $("#required-password").type = show ? "text" : "password";
  $("#required-password-confirm").type = show ? "text" : "password";
  const toggle = $("#btn-toggle-required-password");
  toggle.textContent = show ? "Ocultar" : "Mostrar";
  toggle.setAttribute("aria-pressed", String(show));
  $("#required-password").focus();
});
$("#password-required-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (mode !== "real" || !state.user || !state.profile) return;
  const password = $("#required-password").value;
  const confirm = $("#required-password-confirm").value;
  const status = $("#password-required-status");
  if (password.length < 8) {
    status.textContent = "A senha precisa de pelo menos 8 caracteres.";
    return;
  }
  if (password !== confirm) {
    status.textContent = "As duas senhas não são iguais. Confere e tenta de novo.";
    return;
  }
  const btn = $("#password-required-submit");
  btn.disabled = true;
  status.textContent = "Salvando sua senha…";
  let saved = false;
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    saved = true;
  } catch (err) {
    // Quem já tinha senha antes da migration-006 pode cair aqui sem
    // evidência no perfil. Se digitou a senha atual, ela existe:
    // registra o estado e libera, sem prender a pessoa na trava.
    if (/same password|different from the old/i.test(String(err?.message || err || ""))) {
      saved = true;
    } else {
      status.textContent = friendlyError(err, "Não consegui salvar a senha. Tenta de novo em instantes.");
    }
  }
  if (!saved) {
    btn.disabled = false;
    return;
  }
  sessionPasswordUserId = state.user.id;
  await persistHasPassword(state.user.id, { force: true });
  renderPasswordCard(false);
  toast("Senha salva 🔑");
  try {
    await enterAppOnce();
  } catch (err) {
    // A senha já foi salva; se a entrada falhar, não volta para a trava.
    toast(friendlyError(err, "Senha salva, mas não consegui abrir o app. Recarrega a página?"), true);
  } finally {
    btn.disabled = false;
  }
});
$("#btn-password-required-sign-out").addEventListener("click", () => {
  void signOutCurrentDevice();
});

function renderPasswordCard(expanded = false) {
  const has = userHasPassword();
  $("#password-summary").textContent = has
    ? "Senha criada ✓ — você entra com e-mail e senha em outro aparelho."
    : "Para entrar sem esperar o e-mail.";
  const toggle = $("#btn-toggle-password-form");
  toggle.textContent = has ? "Trocar senha" : "Criar senha";
  toggle.hidden = expanded;
  toggle.setAttribute("aria-expanded", String(expanded));
  $("#password-change-form").hidden = !expanded;
  if (!expanded) {
    $("#new-password").value = "";
    $("#confirm-password").value = "";
    $("#password-status").textContent = "";
  }
}
$("#btn-toggle-password-form").addEventListener("click", () => {
  renderPasswordCard(true);
  $("#new-password").focus();
});
$("#btn-cancel-password").addEventListener("click", () => renderPasswordCard(false));
$("#password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#auth-email").value.trim();
  const password = $("#auth-password").value;
  if (!email) return;
  if (!password) {
    $("#auth-status").textContent =
      "Digita sua senha — ou toca em “Entrar pelo e-mail” se ainda não definiu uma; você cria a senha logo depois de entrar.";
    return;
  }
  const btn = $("#password-submit");
  btn.disabled = true;
  $("#auth-status").textContent = "Entrando…";
  try {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    $("#auth-password").value = "";
    // Entrou com senha: ela existe. Marca no perfil (vale em qualquer
    // aparelho/contexto) além da flag local.
    if (data.user?.id) sessionPasswordUserId = data.user.id;
    await persistHasPassword(data.user?.id);
    rememberAccount({ email });
    await handleSession(data.session);
  } catch (err) {
    $("#auth-status").textContent = friendlyError(err, "Não consegui entrar com senha. Confere e tenta de novo, ou usa o link/código do e-mail.");
  } finally {
    btn.disabled = false;
  }
});

$("#password-change-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const password = $("#new-password").value;
  const confirm = $("#confirm-password").value;
  if (password.length < 8) {
    $("#password-status").textContent = "A senha precisa de pelo menos 8 caracteres.";
    return;
  }
  if (password !== confirm) {
    $("#password-status").textContent = "As duas senhas não são iguais. Confere e tenta de novo.";
    return;
  }
  const btn = $("#password-change-submit");
  btn.disabled = true;
  $("#password-status").textContent = "Salvando sua senha…";
  try {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    // Criou/trocou: marca no perfil para valer em todo aparelho.
    await persistHasPassword(state.user?.id, { force: true });
    renderPasswordCard(false); // fecha o formulário: some da frente
    toast("Senha salva 🔑");
  } catch (err) {
    $("#password-status").textContent = friendlyError(err, "Não consegui salvar a senha. Tenta de novo em instantes.");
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
    // Se a conta já tinha senha antes do perfil existir, marca agora.
    syncHasPasswordToProfile();
    rememberAccount({ name: profile.display_name, code: profile.invite_code, email: state.user?.email });
    $("#profile-screen").hidden = true;
    toast(`Bem-vindo(a), ${name}! Seu código é ${profile.invite_code}`);
    await continueAfterProfile();
  } catch (err) {
    $("#profile-status").textContent = friendlyError(err, "Não consegui criar o perfil. Tenta de novo?");
  } finally {
    btn.disabled = false;
  }
});

$("#btn-copy-invite").addEventListener("click", async () => {
  const code = state.myInviteCode || state.profile?.invite_code;
  if (!code) { toast("Convite ainda carregando… tenta de novo em instantes.", true); return; }
  const link = `${location.origin}${location.pathname}?convite=${encodeURIComponent(code)}`;
  try {
    await navigator.clipboard.writeText(link);
    toast("Link de convite copiado! Manda para seus amigos 💌");
  } catch {
    prompt("Copia seu link de convite:", link);
  }
});

// Sair limpa a sessão deste aparelho, mas mantém nome/código/e-mail
// lembrados para a tela de login já vir preenchida (sem senha, nunca).
// Também é a saída discreta da tela obrigatória de senha, para quem
// entrou na conta errada pelo link do e-mail.
async function signOutCurrentDevice() {
  if (!confirm("Sair da conta neste aparelho? Você continua logado nos outros e pode entrar de novo quando quiser.")) return;
  stopWatchingLocation();
  if (realtimeChannel) { await sb.removeChannel(realtimeChannel); realtimeChannel = null; }
  await sb.auth.signOut();
  location.reload();
}
$("#btn-sign-out").addEventListener("click", () => {
  void signOutCurrentDevice();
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
    const friends = state.people;
    if (friends.length && Math.random() < 0.5) {
      simulateIncoming(friends[Math.floor(Math.random() * friends.length)],
        REPLIES[Math.floor(Math.random() * REPLIES.length)]);
    }
  }, 45000);
}

// Reconciliação periódica no modo real: garante que pins/pedidos reflitam o
// servidor mesmo se algum evento de Realtime se perder (ex.: DELETE).
setInterval(() => {
  if (document.hidden) return;
  if (mode === "real" && state.user && state.profile) scheduleReload();
  renderPeople(); syncMarkers(); // atualiza "visto há X" e pin apagado
}, 60000);
// Ao voltar para o app, atualiza minha posição na hora (se o
// compartilhamento estiver ligado) — com o app fechado ela não
// atualiza em segundo plano, fica a última posição conhecida.
function refreshMyLocationOnReturn() {
  if (document.hidden || !iAmSharing()) return;
  if (mode === "real" && (!state.user || !state.profile)) return;
  if (mode === "real") startWatchingLocation();
  requestMyPosition({ center: false, silent: true });
  // Re-renderiza frescor ("agora" -> "há X") dos amigos na lista/pins.
  renderPeople(); syncMarkers();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  refreshMyLocationOnReturn();
  if (mode === "real" && state.user && state.profile) {
    scheduleReload();
    if (state.activeScreen === "chat") refreshChat().catch((err) => console.error(err));
  }
});
window.addEventListener("focus", refreshMyLocationOnReturn);
window.addEventListener("pageshow", refreshMyLocationOnReturn);

// ---------- Início ----------
async function init() {
  if (mode === "demo") {
    $("#demo-banner").hidden = false;
    $("#add-friend-help").textContent =
      "A localização aparece quando a pessoa aceitar.";
    syncSharingUI();
    renderPeople();
    renderMessages();
    renderNotificationsCard();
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
  registerServiceWorker();
}
init();
