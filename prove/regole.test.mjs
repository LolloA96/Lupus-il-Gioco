// Prove delle regole di accesso, con l'emulatore: npm test
import { readFileSync } from "node:fs";
import { test, before, after, beforeEach } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, writeBatch, runTransaction, serverTimestamp, deleteField, Timestamp } from "firebase/firestore";

const rules = readFileSync(process.env.RULES || new URL("../firestore.rules", import.meta.url), "utf8")
  .replace(/me\(\) in \['[^\]]*'\]/, "me() in ['a', 'b', 'c', 'd', 'h', 'z']"); // nelle prove gli account che creano sono questi
let env;
before(async () => { env = await initializeTestEnvironment({ projectId: "demo-lupus-regole", firestore: { host: "127.0.0.1", port: 8181, rules } }); });
after(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const as = uid => env.authenticatedContext(uid, { firebase: { sign_in_provider: "password" } }).firestore();
const anonymous = uid => env.authenticatedContext(uid, { firebase: { sign_in_provider: "anonymous" } }).firestore();
const seed = write => env.withSecurityRulesDisabled(ctx => write(ctx.firestore()));
const R = "rooms/villa", now = () => Timestamp.now(), ago = h => Timestamp.fromMillis(Date.now() - h * 36e5);
const GAME = { l1: "lupo", l2: "lupo", c: "comandante", v: "veggente", s: "strega", m: "mitomane", x: "contadino", y: "contadino" };
const ids = Object.keys(GAME);
const person = name => ({ name, joinedAt: 1 });
// h è l'host e gioca? No: h conduce. "o" è l'host che gioca, quando serve distinguerli
const base = (extra = {}) => ({ createdAt: now(), expiresAt: now(), roomName: "Villa", phase: "lobby", invite: "ABCDEF", hostId: "h", narratorId: "h",
  people: Object.fromEntries(["h", ...ids].map(id => [id, person(id)])), ...extra });
const card = (id, extra = {}) => ({ round: 100, role: GAME[id], dealt: GAME[id], since: 1, name: id, farmer: "contadino", expiresAt: now(), ...extra });
const turnOf = (role, extra = {}) => ({ key: `100-1-${role}`, role, night: 1, dead: [], out: null, only: [], closed: false, count: null, ...extra });
async function playing(role, { turn = {}, cards = {}, room = {}, picks = {} } = {}) {
  await seed(async db => {
    const t = turnOf(role, turn);
    await setDoc(doc(db, R), base({ phase: "play", moment: "night", round: 100, inGame: ids, ready: {}, seen: {}, turn: t, ...room }));
    for (const id of ids) await setDoc(doc(db, `${R}/roles/${id}`), card(id, { ...(GAME[id] === "lupo" && { pack: ["l1", "l2"] }), ...cards[id] }));
    await setDoc(doc(db, `${R}/calls/${role}`), { key: t.key, picks, expiresAt: now() });
  });
}
const pick = (uid, role, id, saved = []) => updateDoc(doc(as(uid), `${R}/calls/${role}`), { [`picks.${uid}`]: { ids: id ? [id] : [], saved } });

test("senza identità non si legge e non si scrive nulla", async () => {
  await seed(db => setDoc(doc(db, R), base()));
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, R)));
  await assertFails(updateDoc(doc(db, R), { phase: "end" }));
  await assertFails(setDoc(doc(db, "altro/x"), { a: 1 }));
});

test("stanze separate: né elenco, né lettura, né scrittura da un'altra stanza", async () => {
  await playing("lupo");
  await seed(db => setDoc(doc(db, "rooms/altra"), base({ hostId: "z", narratorId: "z", people: { z: person("z") } })));
  await assertFails(getDocs(collection(as("z"), "rooms")));
  await assertFails(getDoc(doc(as("z"), R)));
  await assertSucceeds(getDoc(doc(as("z"), `${R}/roles/z`))); // non esiste: risposta vuota
  await assertFails(getDoc(doc(as("z"), `${R}/roles/l1`)));
  await assertFails(getDocs(collection(as("z"), `${R}/calls`)));
  await assertFails(updateDoc(doc(as("z"), R), { "people.z": person("z") }));
  await assertFails(deleteDoc(doc(as("z"), R)));
  await assertFails(pick("z", "lupo", "x"));
});

