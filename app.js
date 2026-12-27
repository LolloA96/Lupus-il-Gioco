// app.js: Lupus, compagno di gioco per partite dal vivo.
// Il telefono serve a scoprire il ruolo; solo il narratore ha una schermata di conduzione.

// ---------------------------------------------------------------- RUOLI
const ROLES = [
  { id: "lupo", label: "Lupo", description: "Ogni notte scegli una vittima insieme agli altri lupi. Di giorno, non farti scoprire." },
  { id: "contadino", label: "Contadino", description: "Non hai poteri: osserva, ascolta e scova i lupi nel villaggio." },
  { id: "comandante", label: "Comandante", description: "Ogni notte proteggi una persona. Puoi salvare anche te stesso, ma per una notte sola." },
  { id: "veggente", label: "Veggente", description: "Ogni notte indichi una persona e scopri se è un lupo." },
  { id: "mitomane", label: "Mitomane", max: 1, description: "La prima notte indichi una persona, poi guardi la tua carta: ti dirà chi sei diventato. Giochi con quel ruolo dal turno dopo." },
  { id: "strega", label: "Strega", description: "Dalla seconda notte indichi chi credi sia un lupo. Se indovini, puoi riportare in vita una persona morta nei turni precedenti." }
];
const roleOf = id => ROLES.find(r => r.id === id);
// Il contadino ha due carte: si parte dal nome, ma vale la scelta fatta dal giocatore nella stanza
// `face` è la carta presa dal Mitomane: vale solo per la partita in cui è stata scelta
const farmerOf = person => (room && room.phase !== "lobby" && person?.face?.round === room.round && person.face.id)
  || person?.farmer || guessFarmer(person?.name);
const faceOf = (roleId, person) => roleId === "contadino" ? farmerOf(person) : roleId;
const labelOf = (roleId, person) => faceOf(roleId, person) === "contadina" ? "Contadina" : roleOf(roleId).label;
const cardImg = id => `img/carte/${id}.webp?v=2`;               // 900 px: carta tenuta in mano o ingrandita
const smallImg = id => `img/carte/piccole/${id}.webp`;          // 540 px: griglie, elenchi, narratore

// Carta con l'illustrazione; la maschera segna chi all'inizio era il Mitomane
const wasMitomane = id => room.dealt?.[id] === "mitomane" && room.assignments?.[id] !== "mitomane";
const cardArt = (roleId, person, masked, props = {}) => el("span", { class: props.class || "art" },
  el("img", { src: (props.full ? cardImg : smallImg)(faceOf(roleId, person)), alt: labelOf(roleId, person), width: 800, height: 800, draggable: "false" }),
  masked && el("img", { class: "mask", src: "img/maschera.webp", alt: "Era il Mitomane", draggable: "false" }));

const MIN_PLAYERS = 3;
const ROOM_LIFETIME = 12 * 60 * 60 * 1000; // dopo 12 ore il nome della stanza torna libero
const SESSION_KEY = "lupus-session";
const NARRATOR_KEY = "lupus-narrator";
const NAME_KEY = "lupus-name";

// ---------------------------------------------------------------- STATO
let session = load(SESSION_KEY); // { roomId, playerId }
let room = null;                 // ultimo contenuto della stanza
let unsubscribe = null;
let choosingRoles = false;       // l'host sta scegliendo i personaggi
let counts = null;               // personaggi scelti dall'host
let narrator = null;             // andamento della partita, solo sul telefono del narratore
let gameSignature = "";
let refreshGame = null;          // aggiorna la schermata senza ricostruirla
const knownPlayers = new Set();

// ---------------------------------------------------------------- UTILITÀ
const $ = id => document.getElementById(id);
const DELETE = firebase.firestore.FieldValue.delete();

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* navigazione privata: si gioca comunque, senza ripresa */ }
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value === undefined || value === null || value === false) return;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  });
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
const button = (label, onclick, style = "primary", props = {}) =>
  el("button", { type: "button", class: `btn ${style}`, onclick, ...props }, label);

const slug = text => text.trim().toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const newId = () => "p" + Math.random().toString(36).slice(2, 10);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let toastTimer;
function toast(message) {
  const box = $("toast");
  box.textContent = message;
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 3500);
}

// Apre un foglio dal basso; la promessa restituisce il valore scelto, o null se si chiude
let sheetTimer = null;
function hideSheet() {
  const dialog = $("dialog");
  if (!dialog.open || sheetTimer) return;
  dialog.style.transform = dialog.style.transition = "";
  dialog.classList.add("closing");
  sheetTimer = setTimeout(() => dialog.close(), 240);
}
let sheetDone = null; // chiude i conti con il foglio precedente, se se ne apre un altro prima che sia sparito
function openDialog(title, text, choices, extra) {
  const dialog = $("dialog");
  if (dialog.open) dialog.close();
  sheetDone?.();
  return new Promise(resolve => {
    let result = null;
    dialog.replaceChildren(
      el("div", { class: "sheet-head" }, el("div", { class: "grabber" }), el("h2", {}, title)),
      el("div", { class: "sheet-body" },
        text ? el("p", {}, text) : "",
        extra || "",
        ...choices.map(({ label, value, style }) =>
          button(label, () => { result = value; hideSheet(); }, style))),
      extra ? el("button", { type: "button", class: "sheet-close", "aria-label": "Chiudi", onclick: hideSheet }, "✕") : ""
    );
    sheetDone = () => {
      sheetDone = null;
      clearTimeout(sheetTimer);
      sheetTimer = null;
      dialog.classList.remove("closing");
      dialog.style.transform = dialog.style.transition = "";
      resolve(result);
    };
    // L'avviso di chiusura arriva in ritardo: se nel frattempo si è aperto un altro foglio non lo riguarda
    dialog.onclose = () => { if (!dialog.open) sheetDone?.(); };
    dialog.showModal();
  });
}

// Il foglio segue il dito e si chiude tirandolo giù, dall'intestazione o dal contenuto quando è in cima
(function sheetGesture() {
  const dialog = $("dialog");
  let drag = null;
  let touch = null;
  dialog.addEventListener("click", e => {
    const box = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientY < box.top || e.clientX < box.left || e.clientX > box.right)) hideSheet();
  });
  const grab = (y, time) => {
    if (sheetTimer) return;
    const current = new DOMMatrix(getComputedStyle(dialog).transform).m42; // riparte da dove si trova ora
    drag = { start: y - current, y: current, speed: 0, lastY: y, lastT: time };
    dialog.style.transition = "none";
  };
  const move = (y, time) => {
    if (!drag) return;
    const dy = y - drag.start;
    drag.y = dy < 0 ? dy * 0.2 : dy; // verso l'alto oppone resistenza
    const dt = time - drag.lastT;
    if (dt > 0) drag.speed = (y - drag.lastY) / dt;
    drag.lastY = y;
    drag.lastT = time;
    dialog.style.transform = `translateY(${drag.y}px)`;
  };
  const release = () => {
    if (!drag) return;
    const landing = drag.y + drag.speed * 200;
    drag = null;
    dialog.style.transition = "";
    if (landing > Math.min(130, dialog.offsetHeight / 3)) hideSheet();
    else dialog.style.transform = "";
  };
  dialog.addEventListener("pointerdown", e => {
    if (!e.target.closest(".sheet-head")) return;
    dialog.setPointerCapture(e.pointerId);
    grab(e.clientY, e.timeStamp);
  });
  dialog.addEventListener("pointermove", e => { if (!touch) move(e.clientY, e.timeStamp); });
  dialog.addEventListener("pointerup", () => { if (!touch) release(); });
  dialog.addEventListener("pointercancel", () => { if (!touch) release(); });

  dialog.addEventListener("touchstart", e => {
    const body = e.target.closest(".sheet-body");
    touch = body && e.touches.length === 1 ? { body, y: e.touches[0].clientY, x: e.touches[0].clientX, mine: null } : null;
  }, { passive: true });
  dialog.addEventListener("touchmove", e => {
    if (!touch) return;
    const { clientX: x, clientY: y } = e.touches[0];
    // Il primo movimento decide: in cima e verso il basso si tira il foglio, altrimenti scorre l'elenco
    if (touch.mine === null) {
      if (Math.hypot(x - touch.x, y - touch.y) < 4) return;
      touch.mine = touch.body.scrollTop <= 0 && y - touch.y > Math.abs(x - touch.x);
      if (touch.mine) grab(y, e.timeStamp);
    }
    if (!touch.mine) return;
    e.preventDefault();
    move(y, e.timeStamp);
  }, { passive: false });
  const lift = () => {
    if (touch?.mine) release();
    touch = null;
  };
  dialog.addEventListener("touchend", lift);
  dialog.addEventListener("touchcancel", lift);
})();
const ask = (title, text, label) => openDialog(title, text, [
  { label, value: true, style: "primary" },
  { label: "Indietro", value: null, style: "ghost" }
]);

