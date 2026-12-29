// app.js: Lupus, compagno di gioco per partite dal vivo.
// Il telefono serve a scoprire il ruolo; solo il narratore ha una schermata di conduzione.

// ---------------------------------------------------------------- RUOLI
const ROLES = [
  { id: "lupo", label: "Lupo", description: "Ogni notte scegli una vittima insieme agli altri lupi. Di giorno, non farti scoprire." },
  { id: "contadino", label: "Contadino", description: "Non hai poteri: osserva, ascolta e scova i lupi nel villaggio." },
  { id: "comandante", label: "Comandante", description: "Ogni notte proteggi una persona, anche te stesso, ma ogni persona una volta sola." },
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
// Codice d'invito: senza caratteri che si confondono (0 e O, 1 e I)
const CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const random = max => { // casuale non prevedibile, senza favorire i primi numeri
  const box = new Uint32Array(1), limit = Math.floor(2 ** 32 / max) * max;
  do crypto.getRandomValues(box); while (box[0] >= limit);
  return box[0] % max;
};
const newCode = () => Array.from({ length: 6 }, () => CODE[random(CODE.length)]).join("");
const cleanName = text => text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim();
const serverTime = () => firebase.firestore.FieldValue.serverTimestamp();
// Serve alla pulizia automatica di Firestore (TTL), se attivata: dopo un giorno i dati si possono buttare
const INVITE_HOURS = 12; // uguale nelle regole di Firestore
const inviteExpiry = from => firebase.firestore.Timestamp.fromMillis(from + INVITE_HOURS * 60 * 60 * 1000);
const expiry = () => firebase.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = random(i + 1);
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
      el("div", { class: "sheet-head" }, el("div", { class: "grabber" }),
        // Il primo elemento attivo è il titolo, non il campo: la tastiera compare solo toccando dove si scrive
        el("h2", extra ? { tabindex: "-1", autofocus: "" } : {}, title)),
      el("div", { class: "sheet-body" },
        text ? el("p", {}, text) : "",
        extra || "",
        ...choices.map(({ label, value, style }) =>
          button(label, () => { result = value; hideSheet(); }, style))),
      extra ? el("button", { type: "button", class: "sheet-close", "aria-label": "Chiudi", onclick: hideSheet }) : ""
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
// La privacy ha un foglio suo: si apre anche sopra il modulo del nome, senza perdere ciò che si è scritto
(function privacySheet() {
  const sheet = $("privacy");
  const hide = () => {
    if (!sheet.open || sheet.classList.contains("closing")) return;
    sheet.classList.add("closing");
    setTimeout(() => sheet.close(), 240);
  };
  sheet.onclose = () => sheet.classList.remove("closing");
  sheet.querySelector(".sheet-close").onclick = hide;
  sheet.addEventListener("click", e => {
    const box = sheet.getBoundingClientRect();
    if (e.target === sheet && (e.clientY < box.top || e.clientY > box.bottom || e.clientX < box.left || e.clientX > box.right)) hide();
  });
  document.querySelectorAll(".privacy-link").forEach(b => {
    b.onclick = () => {
      sheet.showModal();
      sheet.querySelector(".sheet-body").scrollTop = 0;
    };
  });
})();
// `style` "danger" quando si perde qualcosa o non si torna indietro
const ask = (title, text, label, style = "primary") => openDialog(title, text, [
  { label, value: true, style },
  { label: "Indietro", value: null, style: "ghost" }
]);

const roomRef = () => db.collection("rooms").doc(session.roomId);
// Scrive nella stanza. `from`: la fase da cui si parte; se intanto è cambiata non si fa nulla, così un doppio tocco
// o due telefoni insieme non ripetono il passaggio. `also`: altri documenti da scrivere nello stesso istante
async function updateRoom(changes, { from, also = [] } = {}) {
  const ref = roomRef(), round = room?.round;
  const write = to => {
    if (Object.keys(changes).length) to.update(ref, changes);
    // Il codice nuovo prende il posto del vecchio; con «Gioca ancora» l'invito riparte da capo
    if (changes.invite) to.delete(codeRef(room.invite));
    if (changes.invite) to.set(codeRef(changes.invite), codeEntry(session.roomId, changes.createdAt ? Date.now() : inviteStart()));
    also.forEach(({ path, set, update }) => set ? to.set(ref.collection(path[0]).doc(path[1]), set) : to.update(ref.collection(path[0]).doc(path[1]), update));
  };
  try {
    if (from) {
      await db.runTransaction(async tx => {
        const doc = await tx.get(ref);
        if (!doc.exists) throw Object.assign(new Error("Stanza chiusa"), { code: "not-found" });
        if (doc.data().phase !== from || doc.data().round !== round) throw Object.assign(new Error("Fase già cambiata"), { code: "stale" });
        write(tx);
      });
    } else {
      const batch = db.batch();
      write(batch);
      await batch.commit();
    }
    return true;
  } catch (err) {
    if (err.code === "stale") return false;
    // La stanza non c'è più ma questo telefono non se n'era ancora accorto
    if (err.code === "not-found") {
      if (session) leaveLocally("La stanza è stata chiusa.");
      return false;
    }
    console.error("Errore aggiornamento stanza:", err.code || err.message);
    toast(err.code === "permission-denied" ? "Non si può più fare: la partita è andata avanti." : "Connessione non riuscita. Riprova.");
    return false;
  }
}

// Chi gioca ha un'identità anonima, che resta la stessa anche chiudendo l'app.
// L'account di chi crea le partite vale invece solo finché l'app resta aperta: ricaricare va bene, chiuderla no
const ACCOUNT_KEY = "lupus-account";
const accountOpen = on => { try { on ? sessionStorage.setItem(ACCOUNT_KEY, "1") : sessionStorage.removeItem(ACCOUNT_KEY); } catch { /* navigazione privata */ } };
const accountWasOpen = () => { try { return !!sessionStorage.getItem(ACCOUNT_KEY); } catch { return false; } };
const keepSignedIn = on => auth.setPersistence(on ? "local" : "session");
let closedAccount = ""; // account rimasto collegato da una versione precedente
const authReady = new Promise(resolve => { const stop = auth.onAuthStateChanged(user => { stop(); resolve(user); }); }).then(async user => {
  if (!user || user.isAnonymous || accountWasOpen()) return user;
  closedAccount = user.uid;
  await auth.signOut();
  return null;
});
async function identity() {
  await authReady;
  if (!auth.currentUser) {
    await keepSignedIn(true);
    await auth.signInAnonymously();
  }
  return auth.currentUser.uid;
}
// Con l'account si creano le partite
let hasAccount = false;
let waitingGame = null; // partita di chi l'ha creata: si riapre dopo l'accesso
authReady.then(() => auth.onAuthStateChanged(user => {
  hasAccount = !!user && !user.isAnonymous;
  accountKnown = true;
  if (hasAccount && waitingGame && !session) {
    const game = waitingGame;
    waitingGame = null;
    if (game.playerId === user.uid) {
      session = game;
      showInvite(null);
      listen();
    } else save(SESSION_KEY, null);
  }
  if (hasAccount) cleaning = deleteExpiredRooms().catch(err => console.error("Pulizia stanze:", err.code || err.message));
  syncNav();
}));
let accountKnown = false; // finché non si sa, la Home non mostra pulsanti che poi cambierebbero

// ---------------------------------------------------------------- LETTURA STANZA
const isHost = () => room?.hostId === session?.playerId;
const isNarrator = () => room?.narratorId === session?.playerId;
const everyone = () => Object.entries(room.people)
  .map(([id, p]) => ({ id, ...p })).sort((a, b) => a.joinedAt - b.joinedAt);
const players = () => everyone().filter(p => p.id !== room.narratorId);
const dealtPlayers = () => everyone().filter(p => room.inGame ? room.inGame.includes(p.id) : room.assignments?.[p.id]);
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
  body.classList.toggle("narrating", playing && ((isNarrator() && inMatch()) || !!turnOnScreen()));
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
// La pagina è ferma: scorre solo la parte sopra la barra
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
  $("homeActions").classList.toggle("hidden", !!session || !!invitedTo || !!loggingIn || !accountKnown);
  $("gameWaiting").classList.toggle("hidden", !waitingGame || hasAccount);
  $("homeGuest").classList.toggle("hidden", hasAccount);
  $("homeHost").classList.toggle("hidden", !hasAccount);
  forms.formLogin.classList.toggle("hidden", !!session || !!invitedTo || loggingIn !== "password");
  $("faceLogin").classList.toggle("hidden", !!session || !!invitedTo || loggingIn !== "face");
  $("homeResume").classList.toggle("hidden", !session);
}
// Il telefono risponde al tocco solo con questo ascoltatore attivo (iOS)
document.addEventListener("touchstart", () => {}, { passive: true });
$("navHome").addEventListener("click", () => showView(session && room ? "game" : "home"));
$("navRules").addEventListener("click", () => showView("rules"));
$("navNew").addEventListener("click", chooseVersion);
$("btnOpenCreate").addEventListener("click", chooseVersion);
$("btnOpenJoin").addEventListener("click", () => openForm("formJoin"));
$("btnOpenLogin").addEventListener("click", startLogin);
$("btnLoginBack").addEventListener("click", () => showLogin(false));
$("btnForgot").addEventListener("click", forgotPassword);
$("btnLogout").addEventListener("click", async () => {
  if (await ask("Uscire dall’account?", "Per creare una partita dovrai accedere di nuovo.", "Esci", "danger")) { accountOpen(false); auth.signOut(); }
});
$("btnOpenRules").addEventListener("click", () => showView("rules"));

// ---------------------------------------------------------------- INGRESSO
let invitedTo = ""; // stanza ricevuta con il link o il QR code
let heldInvite = null; // invito messo da parte mentre si prova a rientrare in una stanza con lo stesso nome
const forms = Object.fromEntries(["formCreate", "formJoin", "formJoinLink", "formLogin"].map(id => [id, $(id)]));
const nameInputs = ["inputNameCreate", "inputNameJoin", "inputNameLink"].map($);

// --- Account di chi crea le partite
let loggingIn = ""; // "password": modulo; "face": pulsante di Face ID
function showLogin(how) {
  loggingIn = how || "";
  document.querySelectorAll(".login .form-error").forEach(error => { error.textContent = ""; });
  showPassword(false);
  $("inputPassword").value = "";
  showExpired(false);
  if (currentView !== "home") showView("home");
  syncNav();
}
function showPassword(on) {
  $("inputPassword").type = on ? "text" : "password";
  $("btnEye").setAttribute("aria-pressed", on);
  $("btnEye").setAttribute("aria-label", on ? "Nascondi la password" : "Mostra la password");
}
$("btnEye").addEventListener("pointerdown", e => e.preventDefault()); // la tastiera resta com'è
$("btnEye").addEventListener("mousedown", e => e.preventDefault());
$("btnEye").addEventListener("click", () => showPassword($("inputPassword").type === "password"));

async function signIn(email, password) {
  await authReady;
  await keepSignedIn(false);
  try {
    await auth.signInWithEmailAndPassword(email, password);
    accountOpen(true);
  } catch (err) {
    await keepSignedIn(true); // chi era entrato come giocatore conserva la sua identità
    if (err.code === "auth/too-many-requests") throw friendly("Troppi tentativi. Aspetta qualche minuto e riprova.");
    // Non si dice quale dei due è sbagliato: non si deve capire quali email hanno un account
    if (/invalid|wrong-password|user-not-found|user-disabled/.test(err.code) || /INVALID_LOGIN_CREDENTIALS/.test(err.message)) throw Object.assign(friendly("Email o password non corretti."), { wrong: true });
    throw err;
  }
}
async function logIn() {
  const email = $("inputEmail").value.trim(), password = $("inputPassword").value;
  showPassword(false); // l'iPhone propone di salvare la password solo se il campo è nascosto
  await signIn(email, password);
  document.activeElement?.blur();
  showLogin(false);
  offerFace(email, password);
}

// --- Face ID. La chiave la dà il telefono solo dopo il riconoscimento (estensione PRF delle passkey):
// email e password restano qui cifrate, e senza quella chiave non si leggono. Nulla passa dal database
const FACE_KEY = "lupus-face";
let faceName = /iPhone/.test(navigator.userAgent) ? "Face ID" : /Mac/.test(navigator.userAgent) ? "Touch ID" : "l’impronta";
document.querySelectorAll(".face-name").forEach(name => { name.textContent = faceName; });
let faceReady = false;
(async () => {
  try {
    if (!window.isSecureContext || !await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) return;
    const can = await PublicKeyCredential.getClientCapabilities?.();
    faceReady = can?.["extension:prf"] !== false;
  } catch { /* telefono senza riconoscimento: resta la password */ }
})();
const toText = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
async function faceCipher(secret) {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode("lupus-accesso") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
// Mostra Face ID e restituisce il segreto legato a questa passkey
async function askFace(id, salt) {
  const found = await navigator.credentials.get({ publicKey: {
    challenge: randomBytes(32), userVerification: "required", timeout: 60000,
    allowCredentials: [{ type: "public-key", id, transports: ["internal"] }],
    extensions: { prf: { eval: { first: salt } } }
  } });
  return found.getClientExtensionResults().prf?.results?.first;
}
async function offerFace(email, password) {
  if (!faceReady || load(FACE_KEY)) return;
  const yes = await openDialog(`Usare ${faceName} la prossima volta?`, "Email e password restano solo su questo telefono, cifrate. Per aprirle serve il tuo riconoscimento.", [
    { label: `Usa ${faceName}`, value: true, style: "primary" }, { label: "Non ora", value: false, style: "ghost" }]);
  if (!yes || !hasAccount) return;
  try {
    const salt = randomBytes(32);
    const made = await navigator.credentials.create({ publicKey: {
      challenge: randomBytes(32), rp: { name: "Lupus" }, timeout: 60000,
      user: { id: new TextEncoder().encode(auth.currentUser.uid), name: email, displayName: email },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } }
    } });
    // Alcuni telefoni danno il segreto già ora, altri solo al primo riconoscimento
    const secret = made.getClientExtensionResults().prf?.results?.first || await askFace(made.rawId, salt);
    if (!secret) return toast(`Questo telefono non permette di usare ${faceName} qui. Resta la password.`);
    const iv = randomBytes(12);
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await faceCipher(secret), new TextEncoder().encode(JSON.stringify([email, password])));
    save(FACE_KEY, { id: toText(made.rawId), salt: toText(salt), iv: toText(iv), data: toText(data) });
    toast(`Fatto: la prossima volta entri con ${faceName}.`);
  } catch (err) {
    console.error("Face ID:", err.name);
    toast(`${faceName} non attivato. Puoi riprovare al prossimo accesso.`);
  }
}
let facing = false;
async function logInWithFace() {
  const saved = load(FACE_KEY), error = $("faceLogin").querySelector(".form-error");
  if (!saved || facing) return;
  facing = true;
  error.textContent = "";
  try {
    const secret = await askFace(toBytes(saved.id), toBytes(saved.salt));
    $("btnFace").disabled = true;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: toBytes(saved.iv) }, await faceCipher(secret), toBytes(saved.data));
    await signIn(...JSON.parse(new TextDecoder().decode(plain)));
    showLogin(false);
  } catch (err) {
    if (err.wrong) { // la password è stata cambiata: quella salvata non serve più
      save(FACE_KEY, null);
      showLogin("password");
      forms.formLogin.querySelector(".form-error").textContent = "La password è cambiata: scrivi quella nuova.";
    } else error.textContent = err.friendly || (err.code ? "Connessione non riuscita. Riprova." : `${faceName} non riuscito. Riprova o usa la password.`);
    if (!err.friendly) console.error("Face ID:", err.name);
  } finally {
    facing = false;
    $("btnFace").disabled = false;
  }
}
// Con Face ID salvato basta un tocco: il riconoscimento parte subito
function startLogin() {
  const face = faceReady && !!load(FACE_KEY);
  showLogin(face ? "face" : "password");
  if (face) logInWithFace();
}
$("btnFace").addEventListener("click", logInWithFace);
$("btnFacePassword").addEventListener("click", () => showLogin("password"));
$("btnFaceBack").addEventListener("click", () => showLogin(false));
$("btnFaceForget").addEventListener("click", async () => {
  if (!await ask(`Togliere ${faceName}?`, "Per accedere dovrai scrivere di nuovo email e password.", "Togli", "danger")) return;
  save(FACE_KEY, null);
  showLogin("password");
});
async function forgotPassword() {
  const error = forms.formLogin.querySelector(".form-error"), email = $("inputEmail").value.trim();
  error.textContent = "";
  if (!email || !$("inputEmail").checkValidity()) { error.textContent = "Scrivi prima la tua email."; return; }
  try {
    auth.languageCode = "it";
    await auth.sendPasswordResetEmail(email);
  } catch (err) {
    if (err.code !== "auth/user-not-found") { error.textContent = "Connessione non riuscita. Riprova."; return; }
  }
  toast("Se l’email è giusta, riceverai un messaggio per cambiare la password.");
}