test("presagi: la versione si sceglie alla creazione, il numero alla distribuzione", async () => {
  const create = (uid, id, extra) => {
    const db = as(uid), b = writeBatch(db);
    b.set(doc(db, `limits/${uid}`), { at: serverTimestamp() });
    b.set(doc(db, `rooms/${id}`), { createdAt: serverTimestamp(), expiresAt: now(), roomName: "Villa", phase: "lobby", invite: "ABCDEF", hostId: uid, people: { [uid]: person("Anna") }, ...extra });
    return b.commit();
  };
  await assertSucceeds(create("a", "con", { narratorId: "", surprises: 0 }));
  await assertFails(create("b", "senza-narratore", { narratorId: null, surprises: 0 }));
  await assertFails(create("b", "gia-scelti", { narratorId: "", surprises: 3 }));
  await assertFails(create("b", "classica", { narratorId: "" }));
  const deal = extra => updateDoc(doc(as("h"), R), { phase: "ready", round: 100, inGame: ids, ready: {}, seen: {}, ...extra });
  await seed(db => setDoc(doc(db, R), base({ surprises: 0 })));
  for (const surprises of [0, 7, 1.5, "2", deleteField()]) await assertFails(deal({ surprises }));
  await assertFails(deal({}));
  await assertFails(updateDoc(doc(as("x"), R), { surprises: 2 }));
  await assertFails(updateDoc(doc(as("h"), R), { surprises: 2 }));
  await assertFails(updateDoc(doc(as("x"), R), { surprises: deleteField() }));
  await assertSucceeds(updateDoc(doc(as("h"), R), { surprises: deleteField() }));
  await assertFails(updateDoc(doc(as("h"), R), { surprises: 0 }));
  await seed(db => setDoc(doc(db, R), base({ surprises: 0 })));
  await assertSucceeds(deal({ surprises: 6 }));
  await seed(db => setDoc(doc(db, R), base())); // nella classica non si aggiungono
  await assertFails(deal({ surprises: 1 }));
  await assertSucceeds(deal({}));
});

test("Luna di sangue: la seconda vittima si può indicare solo quella notte", async () => {
  const two = (uid, a, b) => updateDoc(doc(as(uid), `${R}/calls/lupo`), { [`picks.${uid}`]: { ids: [a, b], saved: [] } });
  await playing("lupo", { room: { surprises: 1 }, turn: { omen: "luna-di-sangue" } });
  await assertSucceeds(two("l1", "x", "y"));
  await assertFails(two("l1", "x", "x"));
  await assertFails(two("l1", "x", "l2"));
  await assertFails(updateDoc(doc(as("l1"), `${R}/calls/lupo`), { "picks.l1": { ids: ["x", "y", "c"], saved: [] } }));
  await playing("lupo");
  await assertFails(two("l1", "x", "y"));
  await assertSucceeds(pick("l1", "lupo", "x"));
});