const roomRef = () => db.collection("rooms").doc(session.roomId);
async function updateRoom(changes) {
  try {
    await roomRef().update(changes);
    return true;
  } catch (err) {
    // La stanza non c'è più ma questo telefono non se n'era ancora accorto
    if (err.code === "not-found") {
      if (session) leaveLocally("La stanza è stata chiusa.");
      return false;
    }
    console.error("Errore aggiornamento stanza:", err);
    toast("Connessione non riuscita. Riprova.");
    return false;
  }
}

// ---------------------------------------------------------------- LETTURA STANZA
const isHost = () => room?.hostId === session?.playerId;
const isNarrator = () => room?.narratorId === session?.playerId;
const everyone = () => Object.entries(room.people)
  .map(([id, p]) => ({ id, ...p })).sort((a, b) => a.joinedAt - b.joinedAt);
const players = () => everyone().filter(p => p.id !== room.narratorId);
const dealtPlayers = () => everyone().filter(p => room.assignments?.[p.id]);
const nameOf = id => room.people[id]?.name || "Giocatore";

// Safari mostra il contorno di selezione anche a chi tocca: si ricorda se si usa il dito o la tastiera
addEventListener("pointerdown", () => document.documentElement.classList.add("by-touch"), true);
addEventListener("keydown", e => { if (e.key === "Tab") document.documentElement.classList.remove("by-touch"); }, true);

// ---------------------------------------------------------------- NAVIGAZIONE
let currentView = "home";
let scene = "";      // ora del giorno richiesta dalla partita
let sceneShown = ""; // ultima ora mostrata: da qui parte l'animazione
// Durante la partita comanda il gioco; fuori ("home" e "dusk", cioè stanza e carte) si segue l'ora vera
const SCENES = { night: 0.75, dawn: 0.13, day: 0.25, "win-village": 0.25, "win-wolves": 0.75 };
// Il giocatore aspetta il via: il villaggio resta in piena vista
const waitingForStart = () => currentView === "game" && room?.phase === "ready" && !!room.narratorId && !isNarrator() && !!room.assignments?.[session.playerId];
function applyScene() {
  const playing = currentView === "game" && !!room;
  const now = playing ? scene : session && currentView === "rules" ? sceneShown || "dusk" : "home";
  const body = document.body;
  body.dataset.scene = now;
  body.classList.toggle("at-home", currentView === "home");
  body.classList.toggle("narrating", playing && isNarrator() && inMatch());
  // Dove ci sono molti contenuti il villaggio si attenua
  $("village").classList.toggle("veil", currentView === "rules" || (now === "dusk" && !waitingForStart()) || (playing && room.phase === "end"));
  if (now === sceneShown) return;
  if (!(now in SCENES)) Village.clock();
  else if (sceneShown) Village.animateTo(SCENES[now]);
  else Village.set(SCENES[now]);
  sceneShown = now;
}
function setScene(name) {
  scene = name;
  applyScene();
}
// Nella home scorre la pagina, altrove solo la parte sopra la barra
function toTop(behavior = "instant") {
  window.scrollTo(0, 0);
  $("page").scrollTo({ top: 0, behavior });
}
function showView(view) {
  if ($("roleZoom").open) resetRoleCard();
  currentView = view;
  applyScene();
  $("viewHome").classList.toggle("hidden", view !== "home");
  $("viewGame").classList.toggle("hidden", view !== "game");
  $("viewRules").classList.toggle("hidden", view !== "rules");
  $("navRules").classList.toggle("active", view === "rules");
  $("navHome").classList.toggle("active", view !== "rules");
  toTop();
}
function syncNav() {
  $("navHomeLabel").textContent = session ? "Partita" : "Home";
  $("navHome").setAttribute("aria-label", session ? "Partita" : "Home");
  $("navNew").classList.toggle("hidden", !!session);
  $("homeActions").classList.toggle("hidden", !!session || !!invitedTo);
  $("homeResume").classList.toggle("hidden", !session);
}
// Il telefono risponde al tocco solo con questo ascoltatore attivo (iOS)
document.addEventListener("touchstart", () => {}, { passive: true });
$("navHome").addEventListener("click", () => showView(session && room ? "game" : "home"));
$("navRules").addEventListener("click", () => showView("rules"));
$("navNew").addEventListener("click", () => openForm("formCreate"));
$("btnOpenCreate").addEventListener("click", () => openForm("formCreate"));
$("btnOpenJoin").addEventListener("click", () => openForm("formJoin"));
$("btnOpenRules").addEventListener("click", () => showView("rules"));

// ---------------------------------------------------------------- INGRESSO
let invitedTo = ""; // stanza ricevuta con il link o il QR code
const forms = Object.fromEntries(["formCreate", "formJoin", "formJoinLink"].map(id => [id, $(id)]));
const nameInputs = ["inputNameCreate", "inputNameJoin", "inputNameLink"].map($);

function openForm(id) {
  const form = forms[id];
  form.querySelector(".form-error").textContent = "";
  openDialog(id === "formCreate" ? "Crea una partita" : "Entra in una stanza", "", [], form);
}

function showInvite(roomId) {
  invitedTo = roomId || "";
  forms.formJoinLink.classList.toggle("hidden", !roomId);
  $("linkRoomName").textContent = invitedTo.replace(/-/g, " ");
  if (!roomId && location.search) history.replaceState(null, "", location.pathname);
  syncNav();
}
$("btnLinkBack").addEventListener("click", () => showInvite(null));

function onSubmit(formId, action) {
  forms[formId].addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector(".btn.primary");
    const error = form.querySelector(".form-error");
    const label = submit.textContent;
    error.textContent = "";
    submit.disabled = true;
    submit.textContent = "Un momento…";
    try {
      await action();
    } catch (err) {
      if (!err.friendly) console.error(err);
      error.textContent = err.friendly || "Connessione non riuscita. Riprova.";
    } finally {
      submit.textContent = label;
      submit.disabled = false;
    }
  });
}
const friendly = message => Object.assign(new Error(message), { friendly: message });

async function createRoom(roomName, playerName) {
  const roomId = slug(roomName);
  if (!roomId || !playerName) throw friendly("Scrivi il nome della stanza e il tuo nome.");
  const playerId = newId();
  const ref = db.collection("rooms").doc(roomId);
  await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    const old = doc.exists ? doc.data() : null;
    const finished = old && (old.ended || old.phase === "end");
    if (old && !finished && Date.now() - (old.createdAt || 0) < ROOM_LIFETIME) {
      throw friendly("Esiste già una stanza con questo nome. Scegline un altro.");
    }
    tx.set(ref, {
      createdAt: Date.now(),
      roomName,
      phase: "lobby",
      hostId: playerId,
      narratorId: null, // null: si gioca senza; "": da scegliere; altrimenti l'id di chi conduce
      people: { [playerId]: { name: playerName, joinedAt: Date.now() } }
    });
  });
  enterRoom(roomId, playerId, playerName);
}

async function joinRoom(roomName, playerName) {
  const roomId = slug(roomName);
  if (!roomId || !playerName) throw friendly("Scrivi il nome della stanza e il tuo nome.");
  const playerId = newId();
  const ref = db.collection("rooms").doc(roomId);
  await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    const data = doc.exists ? doc.data() : null;
    if (!data?.people) throw friendly("Stanza non trovata. Controlla il nome.");
    if (data.phase !== "lobby" && data.phase !== "end") {
      throw friendly("La partita è già iniziata. Entra alla prossima.");
    }
    if (Object.values(data.people).some(p => p.name.toLowerCase() === playerName.toLowerCase())) {
      throw friendly("C’è già un giocatore con questo nome. Scegline un altro.");
    }
    tx.update(ref, { [`people.${playerId}`]: { name: playerName, joinedAt: Date.now() } });
  });
  enterRoom(roomId, playerId, playerName);
}

onSubmit("formCreate", () => createRoom($("inputRoomNameCreate").value.trim(), $("inputNameCreate").value.trim()));
onSubmit("formJoin", () => joinRoom($("inputRoomId").value.trim(), $("inputNameJoin").value.trim()));
onSubmit("formJoinLink", () => joinRoom(invitedTo, $("inputNameLink").value.trim()));

function rememberName(name) {
  nameInputs.forEach(input => { input.value = name || ""; });
}

function enterRoom(roomId, playerId, playerName) {
  session = { roomId, playerId };
  save(SESSION_KEY, session);
  save(NAME_KEY, playerName);
  rememberName(playerName);
  document.activeElement?.blur(); // chiude la tastiera prima di cambiare schermata
  hideSheet();
  showInvite(null);
  listen();
}

function listen() {
  let lastContent = "";
  let first = true;
  syncNav();
  unsubscribe = roomRef().onSnapshot({ includeMetadataChanges: true }, doc => {
    // Senza rete la stanza può sembrare inesistente: si aspetta la risposta del server
    if (!doc.exists && doc.metadata.fromCache) return;
    if (!doc.exists) return leaveLocally("La stanza è stata chiusa.");
    const data = doc.data();
    if (!data.people?.[session.playerId]) return leaveLocally("Non sei più in questa stanza.");
    // Firebase avvisa anche solo per confermare ciò che è già sullo schermo: non serve ridisegnare
    const content = JSON.stringify(data);
    if (!first && content === lastContent) return;
    lastContent = content;
    const phaseChanged = room?.phase !== data.phase;
    room = data;
    preloadCards();
    renderGame();
    if (first || phaseChanged) showView("game");
    first = false;
  }, err => {
    console.error("Errore lettura stanza:", err);
    toast("Connessione persa. Ricarica la pagina.");
  });
}