const showExpired = on => $("inviteExpired").classList.toggle("hidden", !on);

function openForm(id) {
  showExpired(false);
  const form = forms[id];
  form.querySelector(".form-error").textContent = "";
  openDialog(id === "formCreate" ? (withSurprises ? "Versione Presagi" : "Versione classica") : "Entra in una stanza", "", [], form);
}

// Prima della stanza si sceglie come giocare
let withSurprises = false;
function chooseVersion() {
  if (!hasAccount) return startLogin();
  const option = (surprises, art, label, text) => el("button", {
    type: "button", class: "version", onclick: () => { withSurprises = surprises; openForm("formCreate"); }
  }, el("img", { src: smallImg(art), alt: "", width: 540, height: 540 }), el("span", {}, el("strong", {}, label), el("small", {}, text)));
  openDialog("Come volete giocare?", "", [], el("div", { class: "versions" },
    option(false, "lupo", "Versione classica", "Il gioco di sempre, con o senza narratore."),
    option(true, "luna-di-sangue", "Versione Presagi", "Da 1 a 6 presagi possono cambiare le regole per un turno. Serve un narratore.")));
}
$("btnVersion").addEventListener("click", chooseVersion);

function showInvite(roomId, code = "") {
  invitedTo = roomId || "";
  $("inputCodeLink").value = code;
  $("linkCode").classList.toggle("hidden", !!code); // il QR code lo contiene già
  forms.formJoinLink.classList.toggle("hidden", !roomId);
  $("linkRoomName").textContent = invitedTo.replace(/-/g, " ");
  if (!roomId && location.search) history.replaceState(null, "", location.pathname);
  syncNav();
  if (roomId && code) checkInvite(roomId, code);
}
// Un invito scaduto, o di una stanza chiusa, si scopre subito e non dopo aver scritto il nome
async function checkInvite(roomId, code) {
  try {
    const me = await identity();
    if (validInvite(await codeRef(code).get())) return;
    const here = await db.collection("rooms").doc(roomId).get().catch(() => null);
    if (here?.exists && here.data().people?.[me]) return; // chi era già dentro rientra anche dopo
  } catch (err) { return console.error("Controllo invito:", err.code || err.message); } // senza rete si prova lo stesso a entrare
  if (invitedTo !== roomId || session) return;
  showInvite(null);
  showExpired(true);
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

// Dal codice si arriva alla stanza: così per entrare non serve scriverne il nome
const codeRef = code => db.collection("codes").doc(code);
const codeEntry = (roomId, from) => ({ room: roomId, expiresAt: inviteExpiry(from) });
const validInvite = doc => doc.exists && doc.data().expiresAt.toMillis() > Date.now();
// Le 12 ore partono da quando si crea la stanza o si cambia codice, non dalla rivincita
const inviteStart = () => room.createdAt?.toMillis?.() ?? Date.now();

let lastCreated = 0;
async function createRoom(roomName, playerName, surprises = false) {
  roomName = cleanName(roomName);
  playerName = cleanName(playerName);
  const roomId = slug(roomName);
  if (!roomId || !playerName) throw friendly("Scrivi il nome della stanza e il tuo nome.");
  if (Date.now() - lastCreated < 11000) throw friendly("Hai appena creato una stanza. Aspetta qualche secondo.");
  if (!hasAccount) throw friendly("Per creare una partita devi accedere.");
  const playerId = await identity();
  await cleaning; // la pulizia non deve incrociare una stanza nuova con lo stesso nome
  const batch = db.batch();
  const invite = newCode();
  batch.set(codeRef(invite), codeEntry(roomId, Date.now()));
  batch.set(db.collection("limits").doc(playerId), { at: serverTime() });
  batch.set(db.collection("rooms").doc(roomId), {
    createdAt: serverTime(),
    expiresAt: expiry(),
    roomName,
    phase: "lobby",
    invite,
    hostId: playerId,
    narratorId: surprises ? "" : null, // null: si gioca senza; "": da scegliere; altrimenti l'id di chi conduce
    ...(surprises && { surprises: 0 }), // versione presagi: quanti, si decide con i personaggi
    people: { [playerId]: { name: playerName, joinedAt: Date.now() } }
  });
  try { await batch.commit(); } catch (err) {
    // Non si può leggere la stanza di altri: se il nome è occupato la scrittura viene solo rifiutata
    if (err.code === "permission-denied") throw friendly("Nome già in uso, oppure hai appena creato un’altra stanza. Cambia nome o aspetta qualche secondo.");
    throw err;
  }
  lastCreated = Date.now();
  enterRoom(roomId, playerId, playerName);
}

// Con il link la stanza si conosce già; dal modulo la si ricava dal codice
async function joinRoom(roomName, playerName, code) {
  let roomId = slug(roomName);
  playerName = cleanName(playerName);
  code = code.trim().toUpperCase();
  if (!playerName) throw friendly("Scrivi il tuo nome.");
  if (!roomId && !/^[A-Z0-9]{6}$/.test(code)) throw friendly("Il codice ha 6 caratteri: lo vede chi è già nella stanza.");
  const playerId = await identity();
  if (!roomId) {
    const found = await codeRef(code).get();
    if (!validInvite(found)) throw friendly("Codice non valido o invito scaduto.");
    roomId = found.data().room;
  }
  const ref = db.collection("rooms").doc(roomId);
  // Chi è già nella stanza (pagina chiusa per sbaglio) rientra al suo posto, anche a partita iniziata
  const here = await ref.get().catch(err => { if (err.code !== "permission-denied") throw err; });
  if (here && !here.exists) throw friendly("Stanza non trovata: forse è stata chiusa.");
  if (here?.data().people[playerId]) return enterRoom(roomId, playerId, here.data().people[playerId].name);
  if (!code) throw friendly("Scrivi il codice: lo vede chi è già nella stanza.");
  try {
    await ref.collection("keys").doc(playerId).set({ code, expiresAt: expiry() });
  } catch (err) {
    if (err.code === "permission-denied") throw friendly("Invito non più valido, oppure la partita è già iniziata. Chiedi a chi è nella stanza.");
    throw err;
  }
  const join = () => db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    const data = doc.exists ? doc.data() : null;
    if (!data?.people) throw friendly("Stanza non trovata: forse è stata chiusa.");
    if (data.phase !== "lobby" && data.phase !== "end") {
      throw friendly("La partita è già iniziata. Entra alla prossima.");
    }
    if (Object.values(data.people).some(p => p.name.toLowerCase() === playerName.toLowerCase())) {
      throw friendly("C’è già un giocatore con questo nome. Scegline un altro.");
    }
    if (Object.keys(data.people).length >= 30) throw friendly("La stanza è piena.");
    tx.update(ref, { [`people.${playerId}`]: { name: playerName, joinedAt: Date.now() } });
  });
  // Se molti inquadrano il QR code nello stesso istante si mettono in fila da soli
  for (let tries = 4; ; tries--) {
    try { await join(); break; } catch (err) {
      if (!tries || !["aborted", "failed-precondition"].includes(err.code)) throw err;
      await new Promise(resolve => setTimeout(resolve, 200 + random(600)));
    }
  }
  enterRoom(roomId, playerId, playerName);
}

onSubmit("formCreate", () => createRoom($("inputRoomNameCreate").value.trim(), $("inputNameCreate").value.trim(), withSurprises));
onSubmit("formJoin", () => joinRoom("", $("inputNameJoin").value.trim(), $("inputCodeJoin").value));
onSubmit("formLogin", logIn);
onSubmit("formJoinLink", () => joinRoom(invitedTo, $("inputNameLink").value.trim(), $("inputCodeLink").value));

function rememberName(name) {
  nameInputs.forEach(input => { input.value = name || ""; });
}

function enterRoom(roomId, playerId, playerName) {
  session = { roomId, playerId, ...(hasAccount && { account: true }) };
  waitingGame = null;
  save(SESSION_KEY, session);
  save(NAME_KEY, playerName);
  rememberName(playerName);
  document.activeElement?.blur(); // chiude la tastiera prima di cambiare schermata
  hideSheet();
  showInvite(null);
  listen();
}

// La stanza che vedono le schermate: dati comuni più quelli riservati che spettano a questo telefono.
// Restituisce null finché non sono arrivati tutti, così non si disegna mai una partita a metà
function compose(data, secret) {
  const me = session.playerId;
  const people = Object.fromEntries(Object.entries(data.people).map(([id, p]) => [id, { ...p, ready: data.ready?.[id], seen: data.seen?.[id] }]));
  const next = { ...data, people };
  if (data.phase === "lobby" || !data.inGame) return next;
  const all = data.phase === "end" || data.narratorId === me;
  const cards = all ? secret.roles : data.inGame.includes(me) ? { [me]: secret.mine } : {};
  if (!cards || (data.narratorId === me && data.phase === "play" && !secret.calls)) return null;
  if ((all ? data.inGame : Object.keys(cards)).some(id => cards[id]?.round !== data.round)) return null;
  next.cards = cards;
  next.calls = secret.calls || {};
  // I lupi conoscono i compagni solo da quando il narratore li ha svegliati insieme
  next.assignments = Object.fromEntries((cards[me]?.pack || []).map(id => [id, "lupo"]));
  next.dealt = {};
  Object.entries(cards).forEach(([id, card]) => {
    next.assignments[id] = card.role;
    next.dealt[id] = card.dealt;
    if (card.face && people[id]) people[id].face = { id: card.face, round: data.round };
  });
  if (data.phase === "end" && !data.result.players) {
    next.result = { ...data.result, players: data.inGame.map(id => ({
      name: cards[id].name, farmer: cards[id].face || cards[id].farmer, role: cards[id].role, dealt: cards[id].dealt, dead: data.result.dead.includes(id)
    })) };
  }
  return next;
}

function listen() {
  let lastContent = "";
  let first = true;
  let latest = null;
  let secret = {}, cardsKey = "", callKey = "";
  let stopCards = [], stopCall = null;
  const ref = roomRef(), me = session.playerId;
  const failed = err => {
    // Una lettura riservata può essere rifiutata mentre cambia la fase: si riprova al prossimo aggiornamento
    if (err.code === "permission-denied") cardsKey = callKey = "-";
    else console.error("Errore lettura dati riservati:", err.code || err.message);
  };
  const follow = data => {
    const mode = data.phase === "lobby" || !data.inGame ? "" : data.phase === "end" ? "end" : data.narratorId === me ? "narrator" : data.inGame.includes(me) ? "player" : "";
    const wanted = mode && `${mode}-${data.round}`;
    if (wanted !== cardsKey) {
      stopCards.forEach(stop => stop());
      stopCards = [];
      cardsKey = wanted;
      secret = {};
      const rolesOf = query => query.onSnapshot(list => { secret.roles = Object.fromEntries(list.docs.map(d => [d.id, d.data()])); show(); }, failed);
      if (mode === "end" || mode === "narrator") stopCards.push(rolesOf(ref.collection("roles").where("round", "==", data.round)));
      if (mode === "narrator") stopCards.push(ref.collection("calls").onSnapshot(list => { secret.calls = Object.fromEntries(list.docs.map(d => [d.id, d.data()])); show(); }, failed));
      if (mode === "player") stopCards.push(ref.collection("roles").doc(me).onSnapshot(doc => { secret.mine = doc.data(); show(); }, failed));
    }
    // Quando il mio ruolo è chiamato leggo le scelte di chi è sveglio con me
    const turn = mode === "player" && data.phase === "play" && data.turn, mine = secret.mine;
    const called = turn && turn.role !== "voto" && mine?.round === data.round
      && (turn.role === "vendetta" ? turn.out === me : turn.role === "mitomane" ? mine.dealt === "mitomane" : mine.role === turn.role && mine.since <= turn.night) ? turn.key : "";
    if (called !== callKey) {
      stopCall?.();
      stopCall = null;
      callKey = called;
      if (mode === "player") secret.calls = {};
      if (called) stopCall = ref.collection("calls").doc(turn.role).onSnapshot(doc => { secret.calls = { [turn.role]: doc.data() || {} }; show(); }, failed);
    }
  };
  const show = () => {
    if (!latest || !session) return;
    follow(latest);
    const next = compose(latest, secret);
    if (!next) return;
    // Firebase avvisa anche solo per confermare ciò che è già sullo schermo: non serve ridisegnare
    const content = JSON.stringify(next);
    if (!first && content === lastContent) return;
    lastContent = content;
    const phaseChanged = room?.phase !== next.phase;
    room = next;
    preloadCards();
    renderGame();
    if (first || phaseChanged) showView("game");
    first = false;
    dealOnRequest();
  };
  syncNav();
  const stopRoom = ref.onSnapshot({ includeMetadataChanges: true }, doc => {
    // Senza rete la stanza può sembrare inesistente: si aspetta la risposta del server
    if (!doc.exists && doc.metadata.fromCache) return;
    if (!doc.exists) {
      heldInvite = null; // l'invito porta a una stanza che non c'è più
      return leaveLocally("La stanza è stata chiusa.");
    }
    const data = doc.data({ serverTimestamps: "estimate" });
    if (!data.people?.[me]) return leaveLocally("Non sei più in questa stanza.");
    heldInvite = null;
    latest = data;
    show();
  }, err => {
    if (err.code === "permission-denied") return leaveLocally("Non sei più in questa stanza.");
    console.error("Errore lettura stanza:", err.code || err.message);
    toast("Connessione persa. Ricarica la pagina.");
  });
  unsubscribe = () => { stopRoom(); stopCards.forEach(stop => stop()); stopCall?.(); };
}