test("Il morso: lo usa solo il branco quando ha la carta, e chi è morso perde il ruolo", async () => {
  const bite = uid => updateDoc(doc(as(uid), `${R}/calls/lupo`), { [`picks.${uid}`]: { ids: ["x"], saved: [], bite: true } });
  await playing("lupo", { room: { surprises: 1 } });
  await assertFails(bite("l1"));
  await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/l1`), { omen: { key: "100-1-lupo", state: "open" } }));
  await assertSucceeds(bite("l1"));
  await assertFails(getDoc(doc(as("x"), `${R}/roles/l1`)));
  await assertFails(getDoc(doc(as("x"), `${R}/calls/lupo`)));
  await assertFails(updateDoc(doc(as("x"), `${R}/roles/x`), { role: "lupo", since: 2, bitten: 1 }));
  await assertFails(updateDoc(doc(as("h"), `${R}/roles/v`), { role: "strega", since: 2 }));
  for (const [id, role] of [["v", "veggente"], ["c", "comandante"], ["x", "contadino"]]) {
    await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/${id}`), { role: "lupo", since: 2, bitten: { role, since: 1 } }));
    await assertFails(updateDoc(doc(as("h"), `${R}/roles/${id}`), { role: "strega", since: 1, bitten: deleteField() }));
    await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/${id}`), { role, since: 1, bitten: deleteField() }));
  }
  await playing("lupo"); // nella classica il Morso non esiste
  await assertFails(updateDoc(doc(as("h"), `${R}/roles/x`), { role: "lupo", since: 2, bitten: 1 }));
});

test("Doppia Visione: due persone solo se la carta è arrivata alla veggente, una volta sola", async () => {
  const two = (a, b) => updateDoc(doc(as("v"), `${R}/calls/veggente`), { "picks.v": { ids: [a, b], saved: [] } });
  await playing("veggente", { room: { surprises: 1 } });
  await assertFails(two("x", "l1"));
  await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/v`), { omen: { key: "100-1-veggente", state: "open" } }));
  await assertFails(two("x", "x"));
  await assertFails(two("x", "v"));
  await assertSucceeds(two("x", "l1"));
  await assertFails(two("y", "c"));
});

test("Vendetta: sceglie solo chi è stato eliminato, e solo tra chi lo ha votato", async () => {
  await playing("vendetta", { room: { surprises: 1 }, turn: { omen: "vendetta", out: "x", only: ["y", "l1"] } });
  await assertFails(pick("y", "vendetta", "l1"));
  await assertFails(pick("x", "vendetta", "c"));
  await assertFails(getDoc(doc(as("y"), `${R}/calls/vendetta`)));
  await assertSucceeds(getDoc(doc(as("x"), `${R}/calls/vendetta`)));
  await assertSucceeds(pick("x", "vendetta", "l1"));
  await assertSucceeds(pick("x", "vendetta", null));
});

test("creazione: solo a proprio nome, una ogni dieci secondi, senza rubare un nome occupato", async () => {
  const create = (uid, id, extra = {}, who = as) => {
    const db = who(uid), b = writeBatch(db);
    b.set(doc(db, `limits/${uid}`), { at: serverTimestamp() });
    b.set(doc(db, `rooms/${id}`), { createdAt: serverTimestamp(), expiresAt: now(), roomName: "Villa", phase: "lobby", invite: "ABCDEF", hostId: uid, narratorId: null, people: { [uid]: person("Anna") }, ...extra });
    return b.commit();
  };
  await assertFails(create("a", "villa", {}, anonymous)); // senza login non si crea
  await assertFails(create("estraneo", "villa")); // registrarsi da soli non basta
  await assertSucceeds(create("a", "villa"));
  await assertFails(create("a", "villa-2"));
  await assertFails(create("b", "villa"));
  await assertFails(create("b", "nuova", { hostId: "a" }));
  await assertFails(create("b", "nuova", { people: { b: person("x".repeat(17)) } }));
  await assertFails(create("b", "nuova", { people: { b: person("a\u202eb") } }));
  await assertFails(create("b", "nuova", { extra: true }));
  await assertFails(create("b", "nuova", { invite: "123" }));
  await assertFails(setDoc(doc(as("c"), "rooms/senza-limite"), { ...base({ createdAt: serverTimestamp(), hostId: "c", narratorId: null, people: { c: person("C") } }) }));
  await seed(db => updateDoc(doc(db, "rooms/villa"), { createdAt: ago(13) }));
  await assertSucceeds(create("b", "villa"));
  await seed(db => setDoc(doc(db, "rooms/vecchia"), { createdAt: Date.now(), phase: "lobby", people: { q: person("Q") } }));
  await assertSucceeds(create("d", "vecchia"));
});