// Scarica e prepara le carte mentre si aspetta, così al primo tocco si girano senza ritardi.
// Le chiede tutte, uguali per tutti: dal traffico non si capisce quale carta è toccata
let cardsReady = false;
function preloadCards() {
  if (cardsReady) return;
  cardsReady = true;
  const load = () => ["retro", "lupo", "contadino", "contadina", "comandante", "veggente", "mitomane", "strega"].forEach(id => {
    const img = new Image();
    img.src = cardImg(id);
  });
  // Le due illustrazioni del finale: anche queste sempre tutte e due
  setTimeout(() => Object.values(VICTORY).forEach(({ src }) => { new Image().src = src; }), 4000);
  setTimeout(load, 800); // prima viene la schermata, poi il resto
}

function leaveLocally(message) {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
  session = room = narrator = counts = refreshGame = null;
  choosingRoles = false;
  gameSignature = scene = sceneShown = "";
  knownPlayers.clear();
  save(SESSION_KEY, null);
  save(NARRATOR_KEY, null);
  Sounds.stopAll();
  keepScreenOn(false);
  if ($("dialog").open) $("dialog").close();
  syncNav();
  showView("home");
  if (message) toast(message);
}

// Fasi: "lobby" stanza, "ready" il narratore aspetta che siano tutti pronti, "reveal" ognuno guarda la carta, "play", "end"
const inMatch = () => ["ready", "reveal", "play"].includes(room.phase);

// Se esce chi conduce, il posto di narratore torna libero
const removal = playerId => ({
  [`people.${playerId}`]: DELETE,
  ...(room.narratorId === playerId && { narratorId: inMatch() ? null : "" })
});

async function leaveRoom() {
  if (isHost()) {
    if (!await ask("Chiudere la stanza?", "La partita finisce per tutti.", "Chiudi la stanza")) return;
    if (!session) return;
    try { await roomRef().delete(); } catch (err) {
      console.error(err);
      toast("Connessione non riuscita. Riprova.");
    }
    return; // l'ascolto della stanza riporta tutti alla Home
  }
  const inGame = inMatch();
  if (!await ask("Uscire dalla stanza?", inGame && isNarrator()
    ? "Sei il narratore: gli altri continueranno senza."
    : inGame ? "Non potrai rientrare finché la partita non finisce." : "", "Esci")) return;
  if (!session) return;
  // A partita in corso il giocatore resta nell'elenco del narratore
  const removable = room.phase === "lobby" || room.phase === "end" || isNarrator();
  if (removable && !await updateRoom(removal(session.playerId))) return;
  if (session) leaveLocally();
}

// ---------------------------------------------------------------- SCHERMATE DI GIOCO
function renderGame() {
  if (room.narratorId === "") choosingRoles = false; // il narratore è uscito: si torna a sceglierlo
  const mine = room.assignments?.[session.playerId];
  const signature = [room.phase, room.round, mine, room.hostId,
    room.phase === "lobby" && !choosingRoles ? "" : room.narratorId, choosingRoles].join("|");
  if (signature === gameSignature && refreshGame) return refreshGame();
  gameSignature = signature;
  if (!waitingForStart()) closeRules();
  refreshGame = null;
  keepScreenOn(room.phase === "play"); // così tutti vedono cambiare il cielo
  if (room.phase !== "play") Sounds.stopAll();
  if (room.phase === "lobby") setScene("dusk");
  if (room.phase === "lobby") return choosingRoles && isHost() ? renderRolePicker() : renderLobby();
  choosingRoles = false;
  if (room.phase === "end") return renderEnd();
  if (isNarrator()) return room.phase === "play" ? renderNarrator() : renderWaiting();
  if (!mine) return renderSpectator();
  if (room.phase === "play") return renderTable(mine);
  setScene("dusk");
  // Se il narratore esce prima del via non c'è più nessuno da aspettare: si passa alle carte
  if (room.phase === "ready" && room.narratorId) return renderReady();
  renderMyCard(mine);
}

// Sostituisce la schermata mantenendo il focus sul pulsante appena usato
function mount(...nodes) {
  const key = document.activeElement?.dataset?.key;
  $("viewGame").replaceChildren(...nodes.flat().filter(Boolean));
  if (key) $("viewGame").querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
}

function avatar(player, index) {
  const initials = player.name.split(/\s+/).filter(Boolean).map(w => [...w][0]).join("").slice(0, 2).toUpperCase();
  return el("span", { class: `avatar tone-${index % 6}`, "aria-hidden": "true" }, initials);
}

// --- Stanza d'attesa
const inviteLink = () => `${location.origin}${location.pathname}?stanza=${encodeURIComponent(session.roomId)}`;

function qrImage() {
  if (typeof qrcode !== "function") return null;
  const qr = qrcode(0, "M");
  qr.addData(inviteLink());
  qr.make();
  return el("img", { class: "qr", src: qr.createDataURL(8, 16), alt: "QR code per entrare nella stanza" });
}

