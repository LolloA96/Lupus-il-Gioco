// firebase-config.js

// Configurazione del tuo progetto
const firebaseConfig = {
  apiKey: "AIzaSyA8gEy1ql3gSB4XZ6qsz-l9p_5zCDaMBdU",
  authDomain: "lupus-il-gioco.firebaseapp.com",
  projectId: "lupus-il-gioco",
  storageBucket: "lupus-il-gioco.firebasestorage.app",
  messagingSenderId: "988188257559",
  appId: "1:988188257559:web:6e473f1d238955974a1b52"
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