// Scarica e prepara le carte mentre si aspetta, così al primo tocco si girano senza ritardi.
// Le chiede tutte, uguali per tutti: dal traffico non si capisce quale carta è toccata
let cardsReady = false;
function preloadCards() {
  if (cardsReady) return;
  cardsReady = true;
  const load = () => ["retro", "lupo", "contadino", "contadina", "comandante", "veggente", "mitomane", "strega", ...(playsSurprises() ? SURPRISES.map(x => x.id) : [])].forEach(id => {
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
  // Il QR era di una stanza nuova con il nome di quella vecchia: si entra da nuovi, non si resta sulla Home
  if (heldInvite) {
    const [roomId, code] = heldInvite;
    heldInvite = null;
    return showInvite(roomId, code);
  }
  if (message) toast(message);
}

// Fasi: "lobby" stanza, "ready" il narratore aspetta che siano tutti pronti, "reveal" ognuno guarda la carta, "play", "end"
const inMatch = () => ["ready", "reveal", "play"].includes(room.phase);

// Se esce chi conduce, il posto di narratore torna libero
const removal = playerId => ({
  [`people.${playerId}`]: DELETE,
  ...(room.narratorId === playerId && { narratorId: inMatch() ? null : "" })
});

// Con la stanza si cancellano anche carte, scelte e biglietti: nel database non resta nulla
async function deleteRoom(ref = roomRef(), data = room) {
  // I biglietti ricordano anche chi è entrato e poi uscito: la sua carta va cancellata come le altre
  const entered = await ref.collection("keys").get().then(all => all.docs.map(d => d.id), () => []);
  const batch = db.batch();
  new Set([...entered, ...Object.keys(data.people), ...(data.inGame || [])]).forEach(id => ["keys", "roles"].forEach(name => batch.delete(ref.collection(name).doc(id))));
  batch.delete(codeRef(data.invite));
  [...ROLES.map(r => r.id), "voto", "vendetta"].forEach(id => batch.delete(ref.collection("calls").doc(id)));
  batch.delete(ref);
  await batch.commit();
}
// Le stanze dimenticate aperte: a ogni accesso si cancellano quelle di chi accede, scadute da sole dopo 24 ore
let cleaning = Promise.resolve();
async function deleteExpiredRooms() {
  const mine = await db.collection("rooms").where("hostId", "==", auth.currentUser.uid).get();
  for (const doc of mine.docs) {
    const data = doc.data();
    if (doc.id === session?.roomId || !(data.expiresAt?.toMillis?.() < Date.now())) continue;
    await deleteRoom(doc.ref, data).catch(err => console.error("Pulizia stanza:", err.code || err.message));
  }
}
// Chi viene tolto dall'host non può rientrare con lo stesso QR code: il codice cambia
const kick = id => updateRoom({ ...removal(id), invite: newCode() });

async function leaveRoom() {
  if (isHost()) {
    if (!await ask("Chiudere la stanza?", "La partita finisce per tutti.", "Chiudi la stanza", "danger")) return;
    if (!session) return;
    try { await deleteRoom(); } catch (err) {
      console.error("Errore chiusura stanza:", err.code || err.message);
      toast("Connessione non riuscita. Riprova.");
    }
    return; // l'ascolto della stanza riporta tutti alla Home
  }
  const inGame = inMatch();
  if (!await ask("Uscire dalla stanza?", inGame && isNarrator()
    ? "Sei il narratore: gli altri continueranno senza."
    : inGame ? "Non potrai rientrare finché la partita non finisce." : "", "Esci", "danger")) return;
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
  if (!myTurn()) cardInsteadOfVote = false;
  const signature = [room.phase, room.round, mine, room.hostId,
    room.phase === "lobby" && !choosingRoles ? "" : room.narratorId, choosingRoles, turnOnScreen()?.key, myCard()?.omen?.state, playsSurprises()].join("|");
  if (signature === gameSignature && refreshGame) return refreshGame();
  gameSignature = signature;
  if (!waitingForStart()) closeRules();
  if (zoom.open && zoom.classList.contains("full")) resetRoleCard(); // il turno è cambiato: la carta del presagio non resta aperta
  refreshGame = null;
  keepScreenOn(room.phase === "play"); // così tutti vedono cambiare il cielo
  if (room.phase !== "play") Sounds.stopAll();
  if (room.phase === "lobby") setScene("dusk");
  if (room.phase === "lobby") return choosingRoles && isHost() ? renderRolePicker() : renderLobby();
  choosingRoles = false;
  if (room.phase === "end") return renderEnd();
  if (isNarrator()) return room.phase === "play" ? renderNarrator() : renderWaiting();
  if (!mine) return renderSpectator();
  if (room.phase === "play") return turnOnScreen() ? renderTurn() : renderTable(mine);
  setScene("dusk");
  // Se il narratore esce prima del via non c'è più nessuno da aspettare: si passa alle carte
  if (room.phase === "ready" && room.narratorId) return renderReady();
  renderMyCard(mine);
}

// Sostituisce la schermata mantenendo il focus sul pulsante appena usato
function mount(...nodes) {
  const key = document.activeElement?.dataset?.key;
  const all = nodes.flat().filter(Boolean);
  const inLane = node => node.matches(".dock, .result");
  $("viewGame").replaceChildren(...all.filter(node => !inLane(node)));
  $("lane").replaceChildren(...all.filter(inLane));
  if (key) document.querySelector(`#viewGame [data-key="${key}"], #lane [data-key="${key}"]`)?.focus({ preventScroll: true });
}

function avatar(player, index) {
  const initials = player.name.split(/\s+/).filter(Boolean).map(w => [...w][0]).join("").slice(0, 2).toUpperCase();
  return el("span", { class: `avatar tone-${index % 6}`, "aria-hidden": "true" }, initials);
}

// --- Stanza d'attesa
const inviteLink = () => `${location.origin}${location.pathname}?stanza=${encodeURIComponent(session.roomId)}#${room.invite}`; // dopo il # il codice non arriva al server del sito

function qrImage() {
  if (typeof qrcode !== "function") return null;
  const qr = qrcode(0, "M");
  qr.addData(inviteLink());
  qr.make();
  return el("img", { class: "qr", src: qr.createDataURL(8, 16), alt: "QR code per entrare nella stanza" });
}

async function shareCode() {
  const text = `Stanza ${room.roomName}, codice ${room.invite}`;
  if (navigator.share) {
    try { await navigator.share({ text }); } catch { /* annullato */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast("Codice copiato.");
  } catch {
    toast(text);
  }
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

async function renewInvite() {
  if (await ask("Cambiare codice e link?", "QR code, codice e link già condivisi non varranno più. Chi è nella stanza ci resta.", "Cambia", "danger") && session) updateRoom({ invite: newCode(), createdAt: serverTime() });
}

function renderLobby() {
  const host = isHost();
  const list = el("ul", { class: "people" });
  const status = el("p", { class: "lead center" });
  const start = button("Scegli i personaggi", () => { choosingRoles = true; renderGame(); toTop(); });
  const surprising = playsSurprises();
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
  const qr = el("div", { class: "qr-box" });
  const codeText = el("strong", { class: "code" });
  const valid = el("p", { class: "note valid" });
  let shownCode = "";
  const picker = el("div", { class: "narrator-pick", role: "radiogroup", "aria-label": "Chi fa il narratore?" });

  refreshGame = () => {
    if (room.invite !== shownCode) {
      shownCode = room.invite;
      codeText.textContent = shownCode;
      if (host) qr.replaceChildren(...[qrImage()].filter(Boolean));
    }
    const ends = inviteExpiry(inviteStart()).toMillis();
    valid.textContent = ends < Date.now() ? "L’invito è scaduto. Per far entrare altri, cambia codice e link."
      : `L’invito vale fino alle ${new Date(ends).toLocaleTimeString("it", { hour: "2-digit", minute: "2-digit" })}. Se chiudi la stanza, scade subito.`;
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
            if (await ask(`Rimuovere ${p.name}?`, "Cambierà anche il codice della stanza: il vecchio QR code non varrà più.", "Rimuovi", "danger") && session) kick(p.id);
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
    toggle.disabled = surprising && withNarrator; // i presagi li fa accadere il narratore
    picker.classList.toggle("hidden", !withNarrator);
    picker.replaceChildren(...(withNarrator ? everyone() : []).map((p, i) => el("button", {
      type: "button", role: "radio", "aria-checked": String(p.id === room.narratorId),
      onclick: () => updateRoom({ narratorId: p.id })
    }, avatar(p, i), el("span", {}, p.id === session.playerId ? "Io" : p.name))));
    const lacking = surprising && !withNarrator;
    start.disabled = lacking || toChoose || n < MIN_PLAYERS;
    status.textContent = isNarrator() && !host
      ? "Sei il narratore: condurrai tu la partita."
      : !host
        ? "Aspetta che l’host faccia partire la partita."
        : lacking ? "Nella versione Presagi serve un narratore."
        : toChoose
          ? "Tocca chi farà il narratore."
          : n < MIN_PLAYERS
            ? `Servono almeno ${MIN_PLAYERS} giocatori${withNarrator ? ", oltre al narratore" : ""}. Ora ${n === 1 ? "ce n’è 1" : `sono ${n}`}.`
            : `${n} giocatori pronti a ricevere un ruolo${withNarrator ? "" : ", senza narratore"}.`;
  };

  mount(
    el("p", { class: "eyebrow center" }, "Stanza"),
    el("h1", { class: "title center" }, room.roomName),
    surprising && el("p", { class: "note center" }, "Versione Presagi"),
    el("div", { class: "panel center" },
      host && el("p", { class: "qr-hint" }, "Inquadra con il telefono"),
      host && qr,
      !host && el("p", {}, "Manca qualcuno? Mandagli il link o il codice."),
      el("p", { class: "codeline" }, "Codice: ", codeText),
      button("Condividi il link", shareInvite),
      button("Condividi il codice", shareCode, "outline"),
      host && button("Cambia codice e link", renewInvite, "ghost"),
      host && valid),
    list,
    farmerPanel,
    host && el("div", { class: "panel" },
      el("label", { class: "row", for: "narratorSwitch" },
        el("span", {}, el("strong", {}, "C’è un narratore"),
          el("small", {}, `Conduce la partita e non riceve una carta.${surprising ? " Nella versione Presagi serve sempre." : ""}`)),
        toggle),
      picker),
    status,
    host && start,
    button(host ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost danger-text")
  );
  refreshGame();
}

// --- Presagi: si sceglie solo quanti. Quali, in che ordine e in quale notte li sorteggia in segreto il telefono del narratore
const SURPRISES = [
  { id: "luna-di-sangue", label: "Luna di sangue", text: "Stanotte il branco può scegliere due vittime. Per colpire due volte, tutti i lupi devono concordare su entrambe le scelte." },
  { id: "morso", label: "Il morso", text: "Stanotte potete trasformare una persona in Lupo invece di divorarla. Perde il suo ruolo e caccia con voi dalla prossima notte. Fallisce solo se la protegge il Comandante." },
  { id: "vendetta", label: "Vendetta", text: "Chi viene eliminato con il voto può portare con sé una delle persone che lo hanno votato. Può anche rinunciare." },
  { id: "doppia-visione", label: "La Doppia Visione", text: "Stanotte la Veggente può scoprire due persone invece di una." },
  { id: "campana", label: "La Campana della Verità", text: "La campana rivela se la persona appena eliminata con il voto era un Lupo." },
  { id: "tracce", label: "Le Tracce del Branco", text: "Le impronte rivelano quanti Lupi restano nel villaggio." }
];
const MAX_SURPRISES = SURPRISES.length;
const surpriseOf = id => SURPRISES.find(x => x.id === id);
// Si annuncia solo il nome: la regola è sul retro, un tocco gira la carta e un altro la rigira
let openOmen = ""; // il presagio girato: resta girato anche se la schermata si aggiorna
function surpriseCard(id) {
  const { label, text } = surpriseOf(id), key = `${room.turn?.key}/${id}`;
  const hint = el("p", { class: "hint", "aria-hidden": "true" });
  const card = el("button", { type: "button", class: "flip", "data-key": `omen-${id}`, onclick: () => {
    stopInvite(card);
    openOmen = openOmen === key ? "" : key;
    show();
  } },
    el("span", { class: "flip-inner" },
      el("span", { class: "face back" }, el("img", { src: cardImg(id), alt: "", draggable: "false" })),
      el("span", { class: "face zoom-back" }, el("strong", { class: "zoom-title" }, label), el("span", {}, text))),
    el("span", { class: "touch" }));
  const show = () => {
    const open = openOmen === key;
    card.classList.toggle("open", open);
    card.setAttribute("aria-label", open ? `${label}. ${text} Tocca per rigirare la carta.` : `${label}. Tocca per leggere la regola.`);
    hint.textContent = open ? "Tocca per rigirarla" : "Tocca per leggere la regola";
  };
  show();
  card.classList.toggle("invite", openOmen !== key);
  return el("div", { class: "surprise" }, card, hint);
}
// Di notte la carta è piccola: un tocco la apre al centro a tutto schermo, un altro la gira sulla regola
const OMEN_SIGNS = {
  "luna-di-sangue": ["ai lupi", "Indicate insieme la prima vittima, poi la seconda."],
  morso: ["ai lupi", "Un dito per divorare, due dita per mordere."],
  "doppia-visione": ["alla Veggente", "Indica una persona alla volta."]
};
// `showing`: la apre chi conduce, per mostrarla in silenzio a chi non usa il telefono
function omenThumb(id, { showing } = {}) {
  const { label, text } = surpriseOf(id), [who, sign] = OMEN_SIGNS[id];
  const open = thumb => {
    const hint = el("p", { class: "note", role: "status" });
    const card = el("button", { type: "button", class: "zoom-card", onclick: e => { e.stopPropagation(); turn(!card.classList.contains("turned")); } },
      el("span", { class: "zoom-inner" },
        el("span", { class: "face" }, el("img", { src: cardImg(id), alt: "", draggable: "false" })),
        el("span", { class: "face zoom-back" }, el("strong", { class: "zoom-title" }, label), el("span", {}, text))));
    const turn = on => {
      card.classList.toggle("turned", on);
      card.setAttribute("aria-label", on ? `${label}. ${text} Tocca per rigirare la carta.` : `${label}. Tocca per leggere la regola.`);
      hint.textContent = on ? "Tocca la carta per rigirarla" : "Tocca la carta per leggere la regola";
    };
    turn(false);
    openZoom(thumb, card,
      el("div", { class: "zoom-head" }, el("p", { class: "eyebrow" }, "Un presagio"), el("p", { class: "title huge" }, label)),
      el("div", { class: "zoom-text" }, hint, showing && el("p", { class: "sign" }, sign), button("Chiudi", () => {}, "outline")));
  };
  return el("button", { type: "button", class: "surprise small show-omen", "data-key": "omen", "aria-label": `${label}: apri la carta a tutto schermo${showing ? ` e mostrala ${who}` : ""}`,
    onclick: e => open(e.currentTarget.querySelector("img")) },
    el("img", { src: smallImg(id), alt: "", width: 540, height: 540 }),
    el("span", { class: "surprise-name" }, el("span", { class: "eyebrow" }, "Un presagio"), el("span", { class: "title" }, label),
      el("span", { class: "hint" }, showing ? `Toccala e mostrala ${who}` : "Tocca per aprirla")));
}
const playsSurprises = () => Number.isInteger(room.surprises);
const suggestedSurprises = n => n >= 12 ? 3 : n >= 8 ? 2 : 1;
let surpriseCount = null; // null: vale il numero consigliato per quanti siete
const chosenSurprises = () => surpriseCount ?? suggestedSurprises(players().length);
function drawSurprises(n) {
  // Dal secondo turno, a ogni turno decide il caso: due possibilità su tre che ne esca uno, fino al numero scelto.
  // Se la partita finisce prima ne escono meno, anche nessuno. Si sorteggia tutto subito: tornando indietro non cambia.
  // Il mazzo è già mescolato: al momento giusto esce la prima carta che si può applicare
  const nights = [];
  for (let night = 2; nights.length < n; night++) if (random(3) < 2) nights.push(night);
  return { nights, deck: shuffle(SURPRISES.map(x => x.id)), used: [] };
}
function surprisePanel(onchange) {
  const value = el("output", {});
  const change = delta => { surpriseCount = chosenSurprises() + delta; onchange(); };
  const minus = el("button", { type: "button", "aria-label": "Togli un presagio", onclick: () => change(-1) });
  const plus = el("button", { type: "button", class: "plus", "aria-label": "Aggiungi un presagio", onclick: () => change(1) });
  const text = el("p", { class: "note" });
  // Ripensamento: la stanza, le persone e i personaggi scelti restano
  const classic = button("Passa alla versione classica", async () => {
    if (await ask("Passare alla versione classica?", "Si gioca senza presagi. La stanza, le persone e i personaggi scelti restano.", "Passa alla classica") && session && room.phase === "lobby") updateRoom({ surprises: DELETE });
  }, "outline");
  const node = el("div", { class: "panel surprises" },
    el("strong", {}, "Quanti presagi al massimo?"),
    el("div", { class: "surprise-cards" }, SURPRISES.map(x => el("img", { src: smallImg(x.id), alt: x.label, width: 540, height: 540 }))),
    el("div", { class: "stepper" }, minus, value, plus), text, classic);
  return { node, refresh() {
    classic.disabled = !!room.deal;
    const n = chosenSurprises();
    value.textContent = n;
    minus.disabled = n <= 1;
    plus.disabled = n >= MAX_SURPRISES;
    const which = n === 1 ? "Può capitarne uno, oppure nessuno." : n === MAX_SURPRISES ? "Possono capitare tutti, solo alcuni o nessuno." : `Possono capitarne fino a ${COUNT_WORDS[n]}, oppure nessuno.`;
    text.textContent = `${which} Dal secondo turno decide il caso, uno per turno al massimo: è una sorpresa anche per il narratore.`;
  } };
}

// --- Scelta dei personaggi
function suggestedCounts(n) {
  const c = { lupo: n >= 12 ? 3 : n >= 7 ? 2 : 1, veggente: n >= 4 ? 1 : 0, comandante: n >= 6 ? 1 : 0, strega: n >= 8 ? 1 : 0, mitomane: n >= 10 && room.narratorId ? 1 : 0 };
  c.contadino = n - Object.values(c).reduce((a, b) => a + b, 0);
  return c;
}
const totalCount = () => ROLES.reduce((sum, r) => sum + (counts[r.id] || 0), 0);

function renderRolePicker() {
  counts = counts || null; // la composizione resta su questo telefono: agli altri non si dice
  if (!counts || totalCount() !== players().length) counts = suggestedCounts(players().length);
  // Il Mitomane si trasforma solo attraverso il narratore: senza, il suo posto va a un contadino
  if (!room.narratorId && counts.mitomane) counts = { ...counts, mitomane: 0, contadino: (counts.contadino || 0) + counts.mitomane };

  const summary = el("p", { class: "summary", role: "status" });
  const dealButton = button("Distribuisci le carte", dealRoles);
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

  const surprises = playsSurprises() && surprisePanel(() => refreshGame());
  if (surprises) updaters.push(surprises.refresh);

  refreshGame = () => {
    updaters.forEach(fn => fn());
    const total = totalCount();
    const needed = players().length;
    const wolves = counts.lupo || 0;
    const problem = total < needed ? `Manca${needed - total === 1 ? "" : "no"} ${plural(needed - total, "personaggio", "personaggi")}.`
      : total > needed ? `${plural(total - needed, "personaggio", "personaggi")} di troppo.`
      : wolves === 0 ? "Serve almeno un lupo."
      : wolves * 2 >= needed ? "Troppi lupi: vincerebbero subito." : "";
    summary.textContent = room.deal ? "Il telefono del narratore sta distribuendo le carte…" : `${total} su ${needed}. ${problem || "Tutto pronto."}`;
    summary.classList.toggle("ok", !problem);
    dealButton.disabled = !!problem || !!room.deal;
  };

  mount(
    el("h1", { class: "title" }, "Chi abita il villaggio?"),
    el("p", { class: "lead" }, "Ti proponiamo una combinazione equilibrata. Cambiala come vuoi."),
    el("div", { class: "picks" }, cards),
    surprises && surprises.node,
    el("div", { class: "sticky-actions" }, summary, dealButton),
    button("Torna alla stanza", () => { choosingRoles = false; renderGame(); }, "ghost")
  );
  refreshGame();
}

// Distribuisce il telefono di chi conduce. Se il narratore non è l'host, l'host glielo chiede:
// così il telefono di chi gioca non conosce mai le carte degli altri
async function dealRoles(event) {
  const trigger = event.currentTarget;
  trigger.disabled = true;
  const ok = !room.narratorId || isNarrator() ? await deal(counts, chosenSurprises())
    : await updateRoom({ deal: { at: Date.now(), counts, ...(playsSurprises() && { surprises: chosenSurprises() }) } });
  if (!ok) trigger.disabled = false;
}
async function deal(chosen, surprises) {
  const people = players();
  const pool = shuffle(ROLES.flatMap(r => Array(chosen[r.id] || 0).fill(r.id)));
  if (pool.length !== people.length) { refreshGame?.(); return false; }
  const round = Math.max(Date.now(), (room.round || 0) + 1);
  return updateRoom({
    phase: room.narratorId ? "ready" : "reveal", round, inGame: people.map(p => p.id), ready: {}, seen: {}, deal: DELETE,
    ...(playsSurprises() && { surprises })
  }, {
    from: "lobby",
    also: people.map((p, i) => ({ path: ["roles", p.id], set: { round, role: pool[i], dealt: pool[i], since: 1, name: p.name, farmer: farmerOf(p), expiresAt: expiry() } }))
  });
}
let dealing = 0;
async function dealOnRequest() {
  if (!session || room.phase !== "lobby" || !room.deal || !isNarrator() || dealing === room.deal.at) return;
  dealing = room.deal.at;
  // Se intanto è entrato o uscito qualcuno i conti non tornano: l'host sceglie di nuovo
  if (!await deal(room.deal.counts || {}, room.deal.surprises || 1) && session && room.phase === "lobby") updateRoom({ deal: DELETE });
}

// --- Carte che si girano finché si tiene premuto
function pressAndHold(card, open, close) {
  const start = () => { closeOpenCard = close; open(); };
  card.addEventListener("pointerdown", e => {
    if (e.button) return;
    try { card.setPointerCapture(e.pointerId); } catch { /* puntatore già rilasciato */ }
    start();
  });
  ["pointerup", "pointercancel", "lostpointercapture", "blur"].forEach(name => card.addEventListener(name, close));
  card.addEventListener("keydown", e => {
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); start(); }
  });
  card.addEventListener("keyup", close);
  card.addEventListener("contextmenu", e => e.preventDefault());
}
// Ferma l'invito animato: la carta riparte dall'inclinazione in cui si trova, senza scatti
function stopInvite(card) {
  if (!card.classList.contains("invite")) return;
  const inner = card.querySelector(".flip-inner");
  const { rotate, scale } = getComputedStyle(inner);
  Object.assign(inner.style, { rotate, scale });
  card.classList.remove("invite");
  inner.getBoundingClientRect();
  Object.assign(inner.style, { rotate: "", scale: "" });
}

// --- La mia carta: visibile solo mentre si tiene premuto
const SEEN_AFTER = 400; // ms: il tempo perché la carta si giri e il ruolo si legga
function holdCard(roleId, note, { onSeen, onClose } = {}) {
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
  Tilt.attach(card, card.firstChild);
  let openedAt = 0, seenTimer = 0;

  const open = () => {
    if (openedAt) return;
    openedAt = Date.now();
    seenTimer = setTimeout(() => onSeen?.(), SEEN_AFTER);
    stopInvite(card);
    card.classList.add("open");
    hint.classList.add("hidden");
    secret.replaceChildren(el("p", {}, el("strong", {}, `Sei: ${labelOf(roleId, me)}. `), note, role.description));
    navigator.vibrate?.(30);
  };
  const close = () => {
    if (!openedAt) return;
    const seenFor = Date.now() - openedAt;
    openedAt = 0;
    clearTimeout(seenTimer);
    card.classList.remove("open");
    hint.classList.remove("hidden");
    secret.replaceChildren();
    if (seenFor >= SEEN_AFTER) {
      hint.textContent = "Tieni premuto per rivederla";
      return onClose?.();
    }
    // Tocco troppo breve: si spiega meglio il gesto e riparte l'invito
    hint.textContent = "Non staccare il dito: tieni premuto";
    hint.animate?.({ scale: [1, 1.08, 1] }, { duration: 450, easing: "ease-out" });
    card.classList.add("invite");
  };
  pressAndHold(card, open, close);
  return el("div", { class: "hold" }, card, el("div", { class: "under-card" }, hint, secret));
}
let closeOpenCard = null;
document.addEventListener("visibilitychange", () => { if (document.hidden) closeOpenCard?.(); });

const myCard = () => room.cards?.[session.playerId];
const changedNote = () => myCard()?.bitten ? "Il Morso ti ha trasformato: cacci con i lupi dalla notte dopo. "
  : myCard()?.omen?.state === "failed" ? "Il Morso non è riuscito. "
  : myCard()?.omen?.state === "done" ? "Il Morso è riuscito: dalla prossima notte siete uno in più. "
  : wasMitomane(session.playerId) ? "Eri il Mitomane: giochi con questo ruolo dalla seconda notte. " : "";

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
    if (!await updateRoom({ [`ready.${session.playerId}`]: room.round })) ready.disabled = false;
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
    el("div", {}, ready, button("Regole", openRules, "glass"), button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost danger-text"))));
  refreshGame();
}

// La partita è iniziata: girare la carta basta, la conferma parte da sola e arriva al narratore
function renderMyCard(roleId) {
  const hasSeen = () => room.people[session.playerId].seen === room.round;
  const title = el("h1", { class: "title center" });
  const lead = el("p", { class: "lead center" });
  let sending = false;
  const confirm = async () => {
    if (sending || hasSeen()) return;
    sending = true;
    await updateRoom({ [`seen.${session.playerId}`]: room.round }); // se la rete manca si riprova al prossimo giro della carta
    sending = false;
  };
  const begin = isHost() && !room.narratorId && button("", startPlaying); // altrimenti inizia il narratore

  const hold = holdCard(roleId, changedNote(), { onSeen: confirm, onClose: () => refreshGame?.() });
  refreshGame = () => {
    if (hold.querySelector(".flip.open")) return; // niente si sposta mentre si guarda la carta
    const done = hasSeen();
    title.textContent = done ? "Tutto pronto" : "La tua carta";
    lead.textContent = done ? waitingText() : "Assicurati che nessuno stia guardando.";
    if (begin) {
      begin.classList.toggle("hidden", !done);
      begin.textContent = missingPlayers().length ? "Inizia comunque" : "Inizia la partita";
    }
  };
  mount(title, lead, begin, hold,
    button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost danger-text"));
  refreshGame();
}

// Durante la partita: il villaggio a tutto schermo e la carta piccola, che cresce mentre si tiene premuta
function renderTable(roleId) {
  const title = el("h1", { class: "title huge center", role: "status" });
  const lead = el("p", { class: "lead center" });
  const alone = !room.narratorId; // senza narratore poteri e orario si gestiscono da qui
  const omen = el("div", {});
  const table = el("div", { class: "table" }, el("p", { class: "eyebrow center omen-only" }, "Un presagio"), title, lead, omen, holdCard(roleId, changedNote()));
  refreshGame = () => {
    const night = momentNow() === "night";
    const turn = room.turn;
    const shown = turn?.role === "presagio" ? turn.omen : "";
    setScene(night ? "night" : "day");
    if (omen.dataset.id !== shown) {
      omen.dataset.id = shown;
      omen.replaceChildren(...(shown ? [surpriseCard(shown)] : []));
      table.classList.toggle("omen", !!shown);
    }
    if (shown) {
      title.textContent = surpriseOf(shown).label;
      lead.textContent = turn.news || "";
      lead.classList.toggle("news-line", !!turn.news);
      return;
    }
    lead.classList.remove("news-line");
    if (turn?.role === "vendetta") {
      title.textContent = "Vendetta";
      lead.textContent = `${nameOf(turn.out)} può portare con sé una delle persone che lo hanno votato.`;
      return;
    }
    title.textContent = night ? "È notte" : "È giorno";
    lead.textContent = night
      ? alone ? "Posa il telefono e chiudi gli occhi." : "Chiudi gli occhi. Quando chiamano il tuo ruolo puoi scegliere anche da qui."
      : "Apri gli occhi. Si discute e si vota.";
  };
  mount(
    el("div", { class: "stage-bar" }, el("span", { class: "spacer" }),
      cardInsteadOfVote && el("button", { type: "button", class: "chip", onclick: swapCardAndVote }, "Torna al voto"),
      alone && el("button", { type: "button", class: "chip", onclick: showMyPower }, "Potere"),
      alone && isHost()
        ? el("button", { type: "button", class: "chip", onclick: openHostSheet }, "Partita")
        : el("button", { type: "button", class: "chip danger-text", onclick: leaveRoom }, "Esci")),
    table);
  refreshGame();
}

// --- Il mio turno di notte: chi vuole sceglie dal telefono, altrimenti indica e segna il narratore.
// Il telefono scrive solo la propria scelta (calls/<ruolo>), che leggono il narratore e chi è sveglio con lui:
// a farla valere è sempre il narratore
// Di giorno il "ruolo" chiamato è "voto" e tocca a tutti i vivi
const plays = (id, roleId, night) => roleId === "voto" ? !!room.assignments?.[id] : roleId === "mitomane" ? room.dealt?.[id] === "mitomane"
  : room.assignments?.[id] === roleId && !(night === 1 && wasMitomane(id));
function myTurn() {
  const turn = room?.turn, me = session?.playerId;
  if (!turn || room.phase !== "play" || !room.people[room.narratorId] || me === room.narratorId) return null;
  const [round, night] = turn.key.split("-").map(Number);
  return round === room.round && !turn.dead.includes(me) && (turn.role === "vendetta" ? turn.out === me : plays(me, turn.role, night)) ? { ...turn, night } : null;
}
// Mentre si vota si può tornare un momento alla propria carta
let cardInsteadOfVote = false;
const turnOnScreen = () => {
  const turn = myTurn();
  return turn && !(cardInsteadOfVote && turn.role === "voto" && !turn.closed) ? turn : null;
};
const swapCardAndVote = () => { cardInsteadOfVote = !cardInsteadOfVote; renderGame(); toTop(); };
const pickOf = (id, key) => Object.values(room.calls || {}).find(call => call.key === key)?.picks[id] || null;
const VOTE_KEY = "lupus-vote"; // il proprio voto non si rilegge dal database: lo ricorda il telefono
// La vittima vale solo se più della metà dei lupi svegli indica la stessa persona e, con il Morso, la stessa azione.
// Con la Luna di sangue la seconda vale solo se tutti indicano le stesse due persone
function packChoice(picks, voters, two) {
  const votes = {};
  picks.forEach(pick => {
    const id = pick?.ids[0], key = `${pick?.bite ? "bite" : "hunt"}/${id}`;
    if (id) (votes[key] ||= { id, bite: !!pick.bite, n: 0 }).n++;
  });
  const won = Object.values(votes).find(vote => vote.n * 2 > voters);
  if (!won) return { ids: [], bite: false, n: 0 };
  const second = two && won.n === voters && picks[0].ids[1];
  return { ...won, ids: [won.id, second && picks.every(pick => pick.ids[1] === second) && second].filter(Boolean) };
}

// Voti del giorno: esce chi ne ha di più; in parità si rivota tra chi ha pareggiato (`only`), finché esce qualcuno
function countVotes(key, dead, only) {
  const voters = dealtPlayers().filter(p => !dead.includes(p.id));
  const votes = {};
  let voted = 0;
  voters.forEach(p => {
    const id = pickOf(p.id, key)?.ids.find(x => !dead.includes(x) && (!only?.length || only.includes(x)));
    if (id) { voted++; votes[id] = (votes[id] || 0) + 1; }
  });
  const most = Math.max(0, ...Object.values(votes));
  const first = Object.keys(votes).filter(id => votes[id] === most);
  return { votes, voted, total: voters.length, first, out: first.length === 1 ? first[0] : null };
}
const verdictText = ({ votes, first }) => first.length ? `Ha preso ${votes[first[0]]} ${votes[first[0]] === 1 ? "voto" : "voti"}.` : "";

const TURNS = {
  voto: { ask: "Chi esce dal villaggio?", free: true },
  lupo: { ask: "Chi volete divorare?", free: true },
  comandante: { ask: "Chi vuoi proteggere?", free: true },
  veggente: { ask: "Chi vuoi scoprire?", confirm: "Scopri chi è" },
  strega: { ask: "Chi credi sia un lupo?", confirm: "Conferma" },
  mitomane: { ask: "In chi vuoi trasformarti?", confirm: "Trasformati" },
  vendetta: { ask: "Chi porti con te?" }
};

function renderTurn() {
  const me = session.playerId;
  let draft = null; // scelta non ancora confermata
  let drafts = []; // con la Doppia Visione: le due persone, prima della conferma
  let biting = null; // con il Morso: se divorare o mordere, finché non si sceglie una persona
  setScene(["voto", "vendetta"].includes(myTurn().role) ? "day" : "night");
  const send = async pick => {
    const { key, role } = myTurn();
    const before = load(VOTE_KEY);
    if (role === "voto") { save(VOTE_KEY, { key, ids: pick.ids }); refreshGame(); }
    if (!await updateRoom({}, { also: [{ path: ["calls", role], update: { [`picks.${me}`]: pick } }] }) && role === "voto") { save(VOTE_KEY, before); refreshGame?.(); }
  };
  refreshGame = () => {
    const turn = myTurn();
    if (!turn) return;
    const { key, role, dead, closed } = turn;
    const { ask: question, free, confirm } = TURNS[role];
    const day = role === "voto", revenge = role === "vendetta";
    const moon = role === "lupo" && turn.omen === "luna-di-sangue";
    const bite = role === "lupo" && room.cards?.[me]?.omen?.key === key; // lo sa solo il branco
    const twice = role === "veggente" && room.cards?.[me]?.omen?.key === key;
    const team = dealtPlayers().filter(p => !dead.includes(p.id) && plays(p.id, role, turn.night));
    const myVote = day && load(VOTE_KEY);
    const mine = day ? myVote?.key === key && myVote.ids.length ? myVote : null : pickOf(me, key);
    const isWolf = id => room.assignments[id] === "lupo";
    // Veggente e strega non hanno le carte degli altri: la risposta arriva dal telefono del narratore
    const answer = room.cards?.[me]?.answer?.key === key ? room.cards[me].answer : null;
    const choose = id => {
      if (twice) { drafts = drafts.includes(id) ? drafts.filter(x => x !== id) : [...drafts, id].slice(-2); return refreshGame(); }
      if (!free) { draft = draft === id ? null : id; return refreshGame(); }
      if (bite) return send({ ids: mine?.ids.includes(id) ? [] : [id], saved: [], bite: !!(biting ?? mine?.bite) });
      // Luna di sangue: quando tutti hanno indicato la stessa prima vittima, un altro nome diventa la seconda
      const first = mine?.ids[0];
      if (moon && first && first !== id && team.every(p => pickOf(p.id, key)?.ids[0] === first)) return send({ ids: mine.ids[1] === id ? [first] : [first, id], saved: [] });
      send({ ids: mine?.ids.includes(id) ? [] : [id], saved: [] });
    };
    const alive = dealtPlayers().filter(p => !dead.includes(p.id));
    // Il comandante può proteggere ogni persona, anche se stesso, una volta sola
    const saved = role === "comandante" && room.cards?.[me]?.saved || [];
    const people = revenge ? alive.filter(p => turn.only.includes(p.id)) : role === "lupo" ? alive.filter(p => !isWolf(p.id)) : day ? alive.filter(p => !turn.only?.length || turn.only.includes(p.id)) : role === "comandante" ? alive : alive.filter(p => p.id !== me);
    const count = day && turn.count;
    const spent = id => day ? id === me : saved.includes(id);
    const locked = closed || (!free && !!mine);
    const notes = [], answers = [];
    let title = question, grid = null, action = null, scene = null;

    if (locked && role === "mitomane" && wasMitomane(me)) {
      title = "";
      scene = outcome(key, { from: "mitomane", to: faceOf(room.assignments[me], room.people[me]), tone: "gold", mask: true,
        over: "Ora sei", word: labelOf(room.assignments[me], room.people[me]), text: "Giocherai con questo ruolo dalla prossima notte." });
    } else if (day && typeof turn.out === "string") {
      title = "Il villaggio ha deciso.";
      grid = el("div", { class: "news decided", style: since("news", key) }, turn.out && el("p", {}, turn.out === me ? "Esci dal villaggio" : "Esce dal villaggio"),
        el("p", { class: "title huge" }, turn.out ? nameOf(turn.out) : "Nessuno"), el("p", {}, verdictText(count)));
    } else if (closed) {
      title = day || revenge ? "Decide il narratore" : "Ha segnato il narratore";
    } else if (role === "lupo" && !room.cards?.[me]?.pack) {
      notes.push("Un momento…"); // senza i compagni si rischierebbe di indicarne uno
    } else {
      grid = chips(people, mine?.ids || (twice ? drafts : [draft]), choose, id => locked || spent(id), count?.votes);
      if (day) {
        if (turn.only?.length) title = "Parità: si vota di nuovo";
        notes.push(turn.only?.length ? "Scegli solo tra chi ha preso più voti. Votano tutti." : "Discutete prima di votare. Puoi cambiare voto finché manca qualcuno.");
        answers.push(result(`${count.voted === 1 ? "Ha votato" : "Hanno votato"} ${count.voted} su ${count.total}`));
      } else if (saved.length) notes.push(people.every(p => spent(p.id)) ? "Hai già protetto tutti: stanotte non puoi proteggere nessuno." : "In ombra c’è chi hai già protetto.");
      if (revenge) {
        if (!mine) notes.push("Scegli tra chi ti ha votato, oppure rinuncia.");
        answers.push(...(mine ? [result(mine.ids.length ? `Porti con te ${nameOf(mine.ids[0])}` : "Hai rinunciato")] : []));
        if (!mine) action = button(draft ? `Esce anche ${nameOf(draft)}` : "Rinuncia alla Vendetta", () => send({ ids: draft ? [draft] : [], saved: [] }), "primary", { "data-key": "confirm" });
      }
      if (role === "lupo") {
        const picks = team.map(p => pickOf(p.id, key));
        const chosen = picks.filter(pick => pick?.ids.length).length;
        const { ids: [victim, second], bite: bites } = packChoice(picks, team.length, moon);
        const told = pick => `${pick.bite ? "vuole mordere" : "ha scelto"} ${pick.ids.map(nameOf).join(" e ")}`;
        if (moon) grid = [omenThumb(turn.omen), grid];
        if (bite) {
          title = "";
          const mode = !!(biting ?? mine?.bite);
          grid = [omenThumb("morso"), biteSwitch(mode, value => {
            biting = value;
            if (mine?.ids.length) send({ ids: mine.ids, saved: [], bite: value }); else refreshGame();
          }), script(mode ? "Chi volete mordere?" : question), grid];
        }
        if (team.length > 1) {
          team.forEach((p, i) => { if (p.id !== me && picks[i]?.ids.length) notes.push(`${p.name} ${told(picks[i])}`); });
          answers.push(victim ? result(bites ? `Maggioranza raggiunta: mordete ${nameOf(victim)}` : `Maggioranza raggiunta: ${nameOf(victim)}${second ? ` e ${nameOf(second)}` : ""}`)
            : chosen === team.length ? result(`Non siete d’accordo${bite ? " su chi e come" : ""}: così nessuno viene divorato`, true)
              : result(`${chosen === 1 ? "Ha scelto" : "Hanno scelto"} ${chosen} su ${team.length}: serve la maggioranza`));
        } else if (victim) answers.push(result(`${bites ? "Mordi" : "Hai scelto"} ${nameOf(victim)}${second ? ` e ${nameOf(second)}` : ""}`));
        if (moon && victim && !second && picks.every(pick => pick?.ids[0] === victim)) notes.push(picks.some(pick => pick.ids[1])
          ? "Sulla seconda vittima dovete essere tutti d’accordo, altrimenti vale solo la prima."
          : "Siete tutti d’accordo sulla prima: ora potete sceglierne una seconda.");
      }
      if (role === "comandante" && mine?.ids.length) answers.push(result(`Proteggi ${mine.ids[0] === me ? "te stesso" : nameOf(mine.ids[0])}`));
      if (confirm && !mine) {
        const chosen = twice ? drafts : [draft].filter(Boolean), enough = chosen.length === (twice ? 2 : 1);
        action = button(twice ? "Scopri chi sono" : confirm, () => { if (enough) send({ ids: chosen, saved: [] }); }, "primary", { "data-key": "confirm" });
        action.disabled = !enough;
        if (twice) {
          title = "";
          grid = [omenThumb("doppia-visione"), script("Chi vuoi scoprire? Scegline due."), grid];
        }
      }
      if (mine && !answer && (role === "veggente" || role === "strega")) answers.push(result("Un momento, arriva la risposta…"));
      // La risposta prende il posto dei nomi: la carta si gira sul lupo, acceso o spento
      const reply = (yes, more = "") => {
        title = "";
        grid = null;
        scene = el("div", { class: "visions" }, vision(key, "", role, nameOf(mine.ids[0]), yes));
        if (more) notes.push(more);
      };
      if (mine && answer && role === "veggente") {
        if (!mine.ids[1] || !answer.other) reply(answer.outcome === "wolf");
        else {
          title = "";
          grid = null;
          scene = el("div", { class: "visions" }, [answer.outcome, answer.other].map((seen, i) => vision(key + i, i, role, nameOf(mine.ids[i]), seen === "wolf")));
        }
      }
      if (mine && role === "mitomane") answers.push(result("Un momento, ti stai trasformando…"));
      if (mine && answer && role === "strega") {
        const lost = dealtPlayers().filter(p => dead.includes(p.id));
        const back = mine.saved?.[0];
        if (answer.outcome === "no") reply(false, "Stanotte non salvi nessuno.");
        else if (answer.outcome === "used") reply(true, "Ti è già servito per salvare qualcuno: devi scoprirne uno diverso.");
        else if (answer.outcome === "none") reply(true, "Ma non c’è nessuno da riportare in vita.");
        else {
          reply(true);
          title = back ? "" : "Hai indovinato! Chi riporti in vita?";
          if (back) scene.append(seenCard(key + back, "-back", { from: "lupo", to: "strega", tone: "gold", name: nameOf(back), text: "torna in vita" }));
          grid = chips(lost, mine.saved || [], id => send({ ids: mine.ids, saved: mine.saved?.includes(id) ? [] : [id] }));
        }
      }
    }
    mount([
      el("div", { class: "stage-bar" }, el("p", { class: "eyebrow" }, `${day || revenge ? "Giorno" : "Notte"} ${turn.night}`),
        day && el("button", { type: "button", class: "chip danger-text", onclick: leaveRoom }, "Esci"),
        day && !closed && el("button", { type: "button", class: "chip", onclick: swapCardAndVote }, "La mia carta")),
      el("div", { class: "stage many turn" },
        scene || !day && !bite && !(twice && !mine) && el("div", { class: `role-art ${role === "comandante" && !closed && mine?.ids.length ? "guard" : ""}`, style: since("guard", key + mine?.ids[0]) }, el("img", { src: smallImg(role), alt: "" })),
        title && script(title),
        notes.map(text => el("p", { class: "note center" }, text)),
        grid,
        !day && !revenge && el("p", { class: "note center" }, locked || mine?.ids.length ? "Quando hai finito, chiudi gli occhi." : "Se preferisci, indica in silenzio: segnerà il narratore.")),
      answers,
      action && dock(action)
    ].flat());
  };
  refreshGame();
}

// Con il Morso il branco decide se cacciare come sempre o trasformare qualcuno
const biteSwitch = (biting, onpick) => el("div", { class: "chips two" }, [[false, "Divorare"], [true, "Mordere"]].map(([value, label]) => el("button", {
  type: "button", class: "chip", "data-key": `bite-${value}`, "aria-pressed": String(biting === value), onclick: () => onpick(value)
}, label)));

async function openHostSheet() {
  const night = momentNow() === "night";
  const choice = await openDialog("Partita", "Il cielo cambia sui telefoni di tutti.", [
    { label: night ? "Fai sorgere il sole" : "Fai scendere la notte", value: "moment", style: "primary" },
    { label: "Termina la partita", value: "end", style: "ghost danger-text" },
    { label: "Chiudi la stanza", value: "close", style: "ghost danger-text" }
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
const startPlaying = () => updateRoom({ phase: "play", moment: "night", turn: null }, { from: room.phase });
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
  setScene("dusk");
  mount(
    el("h1", { class: "title center" }, "Partita in corso"),
    el("p", { class: "lead center" }, "Riceverai un ruolo alla prossima partita."),
    button("Esci dalla stanza", leaveRoom, "ghost danger-text"));
}

// ---------------------------------------------------------------- NARRATORE
// Barra fissa in basso: indietro e azione principale sempre sotto il pollice
const manyPlayers = () => dealtPlayers().length > 4; // da qui i nomi vanno su tre colonne e il resto si compatta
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
  const list = el("ul", { class: `ready${manyPlayers() ? " many" : ""}` });
  const begin = before
    ? button("Inizia ora la partita", () => updateRoom({ phase: "reveal" }, { from: "ready" }))
    : button("Inizia la prima notte", startPlaying);
  const mark = async p => { // telefono scarico o chiuso: garantisce il narratore
    const [question, text] = before
      ? [`${p.name} è pronto a giocare?`, "Puoi confermarlo tu, se non riesce a farlo dal suo telefono."]
      : [`${p.name} ha visto la carta?`, "Puoi confermarlo tu, se non riesce a farlo dal suo telefono."];
    const round = room.round;
    if (await ask(question, text, "Conferma") && session && room.round === round) updateRoom({ [`${field}.${p.id}`]: round });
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
      el("button", { type: "button", class: "chip danger-text", onclick: leaveRoom }, isHost() ? "Chiudi" : "Esci")),
    title, lead, list, dock(begin));
  refreshGame();
}

function newNarrator() {
  return { round: room.round, night: 1, stage: "night", step: 0, dead: [], saved: {}, usedWolves: [], ...emptyNight(), history: [],
    omen: null, bitten: [], surprises: playsSurprises() ? drawSurprises(room.surprises) : null };
}
const emptyNight = () => ({ victim: [], bite: false, shielded: [], revived: [], checked: [] });

// Il presagio di questo turno: se non si può applicare resta in attesa e si riprova al turno dopo
const omenIs = id => narrator.omen === id;
const omenApplies = id => {
  const others = alivePlayers().filter(p => !isWolfNow(p.id));
  return id === "luna-di-sangue" ? others.length > 1
    : id !== "doppia-visione" || alivePlayers().length > 2 && holders("veggente").some(p => !isDead(p.id));
};
const COUNT_WORDS = ["zero", "un", "due", "tre", "quattro", "cinque", "sei", "sette", "otto", "nove", "dieci"];
// Cosa si annuncia: la Campana su chi è appena uscito, le Tracce su chi resta, senza i morti della notte e del voto
function omenNews() {
  if (omenIs("campana")) return narrator.votedOut ? `${nameOf(narrator.votedOut)} ${isWolfNow(narrator.votedOut) ? "era" : "non era"} un Lupo.` : "";
  if (!omenIs("tracce")) return "";
  const wolves = alivePlayers().filter(p => p.id !== narrator.votedOut && isWolfNow(p.id)).length;
  return `Nel villaggio ${wolves === 1 ? "resta" : "restano"} ${COUNT_WORDS[wolves] || wolves} ${wolves === 1 ? "Lupo" : "Lupi"}.`;
}
function nextOmen() {
  const { nights = [], deck = [], used = [] } = narrator.surprises || {};
  const due = nights.filter(night => night <= narrator.night).length > used.length;
  narrator.omen = due && deck.find(id => !used.includes(id) && omenApplies(id)) || null;
  narrator.showing = false;
  if (narrator.omen) narrator.surprises = { nights, deck, used: [...used, narrator.omen] };
}
// La carta di chi è stato morso si aggiorna un attimo dopo: per la vittoria vale già come lupo
const isWolfNow = id => room.assignments[id] === "lupo" || !!narrator.bitten?.some(x => x.id === id);
// All'alba: riesce su chiunque, tranne chi è protetto dal comandante. Si ricorda il ruolo perso, per poter tornare indietro
function resolveBite() {
  const id = narrator.victim[0];
  if (!omenIs("morso") || !narrator.bite || !id) return;
  const before = room.cards[id].bitten || { role: room.assignments[id], since: room.cards[id].since };
  const done = before.role !== "lupo" && !narrator.shielded.includes(id);
  narrator.biteResult = { key: turnKey("lupo"), id, done };
  if (done) narrator.bitten = [...(narrator.bitten || []), { id, night: narrator.night, before }];
}
// Le carte private seguono lo stato del narratore: tornando indietro la trasformazione si annulla da sola
function biteChanges() {
  if (!playsSurprises() || !room.cards) return [];
  const changes = [];
  Object.entries(room.cards).forEach(([id, card]) => {
    const bite = narrator.bitten?.find(x => x.id === id);
    if (bite && !card.bitten) changes.push({ path: ["roles", id], update: { role: "lupo", since: bite.night + 1, bitten: bite.before } });
    if (!bite && card.bitten) changes.push({ path: ["roles", id], update: { ...card.bitten, bitten: DELETE } });
    if (!card.omen) return;
    const last = narrator.biteResult;
    const state = last?.key === card.omen.key ? last.done ? "done" : "failed" : "open";
    if (state !== card.omen.state) changes.push({ path: ["roles", id], update: { omen: { key: card.omen.key, state } } });
  });
  return changes;
}

// Ogni passo si legge ad alta voce. `field` è la scelta da segnare.
// Prima notte: lupi, comandante, veggente, Mitomane. Dalla seconda: lupi, comandante, veggente, strega.
// Un ruolo eliminato si chiama lo stesso, con la schermata spenta: tornato in vita, torna attiva
function nightSteps() {
  const inGame = id => Object.values(room.dealt).includes(id);
  return [
    { say: "È notte. Il villaggio si addormenta: chiudete tutti gli occhi." },
    { role: "lupo", field: "victim", say: `Lupi, aprite gli occhi. Scegliete in silenzio la vostra vittima.`, close: "Lupi, chiudete gli occhi.", none: "Avanti senza vittima" },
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
const holders = roleId => dealtPlayers().filter(p => plays(p.id, roleId, narrator.night));
// Se il Mitomane ha già copiato qualcuno lo si riconosce dal ruolo ricevuto all'inizio
const mitomane = () => dealtPlayers().find(p => room.dealt[p.id] === "mitomane");

function nightOutcome() {
  const { victim, bite, shielded, revived } = narrator;
  const eaten = bite ? [] : victim.filter(id => !shielded.includes(id) && !revived.includes(id));
  const back = revived.filter(id => narrator.dead.includes(id));
  return { eaten, back };
}
// `out`: chi sta per uscire con il voto
function winnerNow(out) {
  const alive = alivePlayers().filter(p => p.id !== out);
  const wolves = alive.filter(p => isWolfNow(p.id)).length;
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

function chips(people, selected, onpick, blocked = () => false, votes = {}) {
  return el("div", { class: "chips" }, people.map(p => el("button", {
    type: "button", class: "chip", "data-key": `${p.id}-${onpick.name}`,
    "aria-pressed": String(selected.includes(p.id)), disabled: blocked(p.id), onclick: () => onpick(p.id)
  }, p.name, votes[p.id] && el("span", { class: "votes", "aria-label": `, voti: ${votes[p.id]}` }, String(votes[p.id])))));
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
  shareTurn();
  const steps = stage === "night" ? nightSteps().length : 0;
  mount([
    el("div", { class: "stage-bar" },
      el("p", { class: "eyebrow" }, `${stage === "night" ? "Notte" : stage === "dawn" ? "Alba" : "Giorno"} ${night}`),
      el("button", { type: "button", class: "chip", "data-key": "sounds", onclick: openSounds }, "Suoni"),
      el("button", { type: "button", class: "chip", "data-key": "roles", onclick: openRoles }, "Ruoli")),
    steps > 0 && el("div", { class: "progress", role: "img", "aria-label": `Passo ${narrator.step + 1} di ${steps}` },
      Array.from({ length: steps }, (_, i) => el("i", { class: i <= narrator.step ? "on" : "" }))),
    el("div", { class: `stage${screen.off ? " off" : ""}${manyPlayers() ? " many" : ""}`, "data-moment": `${stage}${night}-${narrator.step}${narrator.seen ? "b" : ""}` }, screen.body),
    screen.answers, // il responso sta sopra i pulsanti, non sopra i nomi
    dock(screen.action, narrator.history.length > 0 && goBack)
  ].flat());
  // L'ingresso animato vale solo quando si cambia passo, non a ogni scelta
  const moment = `${room.round}/${stage}${night}-${narrator.step}${narrator.seen ? "b" : ""}`;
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

// Ai telefoni si dice solo quale ruolo è chiamato, chi è fuori gioco e quanti voti ha ognuno.
// Il resto va in privato sulla carta di chi ne ha bisogno (privateChanges)
const turnKey = roleId => `${room.round}-${narrator.night}-${roleId}`;
const voteKey = () => turnKey("voto") + (narrator.ballot ? `-${narrator.ballot + 1}` : ""); // dopo una parità i voti ripartono da zero
function currentTurn() {
  const steps = nightSteps();
  const step = narrator.stage === "night" && steps[Math.min(narrator.step, steps.length - 1)];
  const { night, dead, omen, vengeance } = narrator;
  const plain = { night, dead, only: [], out: null, closed: false, count: null };
  if (toAnnounce()) return { ...plain, key: turnKey("presagio"), role: "presagio", omen, news: omenNews() };
  if (narrator.stage === "day" && vengeance && !winnerNow()) return { ...plain, key: turnKey("vendetta"), role: "vendetta", omen, out: narrator.votedOut, only: vengeance.known || [], closed: narrator.manual === turnKey("vendetta") };
  const role = step ? step.role
    : narrator.stage === "day" && !winnerNow() && "voto";
  const out = narrator.verdict ? narrator.votedOut : null; // esito del voto
  const key = role === "voto" ? voteKey() : role && turnKey(role);
  // A votazione chiusa il conteggio è quello che ha deciso, anche se intanto arriva un altro voto
  const votes = role === "voto" && (narrator.verdict && narrator.count || countVotes(key, narrator.dead, narrator.runoff));
  return role ? { key, role, night: narrator.night, dead: narrator.dead, out, only: role === "voto" && narrator.runoff || [], closed: narrator.manual === key, count: votes || null,
    ...(role === "lupo" && omenIs("luna-di-sangue") && { omen }) } : null; // il Morso non si dice a tutti
}
// Vendetta, Campana e Tracce si annunciano tra il voto e la notte
const toAnnounce = () => narrator.stage === "day" && narrator.showing && !winnerNow();
const turnText = turn => turn ? JSON.stringify([turn.key, turn.closed, turn.out, turn.dead, turn.only, turn.news, turn.count && [Object.entries(turn.count.votes).sort(), turn.count.voted, turn.count.total]]) : "";
// Cosa scrivere sulle singole carte: ai lupi i compagni, al comandante chi ha già protetto, a veggente e strega la risposta
function privateChanges(turn) {
  if (!turn || ["voto", "presagio", "vendetta"].includes(turn.role) || !room.cards) return [];
  const changes = [];
  const put = (id, field, value) => {
    if (JSON.stringify(room.cards[id]?.[field] ?? null) !== JSON.stringify(value)) changes.push({ path: ["roles", id], update: { [field]: value } });
  };
  const awake = turn.role === "mitomane" ? [] : holders(turn.role).filter(p => !isDead(p.id));
  const team = turn.role === "lupo" && holders("lupo").map(p => p.id).sort();
  awake.forEach(({ id }) => {
    if (team) put(id, "pack", team);
    if (team && omenIs("morso") && room.cards[id]?.omen?.key !== turn.key) put(id, "omen", { key: turn.key, state: "open" });
    if (turn.role === "comandante") put(id, "saved", savedBy(id));
    if (turn.role === "veggente" && omenIs("doppia-visione") && room.cards[id]?.omen?.key !== turn.key) put(id, "omen", { key: turn.key, state: "open" });
    const [target, other] = pickOf(id, turn.key)?.ids || [];
    if (!target || turn.closed) return;
    const seen = x => room.assignments[x] === "lupo" ? "wolf" : "no", wolf = seen(target) === "wolf";
    if (turn.role === "veggente") put(id, "answer", { key: turn.key, outcome: seen(target), ...(other && { other: seen(other) }) });
    if (turn.role === "strega") put(id, "answer", { key: turn.key, outcome: !wolf ? "no" : usedWolves().includes(target) ? "used" : narrator.dead.length ? "save" : "none" });
  });
  return changes;
}
let sharingTurn = false;
function pendingTurn() {
  const turn = currentTurn();
  const also = [...privateChanges(turn), ...biteChanges()];
  // La chiamata si apre vuota una volta sola: tornando indietro si ritrovano le scelte già fatte
  if (turn && turn.role !== "presagio" && room.calls?.[turn.role]?.key !== turn.key) also.push({ path: ["calls", turn.role], set: { key: turn.key, picks: {}, expiresAt: expiry() } });
  const same = turnText(turn) === turnText(room.turn);
  return { also, changes: same ? {} : { turn }, text: same && !also.length ? "" : turnText(turn) + JSON.stringify(also.map(x => [x.path, x.update])) };
}
async function shareTurn() {
  if (sharingTurn) return;
  let sent = "";
  sharingTurn = true;
  // Si riscrive solo se intanto è cambiato qualcosa, mai due volte la stessa cosa
  while (session && room.phase === "play" && narrator && isNarrator()) {
    const { also, changes, text } = pendingTurn();
    if (!text || text === sent) break;
    sent = text;
    if (!await updateRoom(changes, { also })) break;
  }
  sharingTurn = false;
}

// Le scelte arrivate dai telefoni compilano lo schermo del narratore, finché non segna lui a mano
function hearPhones(step, awake) {
  const key = turnKey(step.role);
  const picks = awake.map(p => pickOf(p.id, key));
  if (narrator.manual === key || !picks.some(Boolean)) return "";
  const heard = key + JSON.stringify(picks.map(pick => pick && [pick.ids, pick.saved || [], !!pick.bite]));
  const all = field => [...new Set(picks.flatMap(pick => pick?.[field] || []))];
  const alive = id => alivePlayers().some(p => p.id === id);
  const fresh = narrator.heard !== heard;
  if (fresh) {
    narrator.heard = heard;
    if (step.role === "lupo") {
      const choice = packChoice(picks, awake.length, omenIs("luna-di-sangue"));
      narrator.victim = choice.ids.filter(alive);
      narrator.bite = choice.bite && omenIs("morso");
    }
    else if (step.field) narrator[step.field] = all("ids").filter(alive);
    if (step.witch) narrator.revived = all("saved").filter(isDead).slice(0, freshWolves().length);
    storeNarrator();
  }
  if (step.role !== "lupo") return "Scelta arrivata dal telefono. Puoi cambiarla tu.";
  const { voted } = wolfVotes(awake), [victim, second] = narrator.victim, { bite } = narrator;
  const votesFor = packChoice(picks, awake.length).n;
  // Quando i lupi hanno finito il narratore vede l'esito; può sempre toccare un altro nome
  if (victim || voted === awake.length) return el("div", { class: "fates tally", role: "status", style: since("tally", heard + victim) },
    fate(bite ? "morso" : "lupo", !victim ? "I lupi non sono d’accordo" : bite ? "I lupi vogliono mordere" : "I lupi hanno scelto", narrator.victim,
      victim ? "" : "split", victim ? `${votesFor} ${votesFor === 1 ? "voto" : "voti"} su ${awake.length}${second ? ", tutti d’accordo su entrambe" : ""}` : "Non c’è la maggioranza. Se serve, segna tu la vittima."));
  const votes = awake.map((p, i) => picks[i]?.ids.length ? `${p.name} → ${picks[i].bite ? "morso a " : ""}${nameOf(picks[i].ids[0])}` : `${p.name} non ha scelto`).join(", ");
  return `Dai telefoni: ${votes}. Se gli altri indicano in silenzio, segna tu la vittima.`;
}
function wolfVotes(awake) {
  const votes = {};
  let voted = 0;
  awake.forEach(p => pickOf(p.id, turnKey("lupo"))?.ids.slice(0, 1).forEach(id => { voted++; votes[id] = (votes[id] || 0) + 1; }));
  return { votes, voted };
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
    // Con più comandanti ognuno risponde della propria scelta; quella segnata a mano vale per tutti
    if (step.role === "comandante") narrator.saved = Object.fromEntries(roleHolders.map(({ id }) => {
      const own = narrator.manual === turnKey("comandante") ? null : pickOf(id, turnKey("comandante"))?.ids;
      return [id, isDead(id) ? savedBy(id) : [...new Set([...savedBy(id), ...narrator.shielded.filter(x => !own || own.includes(x))])]];
    }));
    narrator.seen = false;
    narrator.checked = []; // la scoperta del veggente non deve comparire alla strega
    if (last) { resolveBite(); narrator.stage = "dawn"; narrator.step = 0; } else narrator.step++;
  });
  const nextLabel = last ? "Sveglia il villaggio" : "Avanti";
  if (!step.role) {
    return {
      scene: "night",
      body: [script(step.say)],
      action: button(nextLabel, next, "primary", { "data-key": "next" })
    };
  }

  const roleHolders = step.role === "mitomane" ? [mitomane()].filter(Boolean) : holders(step.role);
  const awake = roleHolders.filter(p => !isDead(p.id));
  // Doppia Visione: prima si indicano due persone, poi una schermata mostra le risposte alla Veggente
  const twice = step.role === "veggente" && omenIs("doppia-visione") && awake.length > 0;
  if (twice && narrator.seen) return {
    scene: "night",
    body: [
      el("div", { class: "visions" }, narrator.checked.map((id, i) => vision(turnKey("veggente") + id, i, "veggente", nameOf(id), room.assignments[id] === "lupo"))),
      el("p", { class: "script-close" }, step.close)
    ],
    action: button(nextLabel, next, "primary", { "data-key": "next" })
  };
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
  const answers = [];
  let chosen = false;
  const byHand = () => { narrator.manual = turnKey(step.role); }; // da qui in poi i telefoni non cambiano più questa scelta
  const heard = hearPhones(step, awake);
  if (heard) parts.push(typeof heard === "string" ? el("p", { class: "note center phones", role: "status" }, heard) : heard);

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
      const card = { role: roleOfFace(face), since: 2, face: roleOfFace(face) === "contadino" ? face : DELETE };
      if (!await updateRoom({}, { also: [{ path: ["roles", me], update: card }] }) && narrator) {
        narrator.copied = before;
        storeNarrator();
        renderNarrator();
      }
    };
    // Dal telefono il Mitomane indica una persona: qui diventa il ruolo di quella persona
    const wanted = pickOf(me, turnKey("mitomane"))?.ids[0];
    const target = wanted && dealtPlayers().find(p => p.id === wanted);
    if (target && !narrator.copied && narrator.manual !== turnKey("mitomane") && narrator.tried !== wanted) {
      narrator.tried = wanted;
      setTimeout(() => { if (session && narrator?.tried === wanted && !narrator.copied) copyRole(faceOf(room.dealt[wanted], target)); });
    }
    chosen = !!narrator.copied;
    if (chosen) parts.push(result(`${nameOf(me)} ora è: ${FACES[narrator.copied]}`),
      el("p", { class: "note center" }, "Non dirlo a voce: lo legge sul suo telefono. Giocherà con questo ruolo dal prossimo turno."));
    else parts.push(el("p", { class: "note center" }, "Tocca il ruolo della persona indicata. Se non lo ricordi, apri «Ruoli» in alto."));
    // Tutti i ruoli, ma si può scegliere solo tra quelli distribuiti in questa partita
    const inPlay = new Set(dealtPlayers().filter(p => p.id !== me).map(p => faceOf(room.dealt[p.id], p)));
    parts.push(el("div", { class: "masks" }, Object.entries(FACES).map(([face, label]) => el("button", {
      type: "button", class: "mask-pick", "data-key": `${face}-copy`, "aria-pressed": String(narrator.copied === face),
      "aria-label": inPlay.has(face) ? label : `${label}, non in questa partita`, disabled: !inPlay.has(face), onclick: () => { byHand(); copyRole(face); }
    }, el("span", { class: "art" }, el("img", { src: smallImg(face), alt: "", width: 540, height: 540 }))))));
  } else if (awake.length) {
    const pack = step.role === "lupo", moon = pack && omenIs("luna-di-sangue"), bite = pack && omenIs("morso");
    const max = moon ? 2 : pack ? 1 : awake.length * (twice ? 2 : 1);
    if (moon) parts.push(omenThumb("luna-di-sangue", { showing: true }));
    if (twice) parts.push(omenThumb("doppia-visione", { showing: true }));
    if (bite) parts.push(omenThumb("morso", { showing: true }),
      biteSwitch(narrator.bite, value => { byHand(); narrator.bite = value; storeNarrator(); renderNarrator(); }));
    const pick = id => {
      byHand();
      if (step.witch) narrator.revived = []; // cambiando persona indicata si rifà anche la scelta di chi salvare
      toggleIn(step.field, id, max);
      if (step.witch) $("page").scrollTo({ top: $("page").scrollHeight, behavior: "smooth" });
    };
    // Il comandante può proteggere ogni persona una volta sola
    const blocked = step.role === "comandante" ? id => awake.every(p => savedBy(p.id).includes(id)) : undefined;
    chosen = narrator[step.field].length > 0;
    parts.push(chips(alivePlayers(), narrator[step.field], pick, blocked, heard && step.role === "lupo" ? wolfVotes(awake).votes : {}));
    if (blocked && alivePlayers().some(p => blocked(p.id))) parts.push(el("p", { class: "note center" }, "In ombra c’è chi è già stato protetto."));
    if (step.field === "checked" && !twice) {
      narrator.checked.forEach(id => {
        const wolf = room.assignments[id] === "lupo";
        // Chi ha scelto dal telefono ci legge già la risposta: il cenno serve solo a chi ha indicato
        answers.push(result(`${nameOf(id)} ${wolf ? "è" : "non è"} un lupo: ${heard ? "la risposta è sul suo telefono" : `fai ${wolf ? "sì" : "no"} con la testa`}`, wolf));
      });
    }
    if (step.witch) parts.push(...witchRevive(byHand));
  }

  if (twice) return {
    scene: "night",
    body: parts,
    action: button("Scopri chi sono", () => advance(() => { narrator.seen = true; }), "primary", { "data-key": "next", disabled: narrator.checked.length < 2 })
  };
  parts.push(el("p", { class: "script-close" }, step.close));
  return {
    scene: "night",
    off: !awake.length,
    body: parts,
    answers,
    action: button(chosen || !step.none || !awake.length ? nextLabel : step.none, next, "primary", { "data-key": "next" })
  };
}

const savedBy = id => narrator.saved?.[id] || [];
const usedWolves = () => narrator.usedWolves || [];
const freshWolves = () => narrator.checked.filter(id => room.assignments[id] === "lupo" && !usedWolves().includes(id));

// Per ogni lupo diverso che scopre la strega salva una persona, scelta tra i morti dei turni precedenti
function witchRevive(byHand) {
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
    chips(candidates, narrator.revived, id => { byHand(); toggleIn("revived", id, found); })
  ];
}

// Lo schermo si ridisegna a ogni novità: l'animazione prosegue da dov'era e riparte solo se cambia l'esito
const played = {};
function since(place, id = "") {
  if (played[place]?.id !== id) played[place] = { id, at: Date.now() };
  return `--since:${played[place].at - Date.now()}ms`;
}
const result = (text, alert) => el("p", { class: `result ${alert ? "alert" : ""}`, role: "status", style: since(`result ${text}`) }, text);

// L'esito sul telefono di chi ha scelto: la sua carta si gira e mostra la risposta
const outcome = (id, { from, to, tone, over, word, text, mask }) => el("div", { class: `outcome ${tone}`, role: "status", style: since("outcome", id) },
  el("div", { class: "outcome-card" }, el("div", { class: "outcome-flip" },
    el("img", { src: smallImg(from), alt: "" }),
    el("span", { class: "art" }, el("img", { src: smallImg(to), alt: "" }), mask && el("img", { class: "mask", src: "img/maschera.webp", alt: "" })))),
  over && el("p", { class: "lead" }, over),
  el("p", { class: "title huge" }, word),
  text && el("p", { class: "lead" }, text));

// Le risposte a Veggente e Strega: una card per persona, accesa di rosso se è un lupo
const seenCard = (id, slot, { from, to, tone, name, text, word }) => el("div", { class: `outcome vision ${tone}`, role: "status", style: since(`outcome${slot}`, id) },
  el("div", { class: "outcome-card" }, el("div", { class: "outcome-flip" },
    el("img", { src: smallImg(from), alt: "" }),
    el("span", { class: "art" }, el("img", { src: smallImg(to), alt: "" })))),
  el("div", { class: "vision-name" }, el("strong", {}, name), el("span", {}, text)),
  word && el("p", { class: "title" }, word));
const vision = (id, slot, from, name, yes) => seenCard(id, slot, { from, to: "lupo", tone: yes ? "yes" : "no", name, text: yes ? "è un lupo" : "non è un lupo", word: yes ? "Sì" : "No" });

const fate = (roleId, text, ids, style = "", more = "") => el("div", { class: `fate ${style}` },
  el("img", { src: smallImg(roleId), alt: "", width: 540, height: 540 }),
  el("div", {}, el("p", {}, text), el("p", { class: "title" }, ids.length ? ids.map(nameOf).join(", ") : "Nessuno"), more && el("p", { class: "more" }, more)));

// Com'è andato il Morso: lo sa solo chi conduce
const onlyYou = ({ id, done }) => el("div", { class: "only-you" },
  el("p", { class: "eyebrow" }, "Solo per te"),
  el("p", { class: "outcome-line" }, ...(done ? [el("strong", {}, nameOf(id)), " ora è un Lupo"] : ["Il Morso è fallito su ", el("strong", {}, nameOf(id))])),
  el("p", { class: "note" }, done ? "Fai riguardare la carta a tutti, così nessuno capisce chi è cambiato."
    : narrator.shielded.includes(id) ? "Perché il Comandante ha protetto proprio questa persona." : "Perché era già un Lupo."));

function dawnScreen() {
  const { eaten, back } = nightOutcome();
  return {
    scene: "dawn",
    body: [
      // Si dice a ogni alba dal secondo turno: così nessuno capisce se qualcuno è stato morso
      script("Si fa giorno. Villaggio, apri gli occhi.", playsSurprises() && narrator.night > 1 && "Prima di parlare, riguardate tutti in segreto la vostra carta."),
      // Un morto e un ritorno in vita hanno lo stesso peso: due riquadri, ognuno con la sua carta
      back.length > 0
        ? el("div", { class: "fates" },
          fate("lupo", eaten.length ? "I lupi hanno divorato" : "I lupi non hanno divorato", eaten),
          fate("strega", `Grazie alla strega ${back.length > 1 ? "tornano" : "torna"} in vita`, back, "back"))
        : el("div", { class: "news" },
          el("p", {}, eaten.length ? "Questa notte i lupi hanno divorato" : "Questa notte i lupi non hanno divorato"),
          el("p", { class: `title huge${eaten.length > 1 ? " two" : ""}` }, eaten.length ? eaten.map(nameOf).join(", ") : "Nessuno")),
      omenIs("morso") && narrator.biteResult?.key === turnKey("lupo") && onlyYou(narrator.biteResult)
    ],
    action: button("Passa alla discussione", () => advance(() => {
      narrator.dead = [...new Set([...narrator.dead, ...eaten])].filter(id => !back.includes(id));
      Object.assign(narrator, emptyNight(), { stage: "day" });
    }), "primary", { "data-key": "next" })
  };
}

// Tra il voto e la notte: la carta compare su tutti i telefoni, qui c'è anche cosa dire
function omenScreen(next) {
  const { id, label } = surpriseOf(narrator.omen);
  const news = omenIs("vendetta") ? `${nameOf(narrator.votedOut)} può portare con sé una delle persone che hanno votato il suo nome.` : omenNews();
  return {
    scene: "day",
    body: [
      el("p", { class: "eyebrow center omen-only" }, "Un presagio"),
      el("h1", { class: "title huge center" }, label),
      surpriseCard(id)
    ],
    answers: [result(`Annuncia: ${news}`)],
    action: button("Avanti", next, "primary", { "data-key": "next" })
  };
}

// Vendetta: chi esce sceglie tra chi lo ha votato, prima che si controlli la vittoria
function vengeanceScreen(goOn) {
  const out = narrator.votedOut, key = turnKey("vendetta");
  const { known = [], taken } = narrator.vengeance;
  const others = alivePlayers().filter(p => p.id !== out);
  // La scelta confermata sul telefono di chi esce manda avanti la partita. Tornando indietro decide il narratore
  const chosen = () => narrator.manual !== key && pickOf(out, key);
  if (chosen()) setTimeout(() => {
    if (!session || !narrator?.vengeance || narrator.votedOut !== out || turnKey("vendetta") !== key || !chosen()) return;
    narrator.vengeance.taken = chosen().ids.find(id => known.includes(id)) || null;
    narrator.manual = key;
    goOn();
  });
  const take = id => {
    narrator.manual = key; // da qui decide il narratore
    narrator.vengeance.taken = taken === id ? null : id;
    storeNarrator();
    renderNarrator();
  };
  return {
    scene: "day",
    body: [
      el("div", { class: "brief" },
        el("h2", {}, `Chi porta con sé ${nameOf(out)}?`),
        el("p", { class: "note" }, "Può eliminare una delle persone che hanno votato il suo nome, oppure rinunciare.")),
      chips(others, [taken], take)
    ],
    action: button(taken ? `Esce anche ${nameOf(taken)}` : "Rinuncia alla Vendetta", goOn, "primary", { "data-key": "next" })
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
  const key = voteKey();
  const runoff = narrator.runoff;
  const count = narrator.verdict && narrator.count || countVotes(key, narrator.dead, runoff);
  const goOn = () => advance(() => {
    // Se il voto chiude la partita, le Tracce non servono più
    if (omenIs("tracce") && !winnerNow(narrator.votedOut)) { narrator.showing = true; return; }
    if ((omenIs("vendetta") || omenIs("campana")) && !narrator.vengeance) {
      narrator.showing = true;
      if (omenIs("campana")) return;
      // Se si è votato dal telefono, chi esce sceglie lì tra chi lo ha votato. Se si è votato a voce sceglie il narratore, tra tutti
      const known = alivePlayers().map(p => p.id).filter(id => id !== narrator.votedOut && pickOf(id, key)?.ids[0] === narrator.votedOut);
      const before = pickOf(narrator.votedOut, turnKey("vendetta")); // aveva già scelto e il narratore è tornato indietro
      if (before || !known.length) narrator.manual = turnKey("vendetta");
      narrator.vengeance = { known, taken: before && before.ids.find(id => known.includes(id)) || null };
      return;
    }
    endDay();
  });
  const endDay = () => {
    narrator.dead = [...narrator.dead, narrator.votedOut, narrator.vengeance?.taken].filter(Boolean);
    narrator.vengeance = null;
    narrator.votedOut = null;
    narrator.verdict = false;
    narrator.runoff = null;
    narrator.ballot = 0;
    if (winnerNow()) return;
    narrator.night++;
    nextOmen();
    narrator.stage = "night";
    narrator.step = 0;
    if (narrator.ambience) Sounds.startAmbience();
  };
  if (toAnnounce()) return omenScreen(() => advance(() => {
    narrator.showing = false;
    if (!omenIs("vendetta")) endDay(); // la Vendetta prosegue con la scelta di chi è uscito
  }));
  if (narrator.vengeance) return vengeanceScreen(goOn);
  if (narrator.verdict) {
    return {
      scene: "day",
      body: [
        script("Il villaggio ha deciso."),
        el("div", { class: "news" },
          el("p", {}, "Esce dal villaggio"),
          el("p", { class: "title huge" }, nameOf(narrator.votedOut)),
          el("p", {}, verdictText(count)))
      ],
      action: button("Avanti", goOn, "primary", { "data-key": "next" })
    };
  }
  // Hanno votato tutti dal telefono: la votazione si chiude da sola. Tornando indietro decide il narratore
  const complete = () => {
    const now = countVotes(key, narrator.dead, runoff);
    return narrator.manual !== key && now.total > 0 && now.voted === now.total && now;
  };
  if (complete()) setTimeout(() => {
    if (!session || narrator?.stage !== "day" || narrator.verdict || voteKey() !== key) return;
    const final = complete();
    if (!final) return;
    narrator.manual = key;
    narrator.votedOut = final.out;
    narrator.count = final;
    // In parità si vota ancora, tra chi ha pareggiato, finché esce qualcuno
    advance(() => {
      if (final.first.length < 2) { narrator.verdict = true; return; }
      narrator.runoff = final.first;
      narrator.ballot = (narrator.ballot || 0) + 1;
    });
  });
  const votedOut = id => {
    narrator.manual = key; // da qui decide il narratore
    narrator.votedOut = narrator.votedOut === id ? null : id;
    storeNarrator();
    renderNarrator();
  };
  return {
    scene: "day",
    body: [
      script(runoff ? "Parità! Si vota di nuovo, solo tra chi ha preso più voti." : "Discutete, accusatevi, difendetevi. Poi votate."),
      el("p", { class: "note center" }, narrator.ballot > 1 ? "Ancora parità. Se non si sblocca, decidete a voce e tocca il nome." : "Chi esce dal villaggio?"),
      count.voted > 0 && el("p", { class: "note center phones", role: "status" }, `Dai telefoni: ${count.voted === 1 ? "ha votato" : "hanno votato"} ${count.voted} su ${count.total}.`),
      chips(alivePlayers().filter(p => !runoff || runoff.includes(p.id)), [narrator.votedOut], votedOut, undefined, count.votes)
    ],
    action: button(narrator.votedOut ? `Esce ${nameOf(narrator.votedOut)}` : "Scegli chi esce", goOn, "primary", { "data-key": "next", disabled: !narrator.votedOut })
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
    el("span", { class: "person-name" }, p.name, el("small", {}, labelOf(room.assignments[p.id], p) + (wasMitomane(p.id) ? ", era il Mitomane" : "") + (room.cards?.[p.id]?.bitten ? ", trasformato dal Morso" : ""))),
    el("button", {
      type: "button", class: "chip", "aria-label": `${p.name}: ${isDead(p.id) ? "fuori gioco" : "in gioco"}. Cambia stato`,
      onclick: () => { toggleIn("dead", p.id, Infinity); fill(); }
    }, isDead(p.id) ? "Fuori" : "Vivo"))));
  fill();
  const choice = await openDialog("Ruoli segreti", "Tocca lo stato per correggerlo a mano.", [
    { label: "Torna alla partita", value: null, style: "primary" },
    { label: "Leggi le regole", value: "rules", style: "outline" },
    { label: "Termina la partita", value: "end", style: "ghost danger-text" }
  ], list);
  if (choice === "rules") showView("rules");
  if (choice === "end" && await ask("Terminare la partita?", "Sul telefono di tutti comparirà il finale.", "Termina la partita", "danger") && session) {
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
// A partita finita le regole aprono le carte a tutti: qui basta dire chi ha vinto e chi era fuori gioco
const finish = (winner, dead) => updateRoom({ phase: "end", result: { winner, dead } }, { from: "play" });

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
    el("ul", { class: `finale${list.length > 6 ? " many" : ""}` }, list.map((p, i) => el("li", { class: p.dead ? "dead" : "", style: `--i:${i}` },
      cardArt(p.dealt, p), // la carta ricevuta all'inizio: il Mitomane torna Mitomane
      el("strong", {}, p.name),
      el("small", {}, [p.dealt !== p.role && `Trasformato in ${labelOf(p.role, p)}`, p.dead && "Fuori gioco"].filter(Boolean).join(" · "))))),
    isHost() ? button("Rigioca con lo stesso gruppo", () => updateRoom({
      phase: "lobby", expiresAt: expiry(), inGame: DELETE, result: DELETE, moment: DELETE, turn: DELETE
    }, { from: "end" })) : el("p", { class: "note center" }, "L’host può far partire subito un’altra partita."),
    button(isHost() ? "Chiudi la stanza" : "Esci dalla stanza", leaveRoom, "ghost danger-text")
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
  "luna-di-sangue": { rules: [
    ["Quando si svegliano i lupi,", "la vedono solo loro e il narratore: il branco può colpire due volte."],
    ["La prima vittima", "si sceglie a maggioranza, come sempre."],
    ["Una seconda,", "solo se tutti i lupi in gioco sono d’accordo su entrambe. Altrimenti vale la prima."],
    ["Il comandante", "può salvare chi ha protetto."]
  ] },
  "doppia-visione": { rules: [
    ["Quando si sveglia la Veggente,", "la vedono solo lei e il narratore."],
    ["Per quella notte", "scopre due persone invece di una."],
    ["La risposta", "è la solita, una per ciascuno: è un lupo oppure no."],
    ["Esce solo", "se la Veggente è ancora in gioco."]
  ] },
  campana: { rules: [
    ["Dopo il voto, prima della notte,", "la vedono tutti."],
    ["Il narratore annuncia", "se quella persona era un Lupo oppure no. Il ruolo preciso resta segreto."]
  ] },
  tracce: { rules: [
    ["Dopo il voto, prima della notte,", "la vedono tutti."],
    ["Il narratore annuncia", "quanti Lupi sono ancora in gioco, contando anche i morti della notte e del voto."],
    ["Si dice solo il numero:", "mai chi sono."]
  ] },
  morso: { rules: [
    ["Quando si svegliano i lupi,", "la vedono solo loro e il narratore. Per quella notte possono mordere invece di divorare."],
    ["Chi viene morso", "perde il suo ruolo, anche se è la Veggente, e diventa Lupo. Lo legge in segreto sulla sua carta e caccia dalla notte dopo."],
    ["Fallisce solo", "se il Comandante ha protetto proprio quella persona."]
  ] },
  vendetta: { rules: [
    ["Dopo il voto, prima della notte,", "la vedono tutti."],
    ["Chi è stato eliminato", "può portare con sé una persona tra quelle che lo hanno votato, oppure rinunciare."],
    ["Chi ha vinto", "si controlla solo dopo la sua scelta."]
  ] },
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
    ["Ogni persona,", "anche se stesso, può proteggerla una volta sola in tutta la partita."]
  ] },
  veggente: { rules: [
    ["Ogni notte", "indica una persona di cui vuole sapere la verità."],
    ["Legge la risposta sul telefono,", "oppure il narratore fa sì o no con la testa."],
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

const ruleCards = list => list.map(role => {
  const title = ROLE_RULES[role.id].title || role.label;
  return el("button", { type: "button", class: "rule-card", "aria-label": `${title}: gira la carta`, onclick: e => openRoleCard(role.id, title, e.currentTarget) },
    el("img", { src: smallImg(role.id), alt: "", width: 540, height: 540, loading: "lazy" }));
});
$("rulesRoles").replaceChildren(...ruleCards(ROLES));
$("rulesSurprises").replaceChildren(...ruleCards(SURPRISES));

// Porta la carta grande esattamente sopra quella piccola
function placeOnThumb(card) {
  if (!zoomFrom.isConnected) zoomFrom = document.querySelector(".show-omen img") || zoomFrom; // la schermata sotto si è aggiornata
  const small = zoomFrom.getBoundingClientRect();
  const big = { w: card.offsetWidth, x: card.offsetLeft + card.offsetWidth / 2, y: card.offsetTop + card.offsetHeight / 2 };
  card.style.transform = `translate(${small.left + small.width / 2 - big.x}px, ${small.top + small.height / 2 - big.y}px) scale(${small.width / big.w})`;
}

function openRoleCard(id, title, thumb) {
  openZoom(thumb, el("button", { type: "button", class: "zoom-card", "aria-label": "Rimetti a posto la carta" },
    el("span", { class: "zoom-inner" },
      el("span", { class: "face", style: `background: url(${smallImg(id)}) 0 0 / 100% 100%` }, el("img", { src: cardImg(id), alt: "" })),
      el("span", { class: "face zoom-back" },
        el("strong", { class: "zoom-title" }, title),
        ROLE_RULES[id].rules.map(([lead, text]) => el("span", {}, el("b", {}, lead), ` ${text}`))))));
}

function openZoom(thumb, card, ...texts) {
  if (zoom.open) return;
  zoomFrom = thumb;
  zoom.replaceChildren(card, ...texts);
  zoom.classList.remove("on");
  zoom.classList.toggle("full", texts.length > 0);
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
  card.classList.remove("turned");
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
zoom.addEventListener("click", closeRoleCard);

// ---------------------------------------------------------------- AVVIO
// Il permesso per il movimento si chiede entrando in una stanza, non mentre si guarda la carta
document.addEventListener("click", e => {
  if (session || e.target.closest?.("form .btn.primary")) Tilt.enable();
});
document.querySelectorAll(".motion-note").forEach(note => note.classList.toggle("hidden", !Tilt.asksPermission));
rememberName(load(NAME_KEY));
// Con la tastiera aperta il foglio sale, così il campo resta visibile
// L'iPhone sposta anche la pagina: si misura la parte che si vede davvero, così il foglio non esce mai in alto
["resize", "scroll"].forEach(type => window.visualViewport?.addEventListener(type, () => {
  const { height, offsetTop, scale } = visualViewport, root = document.documentElement.style;
  if (scale > 1.01) return; // pagina ingrandita con le dita, non tastiera
  const keyboard = Math.max(0, innerHeight - height - offsetTop);
  root.setProperty("--keyboard", `${keyboard}px`);
  root.setProperty("--visible", `${height}px`);
  if (!keyboard) window.scrollTo(0, 0); // chiusa la tastiera la pagina torna al suo posto
}));
const invited = slug(new URLSearchParams(location.search).get("stanza") || "");
const invitedCode = /^#[A-Za-z0-9]{6}$/.test(location.hash) ? location.hash.slice(1).toUpperCase() : "";
const resuming = session?.roomId && session?.playerId && (!invited || invited === session.roomId) ? session : null;
session = null;
const welcome = () => {
  syncNav();
  if (invited) showInvite(invited, invitedCode);
};
if (!resuming) welcome();
else {
  session = resuming;
  if (invited) heldInvite = [invited, invitedCode];
  syncNav();
  // Si rientra solo con la propria identità: un id copiato da un altro telefono non basta
  authReady.then(user => {
    if (user?.uid === resuming.playerId) return listen();
    session = null;
    heldInvite = null;
    // Chi ha creato la partita la ritrova appena accede di nuovo
    if (resuming.account || resuming.playerId === closedAccount) {
      waitingGame = { ...resuming, account: true };
      return syncNav();
    }
    save(SESSION_KEY, null);
    welcome();
  });
}
// Stesso link con un codice nuovo aperto nella stessa scheda: il browser non ricarica da solo la pagina
window.addEventListener("hashchange", () => { if (new URLSearchParams(location.search).get("stanza")) location.reload(); });
showView("home");