async function shareInvite() {
  const url = inviteLink();
  if (navigator.share) {
    try { await navigator.share({ title: "Lupus", text: `Entra nella stanza «${room.roomName}»`, url }); } catch { /* annullato */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copiato.");
  } catch {
    toast(url);
  }
}

function renderLobby() {
  const host = isHost();
  const list = el("ul", { class: "people" });
  const status = el("p", { class: "lead center" });
  const start = button("Scegli i personaggi", () => { choosingRoles = true; renderGame(); toTop(); });
  const toggle = el("input", {
    type: "checkbox", class: "switch", id: "narratorSwitch",
    onchange: e => updateRoom({ narratorId: e.target.checked ? "" : null })
  });
  // Facoltativa: senza scelta decide farmerOf in base al nome. Un secondo tocco annulla la scelta
  const farmer = el("div", { class: "farmer-pick", role: "group", "aria-label": "Contadino o contadina, facoltativo" });
  const farmerPanel = el("div", { class: "panel" },
    el("strong", {}, "Contadino o contadina? ", el("small", { class: "optional" }, "Facoltativo")),
    el("p", { class: "farmer-note" }, "Se il tuo ruolo sarà il contadino, sulla carta vedrai la figura che scegli qui. Il ruolo è lo stesso. Se non scegli, ci basiamo sul tuo nome."),
    farmer);
  const picker = el("div", { class: "narrator-pick", role: "radiogroup", "aria-label": "Chi fa il narratore?" });

  refreshGame = () => {
    list.replaceChildren(...everyone().map((p, i) => {
      const isNew = !knownPlayers.has(p.id);
      knownPlayers.add(p.id);
      const tag = p.id === room.narratorId ? "Narratore" : p.id === room.hostId ? "Host" : "";
      return el("li", { class: isNew ? "arrive" : "" },
        avatar(p, i),
        el("span", { class: "person-name" }, p.name + (p.id === session.playerId ? " (tu)" : "")),
        tag && el("span", { class: "tag" }, tag),
        host && p.id !== session.playerId && el("button", {
          type: "button", class: "icon-btn", "aria-label": `Rimuovi ${p.name}`,
          onclick: async () => {
            if (await ask(`Rimuovere ${p.name}?`, "", "Rimuovi") && session) updateRoom(removal(p.id));
          }
        }, "✕"));
    }));
    const n = players().length;
    const mine = room.people[session.playerId]?.farmer;
    farmerPanel.classList.toggle("hidden", isNarrator()); // il narratore non riceve una carta
    farmer.classList.toggle("chosen", !!mine);
    farmer.replaceChildren(...[["contadino", "Contadino"], ["contadina", "Contadina"]].map(([id, label]) => el("button", {
      type: "button", "aria-pressed": String(id === mine), "aria-label": label,
      onclick: () => updateRoom({ [`people.${session.playerId}.farmer`]: id === mine ? DELETE : id })
    }, el("img", { src: smallImg(id), alt: "" }))));
    const withNarrator = typeof room.narratorId === "string";
    const toChoose = withNarrator && !room.people[room.narratorId];
    toggle.checked = withNarrator;
    picker.classList.toggle("hidden", !withNarrator);
    picker.replaceChildren(...(withNarrator ? everyone() : []).map((p, i) => el("button", {
      type: "button", role: "radio", "aria-checked": String(p.id === room.narratorId),
      onclick: () => updateRoom({ narratorId: p.id })
    }, avatar(p, i), el("span", {}, p.id === session.playerId ? "Io" : p.name))));
    start.disabled = toChoose || n < MIN_PLAYERS;
    status.textContent = isNarrator() && !host
      ? "Sei il narratore: condurrai tu la partita."
      : !host
        ? "Aspetta che l’host faccia partire la partita."
        : toChoose
          ? "Tocca chi farà il narratore."
          : n < MIN_PLAYERS
            ? `Servono almeno ${MIN_PLAYERS} giocatori${withNarrator ? ", oltre al narratore" : ""}. Ora ${n === 1 ? "ce n’è 1" : `sono ${n}`}.`
            : `${n} giocatori pronti a ricevere un ruolo${withNarrator ? "" : ", senza narratore"}.`;
  };

  mount(
    el("p", { class: "eyebrow center" }, "Stanza"),
    el("h1", { class: "title center" }, room.roomName),
    el("div", { class: "panel center" },
      host && qrImage(),
      host && el("p", {}, "Fai inquadrare il codice con la fotocamera del telefono."),
      button("Condividi il link", shareInvite, "outline")),
    list,
    farmerPanel,
    host && el("div", { class: "panel" },
      el("label", { class: "row", for: "narratorSwitch" },
        el("span", {}, el("strong", {}, "C’è un narratore"),
          el("small", {}, "Conduce la partita e non riceve una carta.")),
        toggle),
      picker),
    status,
    host && start,
    button(host ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost")
  );
  refreshGame();
}

// --- Scelta dei personaggi
function suggestedCounts(n) {
  const c = { lupo: n >= 12 ? 3 : n >= 7 ? 2 : 1, veggente: n >= 4 ? 1 : 0, comandante: n >= 6 ? 1 : 0, strega: n >= 8 ? 1 : 0, mitomane: n >= 10 && room.narratorId ? 1 : 0 };
  c.contadino = n - Object.values(c).reduce((a, b) => a + b, 0);
  return c;
}
const totalCount = () => ROLES.reduce((sum, r) => sum + (counts[r.id] || 0), 0);

function renderRolePicker() {
  counts = counts || room.roleCounts || null;
  if (!counts || totalCount() !== players().length) counts = suggestedCounts(players().length);
  // Il Mitomane si trasforma solo attraverso il narratore: senza, il suo posto va a un contadino
  if (!room.narratorId && counts.mitomane) counts = { ...counts, mitomane: 0, contadino: (counts.contadino || 0) + counts.mitomane };

  const summary = el("p", { class: "summary", role: "status" });
  const deal = button("Distribuisci le carte", dealRoles);
  const updaters = [];

  const cards = ROLES.map(role => {
    const value = el("output", {}, "0");
    const change = delta => { counts[role.id] = (counts[role.id] || 0) + delta; refreshGame(); };
    const minus = el("button", { type: "button", "aria-label": `Togli ${role.label}`, onclick: () => change(-1) });
    const plus = el("button", { type: "button", "aria-label": `Aggiungi ${role.label}`, onclick: () => change(1), class: "plus" });
    const locked = role.id === "mitomane" && !room.narratorId;
    const card = el("div", { class: "pick" },
      el("img", { src: smallImg(role.id), alt: role.label, width: 800, height: 800 }),
      locked ? el("p", { class: "pick-note" }, "Solo con un narratore") : el("div", { class: "stepper" }, minus, value, plus));
    updaters.push(() => {
      const n = counts[role.id] || 0;
      value.textContent = n;
      minus.disabled = n === 0;
      plus.disabled = n >= (role.max || Infinity);
      card.classList.toggle("off", n === 0);
    });
    return card;
  });

  refreshGame = () => {
    updaters.forEach(fn => fn());
    const total = totalCount();
    const needed = players().length;
    const wolves = counts.lupo || 0;
    const problem = total < needed ? `Manca${needed - total === 1 ? "" : "no"} ${plural(needed - total, "personaggio", "personaggi")}.`
      : total > needed ? `${plural(total - needed, "personaggio", "personaggi")} di troppo.`
      : wolves === 0 ? "Serve almeno un lupo."
      : wolves * 2 >= needed ? "Troppi lupi: vincerebbero subito." : "";
    summary.textContent = `${total} su ${needed}. ${problem || "Tutto pronto."}`;
    summary.classList.toggle("ok", !problem);
    deal.disabled = !!problem;
  };

  mount(
    el("h1", { class: "title" }, "Chi abita il villaggio?"),
    el("p", { class: "lead" }, "Ti proponiamo una combinazione equilibrata. Cambiala come vuoi."),
    el("div", { class: "picks" }, cards),
    el("div", { class: "sticky-actions" }, summary, deal),
    button("Torna alla stanza", () => { choosingRoles = false; renderGame(); }, "ghost")
  );
  refreshGame();
}

async function dealRoles(event) {
  const trigger = event.currentTarget;
  trigger.disabled = true;
  const people = players();
  const pool = shuffle(ROLES.flatMap(r => Array(counts[r.id] || 0).fill(r.id)));
  if (pool.length !== people.length) return refreshGame();
  const assignments = Object.fromEntries(people.map((p, i) => [p.id, pool[i]]));
  const ok = await updateRoom({ phase: room.narratorId ? "ready" : "reveal", round: Date.now(), roleCounts: counts, assignments, dealt: assignments });
  if (!ok) trigger.disabled = false;
}

// --- La mia carta: visibile solo mentre si tiene premuto
function holdCard(roleId, note, onSeen) {
  const role = roleOf(roleId);
  const me = room.people[session.playerId];
  const hint = el("p", { class: "hint" }, "Tieni premuto per scoprire chi sei");
  const secret = el("div", { class: "secret", "aria-live": "polite" });
  const card = el("button", {
    type: "button", class: "flip invite", "aria-label": "Carta coperta. Tieni premuto per vederla."
  },
    el("span", { class: "tilt" }, el("span", { class: "flip-inner" },
      el("span", { class: "face back" }, el("img", { src: cardImg("retro"), alt: "", draggable: "false" })),
      el("span", { class: "face front" }, cardArt(roleId, me, wasMitomane(session.playerId), { full: true })))),
    el("span", { class: "touch" }));
  const inner = card.querySelector(".flip-inner");
  Tilt.attach(card, card.firstChild);
  let openedAt = 0;

  // Ferma l'invito animato: la carta riparte dall'inclinazione in cui si trova, senza scatti
  const stopInvite = () => {
    if (!card.classList.contains("invite")) return;
    const { rotate, scale } = getComputedStyle(inner);
    Object.assign(inner.style, { rotate, scale });
    card.classList.remove("invite");
    inner.getBoundingClientRect();
    Object.assign(inner.style, { rotate: "", scale: "" });
  };

  const open = () => {
    if (openedAt) return;
    openedAt = Date.now();
    stopInvite();
    card.classList.add("open");
    hint.classList.add("hidden");
    secret.replaceChildren(el("p", {}, el("strong", {}, `Sei: ${labelOf(roleId, me)}. `), note, role.description));
    navigator.vibrate?.(30);
  };
  const close = () => {
    if (!openedAt) return;
    const seenFor = Date.now() - openedAt;
    openedAt = 0;
    card.classList.remove("open");
    hint.classList.remove("hidden");
    secret.replaceChildren();
    if (seenFor > 400) {
      hint.textContent = "Tieni premuto per rivederla";
      return onSeen?.();
    }
    // Tocco troppo breve: si spiega meglio il gesto e riparte l'invito
    hint.textContent = "Non staccare il dito: tieni premuto";
    hint.animate?.({ scale: [1, 1.08, 1] }, { duration: 450, easing: "ease-out" });
    card.classList.add("invite");
  };
  card.addEventListener("pointerdown", e => {
    if (e.button) return;
    try { card.setPointerCapture(e.pointerId); } catch { /* puntatore già rilasciato */ }
    open();
  });
  ["pointerup", "pointercancel", "lostpointercapture", "blur"].forEach(name => card.addEventListener(name, close));
  card.addEventListener("keydown", e => {
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); open(); }
  });
  card.addEventListener("keyup", close);
  card.addEventListener("contextmenu", e => e.preventDefault());
  closeOpenCard = close;
  return el("div", { class: "hold" }, card, el("div", { class: "under-card" }, hint, secret));
}
let closeOpenCard = null;
document.addEventListener("visibilitychange", () => { if (document.hidden) closeOpenCard?.(); });

const changedNote = () => wasMitomane(session.playerId) ? "Eri il Mitomane: giochi con questo ruolo dalla seconda notte. " : "";

// Le regole in un foglio, senza lasciare la schermata d'attesa. I contenuti sono quelli della pagina Regole:
// si spostano qui e tornano al loro posto alla chiusura
let rulesSheet = null;
async function openRules() {
  if (rulesSheet || $("dialog").open) return;
  rulesSheet = el("div", { class: "rules-sheet" }, [...$("viewRules").children]);
  const closed = openDialog("Regole del gioco", "", [], rulesSheet);
  await closed;
  $("viewRules").append(...rulesSheet.children);
  rulesSheet = null;
}
// Quando il narratore dà il via le regole si chiudono da sole, anche con una carta girata
function closeRules() {
  if (!rulesSheet) return;
  if ($("roleZoom").open) resetRoleCard();
  hideSheet();
}

