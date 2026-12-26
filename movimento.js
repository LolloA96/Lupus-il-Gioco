// movimento.js: la carta si inclina in 3D seguendo i movimenti del telefono.
// Dove il sensore manca, o il permesso viene negato, non succede nulla.
const Tilt = (() => {
  const Sensor = window.DeviceOrientationEvent;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const canAsk = typeof Sensor?.requestPermission === "function";
  // Coperta può quasi girarsi, ma resta sempre lontana dai 90 gradi oltre i quali si vedrebbe il ruolo
  const LIMITS = { covered: { x: 24, y: 46 }, open: { x: 14, y: 20 } };
  let asked = false;
  let card = null;
  let surface = null;
  let rest = null;           // come viene tenuto il telefono: la carta torna dritta quando ci si ferma
  let target = { x: 0, y: 0 };
  let now = { x: 0, y: 0 };
  let speed = { x: 0, y: 0 };
  let frame = null;
  let lastEvent = 0;
  let lastFrame = 0;

  const rad = degrees => degrees * Math.PI / 180;
  const soft = (angle, limit) => limit * Math.tanh(angle / limit); // si avvicina al limite senza sbatterci
  const turn = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

  function onOrientation({ beta, gamma }) {
    if (beta === null || gamma === null || !surface?.isConnected) return;
    document.documentElement.classList.add("has-motion");
    // Direzione del basso rispetto allo schermo: non impazzisce quando il telefono è in verticale
    let right = Math.cos(rad(beta)) * Math.sin(rad(gamma));
    let up = Math.sin(rad(beta));
    const out = Math.cos(rad(beta)) * Math.cos(rad(gamma));
    const screenAngle = rad(screen.orientation?.angle ?? window.orientation ?? 0);
    [right, up] = [
      right * Math.cos(screenAngle) + up * Math.sin(screenAngle),
      up * Math.cos(screenAngle) - right * Math.sin(screenAngle)
    ];
    const roll = Math.asin(Math.max(-1, Math.min(1, right)));
    const pitch = Math.atan2(up, out);
    const time = performance.now();
    if (!rest || time - lastEvent > 1000) rest = { roll, pitch };
    const follow = 1 - Math.exp(-(time - lastEvent) / 2500);
    lastEvent = time;
    const dRoll = roll - rest.roll;
    const dPitch = turn(pitch - rest.pitch) * Math.cos(roll);
    rest.roll += dRoll * follow;
    rest.pitch = turn(rest.pitch + turn(pitch - rest.pitch) * follow);

    const limit = card.classList.contains("open") ? LIMITS.open : LIMITS.covered;
    target = { x: soft(-dPitch * 57.3 * 1.1, limit.x), y: soft(dRoll * 57.3 * 1.7, limit.y) };
    if (!frame) {
      lastFrame = time;
      frame = requestAnimationFrame(step);
    }
  }

  // Molla leggermente elastica: riparte sempre dalla posizione e dalla velocità attuali
  function step(time) {
    const dt = Math.min(0.032, Math.max(0.001, (time - lastFrame) / 1000));
    lastFrame = time;
    const limit = LIMITS.covered;
    let moving = false;
    for (const axis of ["x", "y"]) {
      speed[axis] += ((target[axis] - now[axis]) * 130 - speed[axis] * 17) * dt;
      now[axis] = Math.max(-limit[axis], Math.min(limit[axis], now[axis] + speed[axis] * dt));
      if (Math.abs(target[axis] - now[axis]) > 0.05 || Math.abs(speed[axis]) > 0.05) moving = true;
    }
    paint();
    frame = moving && surface?.isConnected ? requestAnimationFrame(step) : null;
  }

  function paint() {
    if (!surface) return;
    surface.style.transform = `rotateX(${now.x.toFixed(2)}deg) rotateY(${now.y.toFixed(2)}deg)`;
    surface.style.setProperty("--light-x", `${(50 - now.y * 1.6).toFixed(1)}%`);
    surface.style.setProperty("--light-y", `${(35 + now.x * 2).toFixed(1)}%`);
    surface.style.setProperty("--light", Math.min(1, Math.hypot(now.x, now.y) / 26).toFixed(3));
  }

  function listen() {
    removeEventListener("deviceorientation", onOrientation);
    addEventListener("deviceorientation", onOrientation);
  }
  if (!reduced.matches) listen(); // dove non serve il permesso basta questo

  return {
    asksPermission: canAsk && !reduced.matches && /Apple/.test(navigator.vendor) && navigator.maxTouchPoints > 1,
    // Su iPhone il permesso si può chiedere solo in risposta a un tocco
    async enable() {
      if (!canAsk || asked || reduced.matches) return;
      asked = true;
      try {
        if (await Sensor.requestPermission() === "granted") listen();
      } catch { asked = false; /* il tocco non era valido: si riprova al prossimo */ }
    },
    attach(newCard, newSurface) {
      card = newCard;
      surface = newSurface;
      rest = null;
      target = { x: 0, y: 0 };
      now = { x: 0, y: 0 };
      speed = { x: 0, y: 0 };
    }
  };
})();
