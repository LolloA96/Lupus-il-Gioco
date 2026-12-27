// firebase-config.js

// Configurazione del tuo progetto
const firebaseConfig = {
  apiKey: "AIzaSyDutZ8hspHoLsZ75tW7JJV9sR6MELQA10Nw",
  authDomain: "lupus-in-fabula-52ccb.firebaseapp.com",
  databaseURL: "https://lupus-in-fabula-52ccb-default-rtdb.firebaseio.com",
  projectId: "lupus-in-fabula-52ccb",
  storageBucket: "lupus-in-fabula-52ccb.appspot.com",
  messagingSenderId: "562350608842",
  appId: "1:562350608842:web:d91c0e0452e4666935bf33",
  measurementId: "G-SW68SPWZ9G"
};

// Inizializza Firebase (usa la variabile globale `firebase` creata dalla CDN)
// In locale si può usare l'emulatore: localStorage.setItem("lupus-emulatore", "1"). Online non ha effetto
const useEmulator = (() => {
  try { return ["127.0.0.1", "localhost"].includes(location.hostname) && !!localStorage.getItem("lupus-emulatore"); } catch { return false; }
})();
firebase.initializeApp(useEmulator ? { apiKey: "demo", projectId: "demo-lupus" } : firebaseConfig);

// Ottieni Firestore
const db = firebase.firestore();

// Ogni telefono riceve un'identità anonima, senza registrarsi: le regole di Firestore riconoscono da questa chi scrive
const auth = firebase.auth();
if (useEmulator) {
  db.useEmulator("127.0.0.1", 8181);
  auth.useEmulator("http://127.0.0.1:9099", { disableWarnings: true });
}