// Prima del via del narratore: la carta non si vede ancora, si conferma solo di esserci
function renderReady() {
  const title = el("h1", { class: "title huge center", role: "status" });
  const lead = el("p", { class: "lead center" });
  const ready = button("Sono pronto", async () => {
    ready.disabled = true;
    if (!await updateRoom({ [`people.${session.playerId}.ready`]: room.round })) ready.disabled = false;
  });
  refreshGame = () => {
    const done = room.people[session.playerId].ready === room.round;
    title.textContent = done ? "Pronto" : "Ci sei?";
    lead.textContent = done
      ? "Aspetta il via del narratore. Poi vedrai la tua carta."
      : "Fai sapere al narratore che sei pronto a giocare.";
    ready.classList.toggle("hidden", done);
  };
  mount(el("div", { class: "wait-start" },
    el("div", {}, title, lead),
    el("div", {}, ready, button("Regole", openRules, "glass"), button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost"))));
  refreshGame();
}

// La partita è iniziata: si scopre la carta e si conferma
function renderMyCard(roleId) {
  const hasSeen = () => room.people[session.playerId].seen === room.round;
  const title = el("h1", { class: "title center" });
  const lead = el("p", { class: "lead center" });
  const seen = button("Ho visto il mio ruolo", async () => {
    seen.disabled = true;
    if (!await updateRoom({ [`people.${session.playerId}.seen`]: room.round })) seen.disabled = false;
  }, "primary", { disabled: true });
  const begin = isHost() && !room.narratorId && button("", startPlaying); // altrimenti inizia il narratore

  refreshGame = () => {
    const done = hasSeen();
    title.textContent = done ? "Tutto pronto" : "La tua carta";
    lead.textContent = done ? waitingText() : "Assicurati che nessuno stia guardando.";
    seen.classList.toggle("hidden", done);
    if (begin) {
      begin.classList.toggle("hidden", !done);
      begin.textContent = missingPlayers().length ? "Inizia comunque" : "Inizia la partita";
    }
  };
  mount(title, lead, holdCard(roleId, changedNote(), () => { seen.disabled = false; }), seen, begin,
    button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost"));
  refreshGame();
}

// Durante la partita: il villaggio a tutto schermo e la carta piccola, che cresce mentre si tiene premuta
function renderTable(roleId) {
  const title = el("h1", { class: "title huge center", role: "status" });
  const lead = el("p", { class: "lead center" });
  refreshGame = () => {
    const night = momentNow() === "night";
    setScene(night ? "night" : "day");
    title.textContent = night ? "È notte" : "È giorno";
    lead.textContent = night ? "Posa il telefono e chiudi gli occhi." : "Apri gli occhi. Si discute e si vota.";
  };
  const alone = !room.narratorId; // senza narratore poteri e orario si gestiscono da qui
  mount(
    el("div", { class: "stage-bar" }, el("span", { class: "spacer" }),
      alone && el("button", { type: "button", class: "chip", onclick: showMyPower }, "Potere"),
      alone && isHost()
        ? el("button", { type: "button", class: "chip", onclick: openHostSheet }, "Partita")
        : el("button", { type: "button", class: "chip", onclick: leaveRoom }, "Esci")),
    el("div", { class: "table" }, title, lead, holdCard(roleId, changedNote())));
  refreshGame();
}

async function openHostSheet() {
  const night = momentNow() === "night";
  const choice = await openDialog("Partita", "Il cielo cambia sui telefoni di tutti.", [
    { label: night ? "Fai sorgere il sole" : "Fai scendere la notte", value: "moment", style: "primary" },
    { label: "Termina la partita", value: "end", style: "outline" },
    { label: "Chiudi la stanza", value: "close", style: "ghost" }
  ]);
  if (!choice || !session) return;
  if (choice === "moment") updateRoom({ moment: night ? "day" : "night" });
  if (choice === "end") endWithoutNarrator();
  if (choice === "close") leaveRoom();
}

const missingPlayers = () => dealtPlayers().filter(p => p.seen !== room.round);
function waitingText() {
  const missing = missingPlayers();
  if (!missing.length) return "Tutti hanno visto la propria carta.";
  if (missing.length <= 3) return `Manca ancora: ${missing.map(p => p.name).join(", ")}.`;
  return `Mancano ancora ${missing.length} giocatori.`;
}
const startPlaying = () => updateRoom({ phase: "play", moment: "night" });
const momentNow = () => room.moment || "night";

async function showMyPower() {
  const me = session.playerId;
  const roleId = room.assignments[me];
  if (!await ask("Mostrare il tuo potere?", "Il ruolo comparirà sullo schermo.", "Mostra") || !session) return;
  const role = roleOf(roleId);
  await openDialog(labelOf(roleId, room.people[me]), role.description, [{ label: "Nascondi", value: null, style: "primary" }]);
}

async function endWithoutNarrator() {
  const winner = await openDialog("Chi ha vinto?", "Sul telefono di tutti comparirà il finale.", [
    { label: "Il villaggio", value: "villaggio", style: "primary" },
    { label: "I lupi", value: "lupi", style: "primary" },
    { label: "Nessuno", value: "nessuno", style: "outline" },
    { label: "Indietro", value: null, style: "ghost" }
  ]);
  if (winner && session) finish(winner, []);
}

function renderSpectator() {
  mount(
    el("h1", { class: "title center" }, "Partita in corso"),
    el("p", { class: "lead center" }, "Riceverai un ruolo alla prossima partita."),
    button("Esci dalla stanza", leaveRoom, "ghost"));
}

// ---------------------------------------------------------------- NARRATORE
// Barra fissa in basso: indietro e azione principale sempre sotto il pollice
const dock = (main, back) => el("div", { class: "dock" },
  back && el("button", { type: "button", class: "dock-back", "aria-label": "Passo precedente", "data-key": "back", onclick: back }, "←"),
  main);

// Due attese uguali: prima che siano tutti pronti, poi che tutti abbiano visto la carta.
// Si va avanti solo quando non manca nessuno
function renderWaiting() {
  setScene("dusk");
  const before = room.phase === "ready";
  const field = before ? "ready" : "seen";
  const title = el("h1", { class: "title huge center" });
  const lead = el("p", { class: "lead center", role: "status" });
  const list = el("ul", { class: "ready" });
  const begin = before
    ? button("Inizia ora la partita", () => updateRoom({ phase: "reveal" }))
    : button("Inizia la prima notte", startPlaying);
  const mark = async p => { // telefono scarico o chiuso: garantisce il narratore
    const [question, text] = before
      ? [`${p.name} è pronto a giocare?`, "Puoi confermarlo tu, se non riesce a farlo dal suo telefono."]
      : [`${p.name} ha visto la carta?`, "Puoi confermarlo tu, se non riesce a farlo dal suo telefono."];
    const round = room.round;
    if (await ask(question, text, "Conferma") && session && room.round === round) updateRoom({ [`people.${p.id}.${field}`]: round });
  };
  refreshGame = () => {
    const all = dealtPlayers();
    const isDone = p => p[field] === room.round;
    const missing = all.filter(p => !isDone(p)).length;
    title.textContent = `${all.length - missing} su ${all.length}`;
    lead.textContent = before
      ? missing ? "Ognuno deve toccare «Sono pronto» sul suo telefono." : "Tutti pronti. Chiedi se ci siete tutti, poi inizia."
      : missing ? "Ognuno sta guardando la propria carta." : "Tutti hanno visto la carta. Fai posare i telefoni.";
    begin.disabled = missing > 0;
    list.replaceChildren(...all.map(p => {
      const parts = [el("span", {}, p.name), el("small", {}, !isDone(p) ? "In attesa" : before ? "Pronto" : "Carta vista")];
      return isDone(p) ? el("li", { class: "done" }, parts)
        : el("li", {}, el("button", { type: "button", "data-key": `wait-${p.id}`, onclick: () => mark(p) }, parts));
    }));
  };
  mount(
    el("div", { class: "stage-bar" }, el("p", { class: "eyebrow" }, before ? "Prima di iniziare" : "Prima della notte"),
      el("button", { type: "button", class: "chip", onclick: leaveRoom }, isHost() ? "Chiudi" : "Esci")),
    title, lead, list, dock(begin));
  refreshGame();
}

function newNarrator() {
  return { round: room.round, night: 1, stage: "night", step: 0, dead: [], selfSaved: false, usedWolves: [], ...emptyNight(), history: [] };
}
const emptyNight = () => ({ victim: [], shielded: [], revived: [], checked: [] });

// Ogni passo si legge ad alta voce. `field` è la scelta da segnare.
// Prima notte: lupi, comandante, veggente, Mitomane. Dalla seconda: lupi, comandante, veggente, strega.
// Un ruolo eliminato si chiama lo stesso, con la schermata spenta: tornato in vita, torna attiva
function nightSteps() {
  const inGame = id => Object.values(room.dealt).includes(id);
  return [
    { say: "È notte. Il villaggio si addormenta: chiudete tutti gli occhi." },
    { role: "lupo", field: "victim", say: "Lupi, aprite gli occhi. Scegliete in silenzio la vostra vittima.", close: "Lupi, chiudete gli occhi.", none: "Avanti senza vittima" },
    inGame("comandante") && { role: "comandante", field: "shielded", say: "Comandante, apri gli occhi. Indica chi vuoi proteggere.", close: "Comandante, chiudi gli occhi." },
    inGame("veggente") && { role: "veggente", field: "checked", say: "Veggente, apri gli occhi. Indica chi vuoi scoprire.", close: "Veggente, chiudi gli occhi." },
    narrator.night === 1 && inGame("mitomane") && {
      role: "mitomane", say: "Mitomane, apri gli occhi. Indica la persona in cui vuoi trasformarti.",
      close: "Mitomane, guarda il telefono: la tua carta ti dice chi sei diventato. Poi posalo e chiudi gli occhi.", none: "Avanti senza trasformazione"
    },
    narrator.night > 1 && inGame("strega") && { role: "strega", field: "checked", witch: true, say: "Strega, apri gli occhi. Indica chi credi sia un lupo.", close: "Strega, chiudi gli occhi." }
  ].filter(Boolean);
}

const isDead = id => narrator.dead.includes(id);
const alivePlayers = () => dealtPlayers().filter(p => !isDead(p.id));
// Nella prima notte il Mitomane scopre solo chi è diventato: il nuovo ruolo lo gioca dal turno dopo
const holders = roleId => dealtPlayers().filter(p => room.assignments[p.id] === roleId && !(narrator.night === 1 && wasMitomane(p.id)));
// Se il Mitomane ha già copiato qualcuno lo si riconosce dal ruolo ricevuto all'inizio
const mitomane = () => dealtPlayers().find(p => room.dealt[p.id] === "mitomane");

function nightOutcome() {
  const { victim, shielded, revived } = narrator;
  const eaten = victim.filter(id => !shielded.includes(id) && !revived.includes(id));
  const back = revived.filter(id => narrator.dead.includes(id));
  return { eaten, back };
}
function winnerNow() {
  const alive = alivePlayers();
  const wolves = alive.filter(p => room.assignments[p.id] === "lupo").length;
  if (wolves === 0) return "villaggio";
  return wolves * 2 >= alive.length ? "lupi" : null;
}

function storeNarrator() { save(NARRATOR_KEY, narrator); }
function advance(change) {
  const { history, ...snapshot } = narrator;
  narrator.history = [...history.slice(-30), JSON.stringify(snapshot)];
  change();
  storeNarrator();
  renderNarrator();
  toTop();
}
function goBack() {
  const history = narrator.history.slice();
  narrator = { ...JSON.parse(history.pop()), history };
  storeNarrator();
  renderNarrator();
  toTop();
}

function chips(people, selected, onpick, blocked = () => false) {
  return el("div", { class: "chips" }, people.map(p => el("button", {
    type: "button", class: "chip", "data-key": `${p.id}-${onpick.name}`,
    "aria-pressed": String(selected.includes(p.id)), disabled: blocked(p.id), onclick: () => onpick(p.id)
  }, p.name)));
}
function toggleIn(field, id, max) {
  const list = narrator[field];
  narrator[field] = list.includes(id) ? list.filter(x => x !== id) : [...list, id].slice(-Math.max(1, max));
  storeNarrator();
  renderNarrator();
}

function renderNarrator() {
  if (narrator?.round !== room.round) {
    const saved = load(NARRATOR_KEY);
    narrator = saved?.round === room.round ? saved : newNarrator();
    storeNarrator();
  }
  refreshGame = renderNarrator;

  const { stage, night } = narrator;
  const screen = stage === "night" ? nightScreen() : stage === "dawn" ? dawnScreen() : dayScreen();
  setScene(screen.scene);
  shareMoment(stage === "night" ? "night" : "day");
  const steps = stage === "night" ? nightSteps().length : 0;
  mount(
    el("div", { class: "stage-bar" },
      el("p", { class: "eyebrow" }, `${stage === "night" ? "Notte" : stage === "dawn" ? "Alba" : "Giorno"} ${night}`),
      el("button", { type: "button", class: "chip", "data-key": "sounds", onclick: openSounds }, "Suoni"),
      el("button", { type: "button", class: "chip", "data-key": "roles", onclick: openRoles }, "Ruoli")),
    steps > 0 && el("div", { class: "progress", role: "img", "aria-label": `Passo ${narrator.step + 1} di ${steps}` },
      Array.from({ length: steps }, (_, i) => el("i", { class: i <= narrator.step ? "on" : "" }))),
    el("div", { class: `stage${screen.off ? " off" : ""}`, "data-moment": `${stage}${night}-${narrator.step}` }, screen.body),
    dock(screen.action, narrator.history.length > 0 && goBack)
  );
  // L'ingresso animato vale solo quando si cambia passo, non a ogni scelta
  const moment = `${room.round}/${stage}${night}-${narrator.step}`;
  if (moment !== lastMoment) $("viewGame").querySelector(".stage").classList.add("enter");
  lastMoment = moment;
}
let lastMoment = "";

// Notte e giorno arrivano a tutti i telefoni; nient'altro della conduzione viene condiviso
let sharing = false;
async function shareMoment(moment) {
  if (sharing || momentNow() === moment) return;
  sharing = true;
  await updateRoom({ moment });
  sharing = false;
  if (!session || room.phase !== "play" || !narrator) return;
  // Il narratore può aver già cambiato passo mentre si salvava
  const wanted = narrator.stage === "night" ? "night" : "day";
  if (wanted !== moment) shareMoment(wanted);
}

const script = (...lines) => el("div", { class: "script" }, lines.filter(Boolean).map(line => el("p", {}, line)));

// Le carte in cui il Mitomane può trasformarsi
const FACES = { lupo: "Lupo", contadino: "Contadino", contadina: "Contadina", veggente: "Veggente", comandante: "Comandante", strega: "Strega" };
const roleOfFace = face => face === "contadina" ? "contadino" : face;
let turnedAt = 0; // quando il Mitomane si è trasformato, per non far ripartire l'animazione a ogni aggiornamento

function nightScreen() {
  const steps = nightSteps();
  const step = steps[Math.min(narrator.step, steps.length - 1)];
  const last = narrator.step >= steps.length - 1;
  const next = () => advance(() => {
    if (last) Sounds.stopAmbience();
    // Il lupo che è servito a salvare qualcuno non vale più per le notti successive
    if (step.witch) narrator.usedWolves = [...usedWolves(), ...freshWolves().slice(0, narrator.revived.length)];
    narrator.checked = []; // la scoperta del veggente non deve comparire alla strega
    if (last) { narrator.stage = "dawn"; narrator.step = 0; } else narrator.step++;
  });
  const nextLabel = last ? "Sveglia il villaggio" : "Avanti";
  if (!step.role) {
    return {
      scene: "night",
      body: [script(step.say), el("div", { class: "cues" }, ambienceCue(), cue("Ululato", Sounds.howl))],
      action: button(nextLabel, next, "primary", { "data-key": "next" })
    };
  }

  const roleHolders = step.role === "mitomane" ? [mitomane()].filter(Boolean) : holders(step.role);
  const awake = roleHolders.filter(p => !isDead(p.id));
  const turned = step.role === "mitomane" && narrator.copied;
  const parts = [
    turned
      ? el("div", { class: "role-art turned", style: `--since:${turnedAt - Date.now()}ms` }, el("span", { class: "art" }, el("img", { src: smallImg(turned), alt: FACES[turned] }), el("img", { class: "mask", src: "img/maschera.webp", alt: "" })))
      : el("div", { class: "role-art" }, el("img", { src: smallImg(step.role), alt: "", width: 800, height: 800 })),
    script(step.say),
    el("p", { class: "note center" }, awake.length
      ? `${awake.length > 1 ? "Si svegliano" : "Si sveglia"}: ${awake.map(p => p.name).join(", ")}`
      : `${roleHolders.length ? `${roleHolders.map(p => p.name).join(", ")}: fuori gioco` : "Stanotte non si sveglia nessuno"}. Leggi lo stesso, fai una pausa e vai avanti: così nessuno lo capisce.`)
  ];
  let chosen = false;

  if (step.role === "mitomane" && awake.length) {
    const me = awake[0].id;
    const copyRole = async face => {
      if (narrator.copied === face) return;
      const before = narrator.copied;
      narrator.copied = face;
      turnedAt = Date.now();
      storeNarrator();
      renderNarrator();
      toTop("smooth"); // in alto si vede la carta che si trasforma
      const changes = { [`assignments.${me}`]: roleOfFace(face) };
      if (roleOfFace(face) === "contadino") changes[`people.${me}.face`] = { id: face, round: room.round };
      if (!await updateRoom(changes) && narrator) {
        narrator.copied = before;
        storeNarrator();
        renderNarrator();
      }
    };
    chosen = !!narrator.copied;
    if (chosen) parts.push(result(`${nameOf(me)} ora è: ${FACES[narrator.copied]}`),
      el("p", { class: "note center" }, "Non dirlo a voce: lo legge sul suo telefono. Giocherà con questo ruolo dal prossimo turno."));
    else parts.push(el("p", { class: "note center" }, "Tocca il ruolo della persona indicata. Se non lo ricordi, apri «Ruoli» in alto."));
    // Tutti i ruoli, ma si può scegliere solo tra quelli distribuiti in questa partita
    const inPlay = new Set(dealtPlayers().filter(p => p.id !== me).map(p => faceOf(room.dealt[p.id], p)));
    parts.push(el("div", { class: "masks" }, Object.entries(FACES).map(([face, label]) => el("button", {
      type: "button", class: "mask-pick", "data-key": `${face}-copy`, "aria-pressed": String(narrator.copied === face),
      "aria-label": inPlay.has(face) ? label : `${label}, non in questa partita`, disabled: !inPlay.has(face), onclick: () => copyRole(face)
    }, el("span", { class: "art" }, el("img", { src: smallImg(face), alt: "", width: 540, height: 540 }))))));
  } else if (awake.length) {
    const max = step.role === "lupo" ? 1 : awake.length;
    const pick = id => {
      if (step.witch) narrator.revived = []; // cambiando persona indicata si rifà anche la scelta di chi salvare
      toggleIn(step.field, id, max);
      if (step.witch) $("page").scrollTo({ top: $("page").scrollHeight, behavior: "smooth" });
    };
    // Il comandante può salvare se stesso una volta sola
    const blocked = step.role === "comandante" && awake.length === 1 && narrator.selfSaved
      ? id => id === awake[0].id : undefined;
    chosen = narrator[step.field].length > 0;
    parts.push(chips(alivePlayers(), narrator[step.field], pick, blocked));
    if (blocked) parts.push(el("p", { class: "note center" }, `${awake[0].name} ha già salvato se stesso.`));
    if (step.field === "checked") {
      narrator.checked.forEach(id => {
        const wolf = room.assignments[id] === "lupo";
        parts.push(result(`${nameOf(id)} ${wolf ? "è un lupo: fai sì con la testa" : "non è un lupo: fai no con la testa"}`, wolf));
      });
    }
    if (step.witch) parts.push(...witchRevive());
  }

  parts.push(el("p", { class: "script-close" }, step.close));
  if (step.role === "lupo") parts.push(el("div", { class: "cues" }, cue("Ululato", Sounds.howl)));
  return {
    scene: "night",
    off: !awake.length,
    body: parts,
    action: button(chosen || !step.none || !awake.length ? nextLabel : step.none, next, "primary", { "data-key": "next" })
  };
}

const usedWolves = () => narrator.usedWolves || [];
const freshWolves = () => narrator.checked.filter(id => room.assignments[id] === "lupo" && !usedWolves().includes(id));

// Per ogni lupo diverso che scopre la strega salva una persona, scelta tra i morti dei turni precedenti
function witchRevive() {
  const note = text => [el("p", { class: "note center" }, text)];
  if (!narrator.checked.length) return note("Se indovina un lupo, potrà riportare in vita una persona.");
  const found = freshWolves().length;
  const repeated = narrator.checked.find(id => usedWolves().includes(id));
  if (!found && repeated) return note(`${nameOf(repeated)} le è già servito per salvare una persona: stanotte non può salvare nessuno. Deve scoprire un lupo diverso.`);
  if (!found) return note("Non ha indovinato: stanotte non può salvare nessuno. Potrà riprovare la prossima notte.");
  const candidates = dealtPlayers().filter(p => isDead(p.id));
  if (!candidates.length) return note("Ha indovinato, ma non c’è ancora nessuno da riportare in vita.");
  return [
    // Istruzione per il narratore, non una frase da leggere: il villaggio non deve capire che ha indovinato
    el("h2", { class: "center" }, "In silenzio, falle indicare chi riportare in vita"),
    chips(candidates, narrator.revived, id => toggleIn("revived", id, found))
  ];
}

const result = (text, alert) => el("p", { class: `result ${alert ? "alert" : ""}`, role: "status" }, text);

function dawnScreen() {
  const { eaten, back } = nightOutcome();
  return {
    scene: "dawn",
    body: [
      script("Si fa giorno. Villaggio, apri gli occhi."),
      el("div", { class: "news" },
        el("p", {}, eaten.length ? "Questa notte i lupi hanno divorato" : "Questa notte i lupi non hanno divorato"),
        el("p", { class: "title huge" }, eaten.length ? eaten.map(nameOf).join(", ") : "Nessuno"),
        back.length > 0 && el("p", {}, `${back.map(nameOf).join(", ")} torna tra i vivi.`)),
      el("div", { class: "cues" }, cue("Gallo", Sounds.rooster))
    ],
    action: button("Passa alla discussione", () => advance(() => {
      const commander = holders("comandante").filter(p => !isDead(p.id));
      if (commander.length === 1 && narrator.shielded.includes(commander[0].id)) narrator.selfSaved = true;
      narrator.dead = [...new Set([...narrator.dead, ...eaten])].filter(id => !back.includes(id));
      Object.assign(narrator, emptyNight(), { stage: "day" });
    }), "primary", { "data-key": "next" })
  };
}

function dayScreen() {
  const winner = winnerNow();
  if (winner) {
    const village = winner === "villaggio";
    return {
      scene: village ? "win-village" : "win-wolves",
      body: [
        el("div", { class: "role-art big" }, el("img", { src: cardImg(village ? "contadino" : "lupo"), alt: "", width: 800, height: 800 })),
        el("h1", { class: "title huge center" }, village ? "Vince il villaggio" : "Vincono i lupi"),
        script(village ? "Non ci sono più lupi. Potete dormire tranquilli." : "I lupi sono ormai la metà del villaggio.")
      ],
      action: button("Mostra il finale a tutti", () => finish(winner, narrator.dead), "primary", { "data-key": "next" })
    };
  }
  const votedOut = id => {
    narrator.votedOut = narrator.votedOut === id ? null : id;
    storeNarrator();
    renderNarrator();
  };
  return {
    scene: "day",
    body: [
      script("Discutete, accusatevi, difendetevi. Poi votate ad alta voce."),
      el("p", { class: "note center" }, "Chi esce dal villaggio?"),
      chips(alivePlayers(), [narrator.votedOut], votedOut)
    ],
    action: button(narrator.votedOut ? `Esce ${nameOf(narrator.votedOut)}` : "Non esce nessuno", () => advance(() => {
      if (narrator.votedOut) narrator.dead = [...narrator.dead, narrator.votedOut];
      narrator.votedOut = null;
      if (winnerNow()) return;
      narrator.night++;
      narrator.stage = "night";
      narrator.step = 0;
      if (narrator.ambience) Sounds.startAmbience();
    }), "primary", { "data-key": "next" })
  };
}

// --- Suoni
const cue = (label, play) => el("button", { type: "button", class: "chip cue", onclick: play }, "♪ ", label);
function ambienceCue() {
  const node = el("button", {
    type: "button", class: "chip cue", "aria-pressed": String(Sounds.isAmbience()),
    onclick: () => {
      narrator.ambience = !Sounds.isAmbience(); // se acceso, riparte da solo a ogni notte
      if (narrator.ambience) Sounds.startAmbience(); else Sounds.stopAmbience();
      storeNarrator();
      node.setAttribute("aria-pressed", String(narrator.ambience));
    }
  }, "♪ Sottofondo");
  return node;
}
async function openSounds() {
  await openDialog("Suoni", "Escono dal tuo telefono: alza il volume.", [{ label: "Fatto", value: null, style: "primary" }],
    el("div", { class: "cues" }, ambienceCue(), cue("Ululato", Sounds.howl), cue("Gallo", Sounds.rooster)));
  if (session && room.phase === "play") renderNarrator();
}

// --- Ruoli segreti e fine anticipata
async function openRoles() {
  const list = el("ul", { class: "people" });
  const fill = () => list.replaceChildren(...dealtPlayers().map(p => el("li", { class: isDead(p.id) ? "dead" : "" },
    cardArt(room.assignments[p.id], p, wasMitomane(p.id), { class: "art mini" }),
    el("span", { class: "person-name" }, p.name, el("small", {}, labelOf(room.assignments[p.id], p) + (wasMitomane(p.id) ? ", era il Mitomane" : ""))),
    el("button", {
      type: "button", class: "chip", "aria-label": `${p.name}: ${isDead(p.id) ? "fuori gioco" : "in gioco"}. Cambia stato`,
      onclick: () => { toggleIn("dead", p.id, Infinity); fill(); }
    }, isDead(p.id) ? "Fuori" : "Vivo"))));
  fill();
  const choice = await openDialog("Ruoli segreti", "Tocca lo stato per correggerlo a mano.", [
    { label: "Torna alla partita", value: null, style: "primary" },
    { label: "Leggi le regole", value: "rules", style: "outline" },
    { label: "Termina la partita", value: "end", style: "ghost" }
  ], list);
  if (choice === "rules") showView("rules");
  if (choice === "end" && await ask("Terminare la partita?", "Sul telefono di tutti comparirà il finale.", "Termina la partita") && session) {
    finish(winnerNow() || "nessuno", narrator.dead);
  }
}

// Schermo sempre acceso mentre il narratore conduce
let wakeLock = null;
let wantScreenOn = false;
async function keepScreenOn(on) {
  wantScreenOn = on;
  if (!on) { wakeLock?.release(); wakeLock = null; return; }
  if (wakeLock || !navigator.wakeLock || document.hidden) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!wantScreenOn || wakeLock) return lock.release();
    wakeLock = lock;
    lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = null; });
  } catch { /* non supportato o batteria scarica */ }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && wantScreenOn) keepScreenOn(true); });

