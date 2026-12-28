// villaggio.js: il villaggio con il ciclo giorno e notte.
// Fase: 0 alba, 0.25 giorno pieno, 0.5 tramonto, 0.75 notte fonda, 1 di nuovo alba.
// Al tramonto i contadini rientrano in casa, i lupi escono dal bosco a sinistra e la strega si alza in volo; all'alba il contrario.
// Il cielo segue la fase. I personaggi invece hanno un passo loro, costante: camminano finché non sono arrivati,
// e se cambia idea il narratore rallentano, si girano e tornano indietro.
const Village = (() => {
  const WIDTH = 942; // misure dell'illustrazione: le posizioni dei personaggi sono in questi pixel
  const root = document.getElementById("village");
  const land = root.querySelector(".village-land");
  const night = root.querySelector(".village-night");
  const lamp = root.querySelector(".village-lamp");
  const sun = root.querySelector(".village-sun");
  const moon = root.querySelector(".village-moon");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const clamp = value => Math.max(0, Math.min(1, value));
  const ease = value => { const t = clamp(value); return t * t * (3 - 2 * t); };

  // --- Personaggi. Il corpo viene dall'illustrazione, le zampe e le gambe si disegnano a ogni passo.
  // Ognuno ha una piccola tela propria, spostata con transform: lo sfondo non si ridisegna mai.
  // Misure in pixel dell'illustrazione; `cut` è il ritaglio in personaggi.webp, grande 4 volte tanto
  const sheet = new Image();
  const SHEET = 4;
  const BRANCHES = [581, 835, 380, 340, 0, 860];
  const WOLF = { box: [104, 84], foot: 54, near: "#0b2636", far: "#071b28", width: [6, 3.4, 2.1], duty: 0.62, reach: 8.5, lift: 4.5, beat: [0, 0.5, 0.25, 0.75], max: 50, acc: 55, out: 74, bob: 0.7 };
  const MAN = { box: [44, 60], foot: 46, near: "#2b1c13", far: "#1d130d", width: [3.4, 2.7, 2.3], duty: 0.6, reach: 5, lift: 2.4, beat: [0, 0.5], max: 27, acc: 45, out: 27, bob: 0.6 };
  // legs: anca e piede a riposo, prima la zampa più lontana da chi guarda
  const CAST = [
    { kind: WOLF, cut: [485, 665, 231, 120, -0.67, -0.5], slope: -0.28, feet: [28, 34], wait: 2.9, speed: 0.94,
      legs: [[22, 21, 23, 34.3], [40, 19.7, 44, 29], [14.7, 22, 12.3, 38], [34.7, 20.5, 33, 33.5]],
      path: [[-74, 1000], [0, 1000], [60, 992], [110, 982], [150, 971], [182, 961]] },
    { kind: WOLF, cut: [0, 665, 227, 166, -0.33, 0.33], slope: -0.167, feet: [28.5, 48], wait: 2.4, speed: 0.97,
      legs: [[23.8, 35.5, 26, 47.7], [43, 32.2, 45.5, 45.5], [14.7, 36.3, 11.7, 50.5], [37.5, 33, 38, 46.8]],
      path: [[-12, 1000], [60, 992], [110, 982], [150, 971], [190, 959], [244.5, 948]] },
    { kind: WOLF, cut: [231, 665, 250, 133, 1.25, 1.08], slope: -0.045, feet: [34.4, 41.6], wait: 1.9, speed: 1,
      legs: [[28.8, 29.7, 28.3, 42.2], [48.8, 28, 53.3, 40.5], [18.8, 30.5, 15.5, 42.7], [42.2, 28.8, 40.5, 41.3]],
      path: [[50, 994], [110, 982], [150, 971], [190, 959], [244, 948], [317.4, 939.6]] },
    { kind: MAN, still: "contadino-1", at: [461, 824], size: 19, cut: [361, 835, 73, 90, -0.67, 2.42], slope: 0, feet: [9, 31], wait: 0.5, speed: 0.85,
      legs: [[12.2, 23.8, 14.7, 30.5], [6.7, 23.8, 3, 30.2]], path: [[470, 855], [466, 846], [470, 834]] },
    { kind: MAN, still: "contadino-2", at: [548, 832], size: 21, cut: [720, 665, 65, 106, 1.42, 2.0], slope: 0, feet: [9.3, 34.5], wait: 0.2, speed: 1,
      legs: [[13.3, 27.2, 15, 34.3], [7.2, 27.2, 3.5, 34]], path: [[557.3, 866.5], [520, 853], [484, 844], [470, 834]] },
    { kind: MAN, still: "contadino-3", at: [617, 846], size: 20, cut: [298, 835, 59, 100, 1.67, 3.08], slope: 0, feet: [9.3, 34.8], wait: 0, speed: 1.15,
      legs: [[13.3, 26.5, 15.2, 34.5], [6.8, 26.5, 3.5, 34.5]], path: [[626.3, 880.8], [557, 865], [520, 853], [484, 844], [470, 834]] }
  ];
  const mix = (a, b, t) => a + (b - a) * t;
  const toward = (value, goal, step) => value + Math.max(-step, Math.min(step, goal - value));

  function canvas(name, [w, h]) {
    const node = document.createElement("canvas");
    node.className = `village-actor ${name}`;
    node.style.width = `${w / WIDTH * 100}%`;
    land.append(node);
    return node;
  }
  // Di giorno, da fermi, si vedono i personaggi originali dell'illustrazione con la loro erba
  function original(name, [x, y], width) {
    const node = new Image();
    node.alt = "";
    node.className = "village-still";
    node.style.cssText = `width:${width / WIDTH * 100}%;left:${x / WIDTH * 100}%;top:${y / 1670 * 100}%`;
    node.dataset.src = `img/villaggio/${name}.webp`;
    land.append(node);
    return node;
  }

  // Chi cammina: `s` è la strada già fatta, `v` la velocità, `face` il verso in cui guarda, `gait` il punto del passo
  function walker(part, index) {
    const { kind, path } = part;
    const lengths = path.map((p, i) => i ? Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0);
    const total = lengths.reduce((a, b) => a + b);
    const node = canvas(kind === WOLF ? "lupo" : "contadino", kind.box);
    const me = { node, box: kind.box, foot: kind.foot, still: part.still && original(part.still, part.at, part.size), s: 0, v: 0, goal: 0, face: 1, gait: index * 0.37, amp: 0, wait: 0 };

    function spot(s) {
      let i = 1;
      while (i < path.length - 1 && s > lengths[i]) s -= lengths[i++];
      const t = lengths[i] ? s / lengths[i] : 0, [a, b] = [path[i - 1], path[i]];
      return [mix(a[0], b[0], t), mix(a[1], b[1], t)];
    }
    me.go = away => {
      const goal = away ? total : 0;
      if (goal === me.goal) return;
      me.goal = goal;
      const still = me.s === 0 || me.s === total;
      // I lupi se ne vanno appena schiarisce; i contadini escono di casa quando è giorno
      me.wait = !still ? 0 : away ? part.wait : kind === WOLF ? 0.25 * index : 2.4 + 0.7 * (5 - index);
    };
    me.jump = away => { me.goal = me.s = away ? total : 0; me.v = me.amp = me.wait = 0; me.face = 1; };
    me.moving = () => me.s !== me.goal || me.v !== 0 || me.amp > 0 || me.face !== 1;
    me.step = dt => {
      if (me.wait > 0) { me.wait -= dt; return; }
      const rest = me.goal - me.s, way = Math.sign(rest);
      // I contadini verso casa vanno a sinistra, i lupi verso il prato a destra
      const look = Math.abs(rest) > 0.4 ? way * (kind === WOLF ? 1 : -1) : 1;
      me.face = toward(me.face, look, dt * 7);
      const top = (kind === WOLF && way < 0 ? kind.out : kind.max) * part.speed;
      const wanted = Math.abs(me.face - look) > 0.9 ? 0 : way * Math.min(top, Math.sqrt(2 * kind.acc * 0.7 * Math.abs(rest)) + 1.5);
      me.v = toward(me.v, wanted, kind.acc * dt);
      const next = me.s + me.v * dt;
      if (Math.abs(rest) < 0.4 || (me.goal - next) * rest < 0) { me.s = me.goal; me.v = 0; }
      else me.s = next;
      me.gait = (me.gait + Math.abs(me.v) * dt * kind.duty / (2 * kind.reach)) % 1;
      me.amp = toward(me.amp, clamp(Math.abs(me.v) / (kind.max * 0.45)), dt * 5);
    };
    me.draw = (pen, shade) => {
      const [x, y] = spot(me.s);
      const [ax, ay] = spot(Math.max(0, me.s - 9)), [bx, by] = spot(Math.min(total, me.s + 9));
      me.x = x; me.y = y;
      me.opacity = kind === WOLF ? +(me.s > 0 && x > 30) : clamp((total - me.s) / 7);
      if (!me.opacity) return;
      const home = kind === MAN ? mix(0.84, 1, clamp((total - me.s) / 60)) : 1; // più lontano, un po' più piccolo
      const face = Math.sign(me.face || 1) * Math.max(0.15, Math.abs(me.face));
      const lean = kind === WOLF ? Math.atan2(by - ay, bx - ax) - Math.atan(part.slope) : 0;
      const [fx, fy] = part.feet;
      const swing = 4 * Math.PI * me.gait;
      const bob = me.amp * kind.bob * Math.cos(swing);
      pen.translate(kind.box[0] / 2, kind.foot);
      pen.rotate(lean);
      pen.scale(face * home, home);
      pen.translate(-fx, -fy);
      const half = part.legs.length / 2;
      const leg = ([hx, hy, px, py], i) => {
        const front = kind === WOLF && i % 2 === 1;
        const beat = kind === WOLF ? kind.beat[[1, 3, 0, 2][i]] : kind.beat[i];
        const t = (me.gait + beat) % 1;
        const middle = kind === WOLF ? hx + (front ? 1 : -1.5) : fx;
        let gx, up = 0;
        if (t < kind.duty) gx = middle + kind.reach * (1 - 2 * t / kind.duty); // piede a terra: resta fermo sul prato
        else { const q = (t - kind.duty) / (1 - kind.duty); gx = middle + kind.reach * (2 * ease(q) - 1); up = Math.sin(Math.PI * q) * kind.lift; }
        const footX = mix(px, gx, me.amp);
        const ground = kind === WOLF ? fy + (footX - fx) * part.slope : fy - 0.2;
        const footY = mix(py, ground - up, me.amp);
        const top = hy + bob;
        // Ginocchio: due segmenti di lunghezza fissa tra anca e piede
        const span = Math.hypot(footX - hx, footY - top), bone = Math.max(span * 0.505, (py - hy) * 0.56);
        const out = Math.sqrt(Math.max(0, bone * bone - span * span / 4)) * (kind === WOLF && !front ? -1 : 1);
        const nx = (footY - top) / span, ny = -(footX - hx) / span;
        const kx = (hx + footX) / 2 + nx * out, ky = (top + footY) / 2 + ny * out;
        limb(pen, i < half ? kind.far : kind.near, [[hx, top, kind.width[0]], [kx, ky, kind.width[1]], [footX, footY - kind.width[2] / 2, kind.width[2]]]);
        limb(pen, i < half ? kind.far : kind.near, [[footX - 0.4, footY - 0.8, 1.6], [footX + 1.7, footY - 0.7, 1.4]]);
      };
      const [sx, sy, sw, sh, dx, dy] = part.cut;
      part.legs.forEach(leg);
      pen.save();
      // Il corpo dondola appena intorno al centro, a tempo con le zampe
      pen.translate(fx, fy - 16);
      pen.rotate(me.amp * 0.022 * Math.sin(swing + 0.8));
      pen.translate(-fx, 16 - fy + bob);
      pen.drawImage(sheet, sx, sy, sw, sh, dx, dy, sw / SHEET, sh / SHEET);
      pen.restore();
      if (kind === MAN) return shade(0.55);
      // I rami dell'abete stanno davanti: il lupo sbuca da dietro, già tutto intero
      const [mx, my, mw, mh, left, top] = BRANCHES;
      pen.setTransform(pen.canvas.width / kind.box[0], 0, 0, pen.canvas.height / kind.box[1], 0, 0);
      pen.globalCompositeOperation = "destination-out";
      pen.drawImage(sheet, mx, my, mw, mh, left - x + kind.box[0] / 2, top - y + kind.foot, mw / 2, mh / 2);
      pen.globalCompositeOperation = "source-over";
    };
    return me;
  }
  function limb(pen, color, points) {
    pen.fillStyle = pen.strokeStyle = color;
    pen.lineCap = "round";
    for (let i = 1; i < points.length; i++) {
      const [ax, ay, aw] = points[i - 1], [bx, by, bw] = points[i];
      const d = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / d / 2, ny = (bx - ax) / d / 2;
      pen.beginPath();
      pen.moveTo(ax + nx * aw, ay + ny * aw); pen.lineTo(bx + nx * bw, by + ny * bw);
      pen.lineTo(bx - nx * bw, by - ny * bw); pen.lineTo(ax - nx * aw, ay - ny * aw);
      pen.fill();
      pen.beginPath(); pen.arc(ax, ay, aw / 2, 0, 7); pen.arc(bx, by, bw / 2, 0, 7); pen.fill();
    }
  }

  // La strega: impugna la scopa, si alza in piedi, sale in sella e vola via.
  // Le pose stanno in strega.webp: prima quelle a terra, poi quelle in volo, tutte in fila dalla prima all'ultima.
  // I tempi sono quelli dell'animazione originale, 24 fotogrammi al secondo.
  // Più è lontana più è piccola e scura, finché in cielo resta una sagoma nera, ferma.
  const poses = new Image();
  function witch() {
    const GROUND = { x: 58, y: 942, w: 138, h: 152, cw: 207, ch: 228, top: 0 };   // riquadro nel villaggio e nel foglio
    const FLIGHT = { x: -60, y: -45, w: 126, h: 106, cw: 189, ch: 159, top: 1368 }; // riquadro intorno al centro della figura
    // [fotogramma di inizio, di fine, posa di partenza, di arrivo]: in mezzo sta ferma nella posa raggiunta
    const RISE = [[10, 22, 0, 10], [24, 34, 10, 20], [36, 45, 20, 30], [47, 56, 30, 40]];
    const FLY = [[57, 64, 0, 5], [66, 74, 5, 10], [90, 99, 10, 15]];
    // Dal fotogramma 57, uno ogni due: centro della figura e grandezza
    const PATH = [[145.1, 1027.9, 1.0], [152.9, 1020.5, 1.0], [161.2, 1012.5, 1.0], [168.9, 1003.9, 0.997], [179.4, 987.7, 0.982], [194.5, 962.0, 0.955], [210.9, 934.0, 0.925], [227.3, 906.0, 0.896], [243.8, 877.8, 0.866], [262.2, 847.3, 0.834], [284.3, 812.1, 0.799], [308.3, 774.6, 0.763], [332.5, 736.9, 0.726], [356.6, 699.2, 0.69], [380.8, 661.5, 0.653], [405.0, 624.2, 0.617], [429.3, 588.5, 0.582], [453.7, 554.5, 0.549], [478.2, 520.8, 0.516], [502.6, 487.1, 0.484], [527.1, 453.4, 0.451], [551.5, 420.0, 0.418], [574.9, 390.0, 0.387], [597.3, 366.1, 0.358], [620.6, 343.9, 0.331], [644.4, 321.3, 0.305], [666.8, 300.1, 0.282], [685.4, 282.5, 0.262], [698.1, 270.5, 0.247], [705.0, 264.0, 0.238]];
    const TAKEOFF = 57;
    const END = 114 / 24; // secondi dell'intero percorso
    const box = [190, 190];
    const node = canvas("strega", box);
    const me = { node, box, tinted: true, s: 0, v: 0, goal: 0, face: 1, wait: 0 };
    const poseAt = (steps, f) => {
      let pose = steps[0][2];
      for (const [from, to, a, b] of steps) if (f > from) pose = mix(a, b, ease((f - from) / (to - from)));
      return Math.round(pose);
    };
    me.go = away => {
      const goal = away ? END : 0;
      if (goal === me.goal) return;
      me.goal = goal;
      me.wait = 0;
    };
    me.jump = away => { me.goal = me.s = away ? END : 0; me.v = me.wait = 0; me.face = 1; };
    me.moving = () => me.s !== me.goal || me.v !== 0 || me.face !== 1;
    me.step = dt => {
      const rest = me.goal - me.s, way = Math.sign(rest);
      me.face = toward(me.face, way < 0 && me.s > 2.95 ? -1 : 1, dt * 4.5); // tornando guarda verso casa
      const wanted = me.face < 0.9 && way > 0 ? 0 : way;
      me.v = toward(me.v, wanted, 4 * dt);
      const next = me.s + me.v * dt;
      if (rest === 0 || (me.goal - next) * rest <= 0) { me.s = me.goal; me.v = 0; } else me.s = next;
    };
    me.draw = (pen, shade) => {
      const f = 1 + me.s * 24;
      const flying = f >= TAKEOFF;
      const k = Math.max(0, Math.min(PATH.length - 1.001, (f - TAKEOFF) / 2)), i = Math.floor(k);
      const [x, y, size] = PATH[i].map((a, n) => mix(a, PATH[i + 1][n], k - i));
      me.opacity = 1;
      // A terra la tela sta ferma, poi segue il volo
      me.x = x; me.y = y;
      if (!flying) { me.x = GROUND.x + GROUND.w / 2; me.y = GROUND.y + GROUND.h / 2; }
      pen.translate(box[0] / 2 - me.x, box[1] / 2 - me.y); // da qui in poi si disegna nelle misure del villaggio
      const put = ({ x, y, w, h, cw, ch, top }, pose) =>
        pen.drawImage(poses, pose % 8 * cw, top + Math.floor(pose / 8) * ch, cw, ch, x, y, w, h);
      if (flying) {
        pen.translate(x, y);
        pen.scale(size * Math.sign(me.face || 1) * Math.max(0.12, Math.abs(me.face)), size);
        put(FLIGHT, poseAt(FLY, f));
      } else put(GROUND, poseAt(RISE, f));
      shade(0.3);
      shade(ease((f - 72) / 34) * 0.94, "7, 13, 22", true);
    };
    return me;
  }
  const actors = [...CAST.map(walker), witch()];

  // Icona creata prima dello schermo intero (o iOS che lo ignora): sopra la pagina resta la fascia dell'ora
  const strip = !!navigator.standalone && (() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;height:env(safe-area-inset-top);visibility:hidden";
    document.body.append(probe);
    const none = !probe.offsetHeight;
    probe.remove();
    return none && innerHeight > innerWidth;
  })();
  document.documentElement.classList.toggle("strip", strip);
  let phase = 0.25;
  let frame = null;
  let trip = null;  // spostamento del cielo in corso
  let dark = 0;
  let awake = false; // è notte per i personaggi
  let scale = 1;
  let height = 0;
  let shown = new Map(); // ultimi valori scritti: si tocca la pagina solo quando cambia qualcosa
  let followsClock = false;
  let introDone = false;

  function write(node, property, value) {
    const key = shown.get(node) || {};
    if (key[property] === value) return;
    key[property] = value;
    shown.set(node, key);
    node.style[property] = value;
  }
  // Sole e luna percorrono lo stesso arco, da sinistra a destra
  function place(body, progress) {
    const x = (-8 + 116 * progress) / 100 * WIDTH * scale;
    const y = (35 - 24 * Math.sqrt(Math.max(0, 1 - (2 * progress - 1) ** 2))) / 100 * height;
    write(body, "transform", `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)${body === moon ? " rotate(-18deg)" : ""}`);
  }

  function render() {
    const darkness = ease(0.5 - 2.2 * Math.sin(2 * Math.PI * phase));
    const isDay = phase < 0.5;
    write(night, "opacity", darkness.toFixed(3));
    write(sun, "visibility", isDay ? "visible" : "hidden");
    write(moon, "visibility", isDay ? "hidden" : "visible");
    if (isDay) place(sun, phase * 2);
    else place(moon, phase * 2 - 1);

    dark = darkness;
    if (strip) document.documentElement.style.setProperty("--dark", darkness.toFixed(2));
    // La luce viola si accende con un bagliore a notte fatta, poi resta fissa
    lamp.classList.toggle("lit", awake && darkness > 0.9);
    drawActors(false);
  }

  const isNight = value => value >= 0.5 && value < 0.95;

  function cast(away) {
    if (away !== awake) lamp.classList.remove("calm");
    awake = away;
    actors.forEach(me => me.go(away));
  }

  // Ridisegna solo chi si muove, o tutti se cambia la misura dello schermo
  function drawActors(all) {
    if (!sheet.naturalWidth || !poses.naturalWidth) return;
    for (const me of actors) {
      const moving = me.moving();
      if (me.still) write(me.still, "opacity", !moving && !me.goal && dark < 0.02 ? "1" : "0");
      const tint = me.still || me.tinted ? Math.round(dark * 40) : 0;
      if (!all && !moving && me.drawn === tint) continue;
      me.drawn = moving ? -1 : tint;
      const [w, h] = me.box;
      const ratio = scale * Math.min(3, devicePixelRatio || 1);
      const [pw, ph] = [Math.ceil(w * ratio), Math.ceil(h * ratio)];
      if (me.node.width !== pw || me.node.height !== ph) { me.node.width = pw; me.node.height = ph; }
      const pen = me.node.getContext("2d");
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.clearRect(0, 0, pw, ph);
      pen.setTransform(pw / w, 0, 0, ph / h, 0, 0);
      pen.imageSmoothingQuality = "high";
      me.draw(pen, (strength, color = "8, 28, 44", always) => { // di notte i colori del giorno si spengono
        if (!always) strength *= dark;
        if (strength < 0.01) return;
        pen.setTransform(1, 0, 0, 1, 0, 0);
        pen.globalCompositeOperation = "source-atop";
        pen.fillStyle = `rgba(${color}, ${strength.toFixed(3)})`;
        pen.fillRect(0, 0, pw, ph);
        pen.globalCompositeOperation = "source-over";
      });
      write(me.node, "opacity", me.opacity.toFixed(3));
      write(me.node, "visibility", me.opacity > 0 ? "visible" : "hidden");
      const anchor = me.foot || h / 2;
      write(me.node, "transform", `translate(${((me.x - w / 2) * scale).toFixed(2)}px, ${((me.y - anchor) * scale).toFixed(2)}px)`);
    }
  }

  function measure() {
    scale = land.clientWidth / WIDTH;
    height = land.clientHeight;
    render();
    drawActors(true);
  }

  // Un solo orologio per cielo e personaggi: si ferma quando sono tutti arrivati
  let last = 0;
  function run() {
    if (frame) return;
    last = 0;
    frame = requestAnimationFrame(function tick(now) {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (trip) {
        trip.time += dt * 1000;
        const t = Math.min(1, trip.time / trip.duration);
        phase = (trip.start + trip.distance * (1 - (1 - t) ** 2) + 1) % 1; // parte subito e rallenta alla fine
        if (t === 1) trip = null;
      }
      if (sheet.naturalWidth && poses.naturalWidth) for (const me of actors) if (me.moving()) me.step(dt);
      render();
      frame = trip || actors.some(me => me.moving()) ? requestAnimationFrame(tick) : null;
    });
  }

  // live: il cielo va subito all'ora indicata, ma i personaggi ci arrivano camminando
  function jump(value, live) {
    trip = null;
    phase = ((value % 1) + 1) % 1;
    if (live && !reduced.matches) { cast(isNight(phase)); run(); }
    else { awake = isNight(phase); lamp.classList.add("calm"); actors.forEach(me => me.jump(awake)); }
    render();
  }

  // Parte sempre da dove si trova la scena, anche se un'altra animazione è in corso
  function travel(target) {
    const start = phase;
    let distance = (target - start + 1) % 1;
    if (distance > 0.9) distance -= 1; // piccola correzione all'indietro
    if (reduced.matches) return jump(target);
    cast(isNight(target));
    if (Math.abs(distance) < 0.01) phase = target;
    else trip = { start, distance, time: 0, duration: 1500 + Math.abs(distance) * 11000 };
    run();
    render();
  }

  // --- Ora reale. Alba e tramonto si calcolano da data e fuso orario, senza chiedere la posizione:
  // latitudine dell'Italia centrale, quindi le stagioni tornano e lo scarto è di pochi minuti
  function sunTimes(date) {
    const january = new Date(date.getFullYear(), 0, 1).getTimezoneOffset();
    const july = new Date(date.getFullYear(), 6, 1).getTimezoneOffset();
    const standard = -Math.max(january, july);             // minuti dal fuso di Greenwich, senza ora legale
    const summer = -date.getTimezoneOffset() - standard;   // 60 con l'ora legale
    const longitude = standard === 60 ? 12.5 : standard / 4;
    const day = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()) - new Date(date.getFullYear(), 0, 1)) / 864e5) + 1;
    const b = 2 * Math.PI * (day - 81) / 364;
    const equation = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
    const tilt = 23.45 * Math.PI / 180 * Math.sin(2 * Math.PI * (284 + day) / 365);
    const latitude = 42 * Math.PI / 180;
    const cos = (Math.sin(-0.833 * Math.PI / 180) - Math.sin(latitude) * Math.sin(tilt)) / (Math.cos(latitude) * Math.cos(tilt));
    const half = Math.acos(Math.max(-1, Math.min(1, cos))) * 720 / Math.PI;
    const noon = 720 + standard - longitude * 4 - equation + summer;
    return { sunrise: noon - half, sunset: noon + half }; // minuti dalla mezzanotte
  }

  function phaseAt(date = new Date()) {
    const { sunrise, sunset } = sunTimes(date);
    const now = date.getHours() * 60 + date.getMinutes();
    // Momenti della giornata e fase corrispondente; in mezzo si passa gradualmente
    const steps = [
      [sunset + 45 - 1440, 0.62], [sunrise - 45, 0.88], [sunrise + 15, 1.13], [sunset - 60, 1.42],
      [sunset, 1.5], [sunset + 45, 1.62], [sunrise - 45 + 1440, 1.88]
    ];
    const i = Math.max(1, steps.findIndex(([minute]) => now < minute));
    const [fromTime, from] = steps[i - 1];
    const [toTime, to] = steps[i];
    // La notte riparte da 0.62, mentre gli altri passi proseguono oltre 1
    return (from + (to - from) * (now - fromTime) / (toTime - fromTime)) % 1;
  }

  // Mostra l'ora vera. La prima volta fa vedere il percorso che porta fin lì
  function clock() {
    followsClock = true;
    const target = phaseAt();
    if (!introDone && !reduced.matches) {
      introDone = true;
      jump(target - 0.32);
      ready.then(() => { if (followsClock) travel(phaseAt()); });
    } else travel(target);
  }
  const syncClock = () => { if (followsClock && introDone) travel(phaseAt()); };
  setInterval(syncClock, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncClock(); });

  // --- Immagini. Prima si carica il codice, così i pulsanti rispondono subito: intanto si vede
  // un'anteprima sfocata, già dentro lo stile. Poi arriva per primo lo sfondo dell'ora attuale
  root.classList.toggle("dark", Math.sin(2 * Math.PI * phaseAt()) < 0);
  const ready = new Promise(resolve => {
    addEventListener("DOMContentLoaded", async () => {
      const load = async node => {
        node.src = node.dataset.src;
        await node.decode().catch(() => {});
        node.classList.add("loaded");
      };
      const scenes = [...root.querySelectorAll(".village-day, .village-night")];
      if (root.classList.contains("dark")) scenes.reverse();
      await load(scenes[0]);
      sheet.src = "img/villaggio/personaggi.webp";
      poses.src = "img/villaggio/strega.webp";
      await Promise.all([load(scenes[1]), load(lamp.querySelector("img")), ...actors.filter(me => me.still).map(me => load(me.still)), sheet.decode().catch(() => {}), poses.decode().catch(() => {})]);
      drawActors(true);
      resolve();
    });
  });

  measure();
  addEventListener("resize", measure);
  return {
    set(value, live) { followsClock = false; introDone = true; jump(value, live); },
    animateTo(value) { followsClock = false; introDone = true; travel(value); },
    clock,
    phaseAt
  };
})();