test("inviti: servono codice giusto, stanza aperta e non scaduta; il codice nuovo annulla il vecchio", async () => {
  await seed(db => setDoc(doc(db, R), base()));
  const key = (uid, code) => setDoc(doc(as(uid), `${R}/keys/${uid}`), { code, expiresAt: now() });
  const join = uid => updateDoc(doc(as(uid), R), { [`people.${uid}`]: person(uid) });
  await assertFails(key("n", "ZZZZZZ"));
  await assertFails(join("n"));
  await assertFails(setDoc(doc(as("n"), `${R}/keys/altro`), { code: "ABCDEF", expiresAt: now() }));
  await assertSucceeds(key("n", "ABCDEF"));
  await assertSucceeds(getDoc(doc(as("n"), R)));
  await assertFails(updateDoc(doc(as("n"), R), { "people.falso": person("falso") }));
  await assertSucceeds(join("n"));
  await assertFails(updateDoc(doc(as("n"), R), { "people.n.name": "Host" }));
  await assertSucceeds(key("w", "ABCDEF"));
  await assertFails(updateDoc(doc(as("n"), R), { invite: "GGGGGG", createdAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as("h"), R), { createdAt: serverTimestamp() })); // le 12 ore si rinnovano solo col codice
  await assertSucceeds(updateDoc(doc(as("h"), R), { invite: "GGGGGG", createdAt: serverTimestamp() }));
  await assertFails(getDoc(doc(as("w"), R)));
  await assertFails(join("w"));
  await seed(db => updateDoc(doc(db, R), { createdAt: ago(13) }));
  await assertFails(key("w", "GGGGGG"));
  await seed(db => updateDoc(doc(db, R), { createdAt: now(), phase: "play" }));
  await assertFails(key("w", "GGGGGG"));
});

test("codici: portano alla stanza, li registra solo chi l'ha creata, non si elencano e non si rubano", async () => {
  await seed(async db => { await setDoc(doc(db, R), base()); await setDoc(doc(db, "rooms/altra"), base({ hostId: "z", narratorId: "z", invite: "ZZZZZZ", people: { z: person("z") } })); });
  const put = (uid, code, room, extra = {}) => setDoc(doc(as(uid), `codes/${code}`), { room, expiresAt: now(), ...extra });
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "codes/ABCDEF")));
  await assertSucceeds(getDoc(doc(as("n"), "codes/ABCDEF"))); // non esiste ancora: risposta vuota
  await assertFails(getDocs(collection(as("n"), "codes")));
  await assertFails(put("n", "ABCDEF", "villa"));
  await assertFails(put("h", "BBBBBB", "villa")); // non è il codice della sua stanza
  await assertFails(put("h", "ABCDEF", "altra"));
  await assertFails(put("h", "ABCDEF", "villa", { extra: 1 }));
  await assertSucceeds(put("h", "ABCDEF", "villa"));
  await assertFails(deleteDoc(doc(as("z"), "codes/ABCDEF")));
  // Un'altra stanza non può prendersi un codice in uso
  const steal = () => { const db = as("z"), b = writeBatch(db); b.update(doc(db, "rooms/altra"), { invite: "ABCDEF", createdAt: serverTimestamp() }); b.set(doc(db, "codes/ABCDEF"), { room: "altra", expiresAt: now() }); return b.commit(); };
  await assertFails(steal());
  // Codice nuovo: il vecchio sparisce nello stesso istante
  const db = as("h"), b = writeBatch(db);
  b.update(doc(db, R), { invite: "GGGGGG", createdAt: serverTimestamp() }); b.delete(doc(db, "codes/ABCDEF")); b.set(doc(db, "codes/GGGGGG"), { room: "villa", expiresAt: now() });
  await assertSucceeds(b.commit());
  await assertSucceeds(steal()); // ora è libero
  const close = writeBatch(db); close.delete(doc(db, "codes/GGGGGG")); close.delete(doc(db, R));
  await assertSucceeds(close.commit());
});