// ---------------------------------------------------------------- FINALE
function finish(winner, dead) {
  return updateRoom({
    phase: "end",
    result: {
      winner,
      players: dealtPlayers().map(p => ({
        name: p.name, farmer: farmerOf(p), role: room.assignments[p.id], dealt: room.dealt[p.id], dead: dead.includes(p.id)
      }))
    }
  });
}

const VICTORY = {
  villaggio: { src: "img/vince-villaggio.webp", alt: "Contadini, comandante, strega e veggente avanzano insieme davanti al villaggio salvo" },
  lupi: { src: "img/vince-lupi.webp", alt: "Un branco di lupi avanza di notte davanti al villaggio distrutto" }
};

let rolesShownIn = null; // partita di cui su questo telefono si sono già aperte le carte

function renderEnd() {
  const { winner, players: list } = room.result;
  const title = { villaggio: "Vince il villaggio", lupi: "Vincono i lupi", nessuno: "Partita finita" }[winner];
  const picture = VICTORY[winner];
  setScene({ villaggio: "win-village", lupi: "win-wolves" }[winner] || "day");
  refreshGame = () => {}; // niente da aggiornare: evita di ripetere l'animazione

  const roles = () => [
    el("p", { class: "lead center" }, "Ecco chi erano tutti."),
    el("ul", { class: "finale" }, list.map((p, i) => el("li", { class: p.dead ? "dead" : "", style: `--i:${i}` },
      cardArt(p.dealt, p), // la carta ricevuta all'inizio: il Mitomane torna Mitomane
      el("strong", {}, p.name),
      el("small", {}, [p.dealt !== p.role && `Trasformato in ${labelOf(p.role, p)}`, p.dead && "Fuori gioco"].filter(Boolean).join(" · "))))),
    isHost() ? button("Rigioca con lo stesso gruppo", () => updateRoom({
      phase: "lobby", createdAt: Date.now(), assignments: DELETE, dealt: DELETE, result: DELETE, moment: DELETE
    })) : el("p", { class: "note center" }, "L’host può far partire subito un’altra partita."),
    button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost")
  ];
  const heading = el("h1", { class: `title huge center win-${winner}`, tabindex: "-1" }, title);
  if (!picture) return mount(heading, roles());

  // Prima l'illustrazione a tutto schermo; col bottone le carte escono sopra lo sfondo
  const open = rolesShownIn === room.round;
  const ending = el("div", { class: `ending${open ? " open" : ""}` }, heading);
  const show = button("Mostra i ruoli di tutti", () => {
    rolesShownIn = room.round;
    const from = heading.getBoundingClientRect().top;
    show.remove();
    ending.classList.add("open");
    ending.append(...roles());
    toTop();
    heading.focus({ preventScroll: true });
    // Il titolo sale al suo nuovo posto partendo da dov'era
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) heading.animate(
      [{ transform: `translateY(${from - heading.getBoundingClientRect().top}px)` }, { transform: "none" }],
      { duration: 600, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  });
  ending.append(...(open ? roles() : [show]));
  mount(el("div", { class: "victory" }, el("img", { class: "victory-fill", src: picture.src, alt: "" }), el("img", { ...picture })), ending);
}

// ---------------------------------------------------------------- REGOLE: LE CARTE DEI RUOLI
// Ogni frase è un paragrafo; la parte in evidenza, se c'è, viene prima
const ROLE_RULES = {
  lupo: { rules: [
    ["Ogni notte", "sceglie una vittima insieme agli altri lupi, in silenzio."],
    ["Di giorno", "finge di essere uno del villaggio e cerca di far votare qualcun altro."],
    ["Vince", "quando i lupi sono tanti quanti gli altri giocatori."]
  ] },
  contadino: { title: "Contadino o contadina", rules: [
    ["Di notte", "dorme: non ha poteri."],
    ["Di giorno", "ascolta, discute e vota per mandare via chi crede sia un lupo."],
    ["Vince", "con il villaggio, quando non ci sono più lupi."]
  ] },
  comandante: { rules: [
    ["Ogni notte", "indica una persona da proteggere."],
    ["Se i lupi hanno scelto proprio lei,", "si salva e al mattino è ancora in gioco."],
    ["Può proteggere anche se stesso,", "ma una volta sola in tutta la partita."]
  ] },
  veggente: { rules: [
    ["Ogni notte", "indica una persona di cui vuole sapere la verità."],
    ["Il narratore risponde con la testa:", "sì se è un lupo, no se non lo è."],
    ["Di giorno", "può aiutare il villaggio, ma se si scopre troppo i lupi la troveranno."]
  ] },
  mitomane: { rules: [
    ["La prima notte", "indica una persona e ne prende l’aspetto e i poteri."],
    ["La sua carta cambia", "sul telefono: dal turno dopo gioca con quel ruolo, anche se è un lupo."],
    ["Una maschera", "sulla carta ricorda chi era. Nel finale torna Mitomane."],
    ["Serve il narratore:", "senza, questa carta non si usa."]
  ] },
  strega: { rules: [
    ["La prima notte", "non gioca. Dalla seconda indica al narratore chi crede sia un lupo."],
    ["Se indovina,", "può subito riportare in vita una persona morta nei turni precedenti, non quella notte."],
    ["Se sbaglia,", "non salva nessuno e riprova la notte dopo."],
    ["Ogni lupo vale una volta:", "per salvare ancora deve scoprirne un altro."]
  ] }
};

const zoom = $("roleZoom");
let zoomFrom = null; // la carta toccata, da cui parte e a cui torna quella grande

$("rulesRoles").replaceChildren(...ROLES.map(role => {
  const title = ROLE_RULES[role.id].title || role.label;
  return el("button", { type: "button", class: "rule-card", "aria-label": `${title}: gira la carta`, onclick: e => openRoleCard(role.id, title, e.currentTarget) },
    el("img", { src: smallImg(role.id), alt: "", width: 540, height: 540, loading: "lazy" }));
}));

// Porta la carta grande esattamente sopra quella piccola
function placeOnThumb(card) {
  const small = zoomFrom.getBoundingClientRect();
  const big = { w: card.offsetWidth, x: innerWidth / 2, y: innerHeight / 2 };
  card.style.transform = `translate(${small.left + small.width / 2 - big.x}px, ${small.top + small.height / 2 - big.y}px) scale(${small.width / big.w})`;
}

function openRoleCard(id, title, thumb) {
  if (zoom.open) return;
  zoomFrom = thumb;
  const card = el("button", { type: "button", class: "zoom-card", "aria-label": "Rimetti a posto la carta", onclick: closeRoleCard },
    el("span", { class: "zoom-inner" },
      el("span", { class: "face", style: `background: url(${smallImg(id)}) 0 0 / 100% 100%` }, el("img", { src: cardImg(id), alt: "" })),
      el("span", { class: "face zoom-back" },
        el("strong", { class: "zoom-title" }, title),
        ROLE_RULES[id].rules.map(([lead, text]) => el("span", {}, el("b", {}, lead), ` ${text}`)))));
  zoom.replaceChildren(card);
  zoom.classList.remove("on");
  zoom.showModal();
  placeOnThumb(card);
  thumb.classList.add("away");
  card.getBoundingClientRect(); // fissa la partenza, poi la molla porta la carta al centro
  zoom.classList.add("on");
  card.style.transform = "";
}

function closeRoleCard() {
  if (!zoom.open || !zoom.classList.contains("on")) return;
  const card = zoom.firstChild;
  zoom.classList.remove("on");
  placeOnThumb(card);
  setTimeout(() => { if (zoom.firstChild === card) resetRoleCard(); }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 480);
}

function resetRoleCard() {
  if (zoom.open) zoom.close();
  zoom.replaceChildren();
  zoomFrom?.classList.remove("away");
  zoomFrom?.focus({ preventScroll: true });
  zoomFrom = null;
}
zoom.addEventListener("cancel", e => { e.preventDefault(); closeRoleCard(); });
zoom.addEventListener("click", e => { if (e.target === zoom) closeRoleCard(); });

// ---------------------------------------------------------------- AVVIO
// Il permesso per il movimento si chiede entrando in una stanza, non mentre si guarda la carta
document.addEventListener("click", e => {
  if (session || e.target.closest?.("form .btn.primary")) Tilt.enable();
});
document.querySelectorAll(".motion-note").forEach(note => note.classList.toggle("hidden", !Tilt.asksPermission));
rememberName(load(NAME_KEY));
// Con la tastiera aperta il foglio sale, così il campo resta visibile
window.visualViewport?.addEventListener("resize", () => {
  const keyboard = Math.max(0, innerHeight - visualViewport.height);
  document.documentElement.style.setProperty("--keyboard", `${keyboard}px`);
});
const invited = slug(new URLSearchParams(location.search).get("stanza") || "");
if (session?.roomId && session?.playerId && (!invited || invited === session.roomId)) {
  listen();
} else {
  session = null;
  syncNav();
  if (invited) showInvite(invited);
}
showView("home");
