// sounds.js: ululato e gallo sono registrazioni vere di pubblico dominio,
// il sottofondo inquietante è generato al momento.
const Sounds = (() => {
  const COMMONS = "https://upload.wikimedia.org/wikipedia/commons/transcoded/";
  const CLIPS = {
    howl: { src: COMMONS + "8/87/Wolf_howls.ogg/Wolf_howls.ogg.mp3", from: 0, length: 10, gain: 5 },   // US Fish and Wildlife Service
    rooster: { src: COMMONS + "0/0d/Medium_rooster_crowing.ogg/Medium_rooster_crowing.ogg.mp3", from: 1.5, length: 6, gain: 1.2 } // alys, pdsounds.org
  };
  const loaded = {};
  const playing = {};
  let ctx = null;
  let ambience = null;

  // Va chiamata durante un tocco, altrimenti il telefono blocca l'audio
  function audio() {
    if (!ctx) {
      // Su iPhone fa sentire i suoni anche con la modalità silenziosa
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* non supportato */ }
      ctx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (ctx.state !== "running") ctx.resume();
    return ctx;
  }

  function stopClip(name) {
    const { source, volume } = playing[name];
    delete playing[name];
    volume.gain.cancelScheduledValues(ctx.currentTime);
    volume.gain.setTargetAtTime(0, ctx.currentTime, 0.12);
    source.stop(ctx.currentTime + 0.6);
  }

  // Riproduce un estratto e lo sfuma alla fine. Un secondo tocco lo ferma.
  async function clip(name) {
    const { src, from, length, gain } = CLIPS[name];
    const c = audio();
    if (playing[name]) return stopClip(name);
    try {
      loaded[name] = loaded[name] || await c.decodeAudioData(await (await fetch(src)).arrayBuffer());
    } catch (err) {
      console.error("Suono non caricato:", err);
      return toast("Suono non disponibile. Controlla la connessione.");
    }
    if (playing[name]) return;
    const source = c.createBufferSource();
    const volume = c.createGain();
    const limiter = c.createDynamicsCompressor();
    source.buffer = loaded[name];
    volume.gain.setValueAtTime(gain, c.currentTime);
    volume.gain.setValueAtTime(gain, c.currentTime + length - 2);
    volume.gain.linearRampToValueAtTime(0, c.currentTime + length);
    source.connect(volume).connect(limiter).connect(c.destination);
    source.start(0, from, length);
    source.onended = () => { if (playing[name]?.source === source) delete playing[name]; };
    playing[name] = { source, volume };
  }

  function impulse(c, seconds) {
    const buffer = c.createBuffer(2, c.sampleRate * seconds, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3;
    }
    return buffer;
  }

  // Note vicine e stonate che respirano, più lamenti lontani a intervalli irregolari.
  // Le frequenze restano sopra i 100 Hz perché i telefoni non riproducono i bassi profondi.
  function startAmbience() {
    if (ambience) return;
    const c = audio();
    const master = c.createGain();
    master.gain.setValueAtTime(0.0001, c.currentTime);
    master.gain.exponentialRampToValueAtTime(0.8, c.currentTime + 4);
    const limiter = c.createDynamicsCompressor();
    master.connect(limiter).connect(c.destination);
    const hall = c.createConvolver();
    hall.buffer = impulse(c, 5);
    hall.connect(master);
    const nodes = [];

    const breathe = (param, base, depth, hz) => {
      const lfo = c.createOscillator();
      const amount = c.createGain();
      param.value = base;
      lfo.frequency.value = hz;
      amount.gain.value = depth;
      lfo.connect(amount).connect(param);
      lfo.start();
      nodes.push(lfo);
    };
    [[110, "sawtooth", 0.07, 0.05], [116.5, "sawtooth", 0.055, 0.037], [155.6, "triangle", 0.1, 0.061],
     [220.7, "sine", 0.07, 0.083], [233.1, "sine", 0.055, 0.047], [311.1, "sine", 0.03, 0.029]]
      .forEach(([hz, type, level, rate]) => {
        const osc = c.createOscillator();
        const filter = c.createBiquadFilter();
        const gain = c.createGain();
        osc.type = type;
        osc.frequency.value = hz;
        filter.type = "lowpass";
        breathe(filter.frequency, 420, 220, rate * 1.3);
        breathe(gain.gain, level, level * 0.8, rate);
        breathe(osc.detune, 0, 14, rate * 0.7);
        osc.connect(filter).connect(gain);
        gain.connect(master);
        gain.connect(hall);
        osc.start();
        nodes.push(osc);
      });

    const wail = () => {
      if (!ambience) return;
      const t = c.currentTime + 0.05;
      const osc = c.createOscillator();
      const gain = c.createGain();
      const start = [466, 494, 622, 740][Math.floor(Math.random() * 4)];
      osc.frequency.setValueAtTime(start, t);
      osc.frequency.linearRampToValueAtTime(start * (Math.random() < 0.5 ? 0.92 : 1.06), t + 4);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.05, t + 1.8);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 4.5);
      osc.connect(gain).connect(hall);
      osc.start(t);
      osc.stop(t + 4.6);
      ambience.timer = setTimeout(wail, 6000 + Math.random() * 9000);
    };
    ambience = { master, limiter, nodes };
    ambience.timer = setTimeout(wail, 5000);
  }

  function stopAmbience() {
    if (!ambience) return;
    const { master, limiter, nodes, timer } = ambience;
    ambience = null;
    clearTimeout(timer);
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.6);
    nodes.forEach(node => node.stop(ctx.currentTime + 4));
    setTimeout(() => limiter.disconnect(), 4500);
  }

  function stopAll() {
    stopAmbience();
    Object.keys(playing).forEach(stopClip);
  }

  return {
    // Restituisce true mentre un suono è in riproduzione
    isPlaying: name => !!playing[name],
    howl: () => clip("howl"),
    rooster: () => clip("rooster"),
    startAmbience, stopAmbience, stopAll,
    isAmbience: () => !!ambience
  };
})();