test("chi viene tolto cambia il codice a tutti e non rientra", async () => {
  await seed(async db => { await setDoc(doc(db, R), base({ narratorId: "x" })); await setDoc(doc(db, `${R}/keys/x`), { code: "ABCDEF", expiresAt: now() }); });
  await assertFails(updateDoc(doc(as("y"), R), { "people.x": deleteField(), narratorId: "", invite: "HHHHHH" }));
  await assertFails(updateDoc(doc(as("h"), R), { "people.x": deleteField(), narratorId: "" }));
  await assertSucceeds(updateDoc(doc(as("h"), R), { "people.x": deleteField(), narratorId: "", invite: "HHHHHH" }));
  await assertFails(getDoc(doc(as("x"), R)));
  await assertFails(updateDoc(doc(as("x"), R), { "people.x": person("x") }));
});

test("carte: la propria sì, quelle degli altri no; il narratore tutte; a fine partita tutti", async () => {
  await playing("lupo", { room: { hostId: "x" } });
  const roles = uid => getDocs(query(collection(as(uid), `${R}/roles`), where("round", "==", 100)));
  await assertSucceeds(getDoc(doc(as("x"), `${R}/roles/x`)));
  await assertFails(getDoc(doc(as("x"), `${R}/roles/l1`))); // x è l'host ma gioca
  await assertFails(roles("x"));
  await assertSucceeds(roles("h"));
  await assertFails(updateDoc(doc(as("x"), `${R}/roles/x`), { role: "lupo" }));
  await assertFails(updateDoc(doc(as("h"), `${R}/roles/x`), { role: "lupo" })); // solo il Mitomane cambia ruolo
  await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/m`), { role: "lupo", since: 2 }));
  await assertFails(updateDoc(doc(as("x"), R), { phase: "end", result: { winner: "lupi", dead: [] } })); // l'host non può scoprire le carte
  await assertFails(updateDoc(doc(as("x"), R), { narratorId: "x" }));
  await assertSucceeds(updateDoc(doc(as("h"), R), { phase: "end", result: { winner: "lupi", dead: ["x"] } }));
  await assertSucceeds(roles("x"));
});

test("distribuzione: solo chi conduce, una volta sola, con le carte nello stesso istante", async () => {
  const deal = (uid, round, extra = {}) => {
    const db = as(uid), b = writeBatch(db);
    b.update(doc(db, R), { phase: "ready", round, inGame: ids, ready: {}, seen: {}, deal: deleteField(), ...extra });
    ids.forEach(id => b.set(doc(db, `${R}/roles/${id}`), card(id, { round })));
    return b.commit();
  };
  await seed(db => setDoc(doc(db, R), base({ narratorId: "h", hostId: "x" })));
  await assertFails(deal("x", 100)); // host che gioca
  await assertFails(deal("l1", 100));
  await assertFails(deal("h", 100, { inGame: ids.slice(1) }));
  await assertFails(setDoc(doc(as("h"), `${R}/roles/x`), card("x")));
  await assertSucceeds(updateDoc(doc(as("x"), R), { deal: { at: 1, counts: { lupo: 2 } } }));
  await assertSucceeds(deal("h", 100));
  await assertFails(deal("h", 101));
});

test("distribuzione con trenta persone: resta nei limiti di Firestore", async () => {
  const many = Array.from({ length: 29 }, (_, i) => `g${i}`), db = as("h"), b = writeBatch(db);
  await seed(s => setDoc(doc(s, R), base({ people: Object.fromEntries(["h", ...many].map(id => [id, person(id)])) })));
  b.update(doc(db, R), { phase: "ready", round: 100, inGame: many, ready: {}, seen: {} });
  many.forEach(id => b.set(doc(db, `${R}/roles/${id}`), { ...card("x"), name: id }));
  await assertSucceeds(b.commit());
});

test("fasi e conferme: solo chi conduce, solo in ordine", async () => {
  await seed(db => setDoc(doc(db, R), base({ hostId: "x", phase: "ready", round: 100, inGame: ids, ready: {}, seen: {} })));
  const up = (uid, c) => updateDoc(doc(as(uid), R), c);
  await assertSucceeds(up("x", { "ready.x": 100 }));
  await assertFails(up("x", { "ready.y": 100 }));
  await assertFails(up("x", { "seen.x": 100 }));
  await assertSucceeds(up("h", { "ready.y": 100 }));
  await assertFails(up("h", { "ready.c": 99 }));
  await assertFails(up("x", { phase: "reveal" }));
  await assertFails(up("h", { phase: "play", moment: "night", turn: null }));
  await assertSucceeds(up("h", { phase: "reveal" }));
  await assertFails(up("h", { phase: "ready" }));
  await assertSucceeds(up("x", { "seen.x": 100 }));
  await assertFails(up("x", { phase: "play", moment: "night", turn: null }));
  await assertSucceeds(up("h", { phase: "play", moment: "night", turn: null }));
  await assertFails(up("x", { moment: "day" }));
  await assertSucceeds(up("h", { moment: "day" }));
  await assertFails(up("h", { phase: "lobby" }));
});

test("senza narratore conduce l'host, ma non legge le carte", async () => {
  await playing("lupo", { room: { narratorId: null, hostId: "x", turn: null } });
  await assertFails(getDoc(doc(as("x"), `${R}/roles/l1`)));
  await assertFails(updateDoc(doc(as("y"), R), { moment: "day" }));
  await assertSucceeds(updateDoc(doc(as("x"), R), { moment: "day" }));
  await assertSucceeds(updateDoc(doc(as("x"), R), { phase: "end", result: { winner: "nessuno", dead: [] } }));
});

test("lupi: solo i lupi, solo nel loro turno, solo bersagli validi, solo la propria scelta", async () => {
  await playing("lupo", { turn: { dead: ["y"] } });
  await assertSucceeds(pick("l1", "lupo", "x"));
  await assertSucceeds(pick("l1", "lupo", "c"));
  await assertSucceeds(pick("l1", "lupo", null));
  await assertFails(pick("l1", "lupo", "l2"));
  await assertFails(pick("l1", "lupo", "y"));
  await assertFails(pick("l1", "lupo", "sconosciuto"));
  await assertFails(pick("x", "lupo", "c"));
  await assertFails(updateDoc(doc(as("l1"), `${R}/calls/lupo`), { "picks.l2": { ids: ["x"], saved: [] } }));
  await assertFails(updateDoc(doc(as("l1"), `${R}/calls/lupo`), { key: "altro" }));
  await assertSucceeds(getDoc(doc(as("l2"), `${R}/calls/lupo`)));
  await assertFails(getDoc(doc(as("x"), `${R}/calls/lupo`)));
  await seed(db => updateDoc(doc(db, R), { "turn.closed": true }));
  await assertFails(pick("l1", "lupo", "x")); // ha segnato il narratore
  await seed(db => updateDoc(doc(db, R), { turn: turnOf("comandante") }));
  await assertFails(pick("l1", "lupo", "x"));
  await assertFails(getDoc(doc(as("l1"), `${R}/calls/lupo`)));
});

test("chi è fuori gioco non sceglie; il Mitomane trasformato aspetta la notte dopo", async () => {
  await playing("lupo", { turn: { dead: ["l1"] }, cards: { m: { role: "lupo", since: 2, pack: ["l1", "l2", "m"] } } });
  await assertFails(pick("l1", "lupo", "x"));
  await assertFails(pick("m", "lupo", "x"));
  await assertFails(getDoc(doc(as("m"), `${R}/calls/lupo`)));
  await seed(db => updateDoc(doc(db, R), { "turn.night": 2 }));
  await assertSucceeds(pick("m", "lupo", "x"));
});

test("comandante: protegge ogni persona una volta sola", async () => {
  await playing("comandante");
  await assertSucceeds(pick("c", "comandante", "c"));
  await seed(db => updateDoc(doc(db, `${R}/roles/c`), { saved: ["c", "y"] }));
  await assertFails(pick("c", "comandante", "c"));
  await assertFails(pick("c", "comandante", "y"));
  await assertSucceeds(pick("c", "comandante", "x"));
  await assertFails(updateDoc(doc(as("c"), `${R}/roles/c`), { saved: [] }));
});

test("veggente e Mitomane: una sola scelta, mai se stessi", async () => {
  await playing("veggente");
  await assertFails(pick("v", "veggente", "v"));
  await assertSucceeds(pick("v", "veggente", "l1"));
  await assertFails(pick("v", "veggente", "x"));
  await playing("mitomane");
  await assertSucceeds(pick("m", "mitomane", "l1"));
  await assertFails(pick("m", "mitomane", "x"));
});

test("strega: salva solo se il narratore conferma che ha indovinato, e solo un morto", async () => {
  await playing("strega", { turn: { dead: ["y"], night: 2 } });
  await assertFails(pick("s", "strega", "l1", ["y"]).then(() => pick("s", "strega", "l1", ["y"])));
  await playing("strega", { turn: { dead: ["y"], night: 2 } });
  await assertSucceeds(pick("s", "strega", "l1"));
  await assertFails(pick("s", "strega", "l1", ["y"]));
  await assertFails(updateDoc(doc(as("s"), `${R}/roles/s`), { answer: { key: "100-1-strega", outcome: "save" } }));
  await assertSucceeds(updateDoc(doc(as("h"), `${R}/roles/s`), { answer: { key: "100-1-strega", outcome: "save" } }));
  await assertFails(pick("s", "strega", "l1", ["x"]));
  await assertFails(pick("s", "strega", "l2", ["y"]));
  await assertSucceeds(pick("s", "strega", "l1", ["y"]));
});

test("voto: uno a testa, modificabile, mai se stessi; spareggio solo tra chi ha pareggiato", async () => {
  await playing("voto", { turn: { dead: ["y"] } });
  await assertSucceeds(pick("x", "voto", "l1"));
  await assertSucceeds(pick("x", "voto", "l2"));
  await assertSucceeds(pick("x", "voto", "l2")); // ripetere lo stesso voto non lo conta due volte
  await assertFails(pick("x", "voto", "x"));
  await assertFails(pick("x", "voto", "y"));
  await assertFails(pick("y", "voto", "x"));
  await assertFails(pick("h", "voto", "x"));
  await assertFails(updateDoc(doc(as("x"), `${R}/calls/voto`), { "picks.x": { ids: ["l1", "l2"], saved: [] } }));
  await assertFails(getDoc(doc(as("x"), `${R}/calls/voto`)));
  const call = (await getDoc(doc(as("h"), `${R}/calls/voto`))).data();
  if (Object.keys(call.picks).length !== 1 || call.picks.x.ids[0] !== "l2") throw new Error("voto non coerente");
  await seed(db => updateDoc(doc(db, R), { "turn.only": ["l1", "c"] }));
  await assertFails(pick("x", "voto", "l2"));
  await assertSucceeds(pick("x", "voto", "c"));
  await seed(db => updateDoc(doc(db, R), { "turn.closed": true, "turn.out": "c" }));
  await assertFails(pick("x", "voto", "l1")); // voto arrivato tardi
  await assertFails(updateDoc(doc(as("x"), R), { "turn.out": "l1" }));
});

test("voti contemporanei: si conservano tutti", async () => {
  await playing("voto");
  await Promise.all(ids.map((id, i) => assertSucceeds(pick(id, "voto", ids[(i + 1) % ids.length]))));
  const { picks } = (await getDoc(doc(as("h"), `${R}/calls/voto`))).data();
  if (Object.keys(picks).length !== ids.length) throw new Error(`voti salvati: ${Object.keys(picks).length}`);
});

test("doppio via contemporaneo: passa una volta sola", async () => {
  await seed(db => setDoc(doc(db, R), base({ phase: "ready", round: 100, inGame: ids, ready: {}, seen: {} })));
  const go = () => { const db = as("h"); return runTransaction(db, async tx => {
    const d = await tx.get(doc(db, R));
    if (d.data().phase !== "ready") throw new Error("stale");
    tx.update(doc(db, R), { phase: "reveal" });
  }); };
  const done = await Promise.allSettled([go(), go(), go()]);
  if (done.filter(x => x.status === "fulfilled").length !== 1) throw new Error("passaggio ripetuto");
});

test("il narratore apre la chiamata vuota e solo per il turno in corso", async () => {
  await playing("lupo", { picks: { l1: { ids: ["x"], saved: [] } } });
  const open = (uid, role, picks = {}, key = `100-1-${role}`) => {
    const db = as(uid), b = writeBatch(db);
    b.update(doc(db, R), { turn: turnOf(role) });
    b.set(doc(db, `${R}/calls/${role}`), { key, picks, expiresAt: now() });
    return b.commit();
  };
  await assertFails(open("c", "comandante"));
  await assertFails(open("h", "comandante", { c: { ids: ["x"], saved: [] } }));
  await assertFails(open("h", "comandante", {}, "altro"));
  await assertSucceeds(open("h", "comandante"));
});

test("uscita e chiusura: ognuno esce da sé, chiude solo l'host", async () => {
  await seed(db => setDoc(doc(db, R), base({ narratorId: "x" })));
  await assertFails(updateDoc(doc(as("y"), R), { "people.c": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("y"), R), { "people.y": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("x"), R), { "people.x": deleteField(), narratorId: "" }));
  await assertFails(deleteDoc(doc(as("c"), R)));
  const db = as("h"), b = writeBatch(db);
  ["h", ...ids].forEach(id => { b.delete(doc(db, `${R}/keys/${id}`)); b.delete(doc(db, `${R}/roles/${id}`)); });
  ["lupo", "voto"].forEach(r => b.delete(doc(db, `${R}/calls/${r}`)));
  b.delete(doc(db, R));
  await assertSucceeds(b.commit());
});

test("pulizia: chi crea le partite elenca solo le proprie stanze e i loro biglietti", async () => {
  await seed(async db => {
    await setDoc(doc(db, R), base({ expiresAt: ago(1) }));
    await setDoc(doc(db, "rooms/altra"), base({ hostId: "z" }));
    await setDoc(doc(db, `${R}/keys/uscito`), { code: "ABCDEF", expiresAt: ago(1) });
  });
  const rooms = (db, host) => getDocs(query(collection(db, "rooms"), where("hostId", "==", host)));
  await assertSucceeds(rooms(as("h"), "h"));
  await assertFails(rooms(as("h"), "z"));
  await assertFails(getDocs(collection(as("h"), "rooms")));
  await assertFails(rooms(anonymous("h"), "h"));
  await assertFails(rooms(as("c1"), "c1")); // account non autorizzato
  await assertSucceeds(getDocs(collection(as("h"), `${R}/keys`)));
  await assertFails(getDocs(collection(as("l1"), `${R}/keys`))); // chi gioca non vede i biglietti
  await assertFails(getDocs(collection(as("z"), `${R}/keys`)));
  await assertFails(getDocs(collection(as("o"), `${R}/roles`)));
});

test("rivincita: riparte la partita, ma l'invito non si allunga", async () => {
  await seed(db => setDoc(doc(db, R), base({ phase: "end", round: 100, inGame: ids, result: { winner: "lupi", dead: [] } })));
  const again = extra => updateDoc(doc(as("h"), R), { phase: "lobby", expiresAt: now(), inGame: deleteField(), result: deleteField(), ...extra });
  await assertFails(again({ createdAt: serverTimestamp() }));
  await assertSucceeds(again({}));
});

test("invito scaduto: non entra nessuno, chi è dentro continua, il codice nuovo riapre", async () => {
  await seed(db => setDoc(doc(db, R), base({ createdAt: ago(13) })));
  const key = (uid, code) => setDoc(doc(anonymous(uid), `${R}/keys/${uid}`), { code, expiresAt: now() });
  await assertFails(key("n", "ABCDEF"));
  await assertSucceeds(updateDoc(doc(anonymous("x"), R), { "people.x.farmer": "contadina" }));
  await assertSucceeds(updateDoc(doc(as("h"), R), { invite: "GGGGGG", createdAt: serverTimestamp() }));
  await assertFails(key("n", "ABCDEF"));
  await assertSucceeds(key("n", "GGGGGG"));
  await assertSucceeds(updateDoc(doc(anonymous("n"), R), { "people.n": person("n") }));
});
