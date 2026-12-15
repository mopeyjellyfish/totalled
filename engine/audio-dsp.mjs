// Runs on the audio thread. No network samples, object creation, trigonometry
// or Web Audio graph changes in the sample loop. Input is a short control
// packet from the fixed-step simulation, never a reference to its memory.
const TAU = Math.PI * 2;
const clamp = (x) => Math.min(1, Math.max(0, x));
const sine = new Float32Array(4096);
for (let i = 0; i < sine.length; i++) sine[i] = Math.sin((TAU * i) / 4096);
const sin = (cycles) => sine[(cycles * 4096) & 4095];

// Damped modes in the manifold, sheet metal and ground. Each transient
// deposits energy in an already running mode rather than spawning a node.
class Mode {
  constructor(rate, hz, decay) {
    if (hz) this.configure(rate, hz, decay);
  }
  configure(rate, hz, decay) {
    const w = (TAU * hz) / rate,
      r = Math.exp(-1 / (rate * decay));
    this.prev = this.older = 0;
    this.g = Math.sin(w);
    this.a = 2 * Math.cos(w) * r;
    this.b = r * r;
  }
  hit(x) {
    const next = this.a * this.prev - this.b * this.older + x * this.g;
    this.older = this.prev;
    this.prev = next;
    return next;
  }
}

// Resonators and bank accents follow the six registry exhaust tunings.
// Relative weights are calibrated from broad frequency bands, never PCM.
// [firing pattern, pipe, collector, intake, rasp centre, pipe gain,
// collector gain, intake gain, rasp gain, noise, colour, output trim]
const voices = {
  // Rook, short turbo four with a bright intake howl.
  46: [[1, 0.88, 0.95, 0.81], 136, 266, 403, 911, 0.042, 0.4, 0.6, 0.81, 0.37, 0.61, 1.04],
  // Ironclad, high-flow dual pipes on separate banks.
  34: [[1, 0.29, 0.85, 0.92, 0.34, 1, 0.51, 0.36], 97, 194, 366, 680, 0.281, 0.46, 0.38, 0.5, 0.74, 0.72, 0.94],
  // Sierra, longer headers with a muted turbo collector.
  28: [[1, 0.61, 0.95, 0.98, 0.59, 0.88, 0.58, 0.63], 82, 183, 258, 614, 0.53, 0.5, 0.3, 0.604, 0.17, 0.27, 0.91],
  // Dune Viper, naturally aspirated flat six with alternating banks.
  56: [[1, 0.64, 0.94, 0.67, 0.98, 0.61], 145, 266, 412, 740, 0.45, 0.42, 0.23, 0.353, 0.125, 0.28, 0.97],
  // Bison, big block with an uneven idle and deep cross-plane pulses.
  26: [[1, 0.23, 0.89, 0.98, 0.22, 0.95, 0.28, 0.36], 88, 165, 303, 657, 0.47, 0.47, 0.25, 0.29, 0.48, 0.55, 0.98],
  // Valkyrie, short secondary runners, strong upper harmonics under load.
  52: [[1, 0.81, 0.93, 0.82, 0.91, 0.8], 110, 211, 566, 1180, 0.53, 0.442, 0.4, 0.8, 1.3, 0.8, 0.73],
};
// Loaded exercise, same crank and resonant frequencies. Gains correspond
// to pipe, collector, inlet and upper modes, noise, bandwidth and trim.
// Blend continuously from the free-rev signature as throttle opens.
const loaded = {
  46: [0.035, 0.52, 0.65, 0.19, 0.72, 0.78, 1.06],
  34: [0.068, 0.52, 0.44, 0.6, 0.97, 0.78, 1.07],
  28: [0.48, 0.53, 0.32, 0.41, 0.13, 0.23, 0.92],
  56: [1.22, 0.29, 0.24, 0.44, 0.34, 0.42, 0.96],
  26: [0.045, 0.76, 0.43, 0.42, 0.2, 0.38, 1.06],
  52: [0.64, 0.72, 0.14, 0.07, 0.036, 0.18, 0.91],
};
// A four-stroke cycle is 720 degrees. Pulse strength follows which bank
// feeds the near tailpipe. A single crank clock keeps the orders phase locked.
class Engine {
  constructor(rate, index) {
    this.rate = rate;
    this.pipe = new Mode(rate);
    this.collector = new Mode(rate);
    this.throat = new Mode(rate);
    this.snarl = new Mode(rate);
    this.phase = index * 0.13;
    this.cylinder = index;
    this.rpm = 870;
    this.drive = this.gain = this.pan = this.envelope = this.low = this.intake = 0;
    this.jitter = 1;
    this.blocked = this.filtered = 0;
    this.returns = index ? new Reflections(rate, true) : null;
    this.eventInput = undefined;
    this.direct = this.cutoff = 0;
    this.configure(4, 46, 0.58);
  }
  configure(cylinders, pitch, rasp) {
    const fallback = cylinders === 8 ? 34 : cylinders === 6 ? 56 : 46;
    const profile = voices[pitch]?.[0].length === cylinders ? voices[pitch] : voices[fallback];
    const [
      bank,
      pipe,
      collector,
      throat,
      snarl,
      pipeGain,
      collectorGain,
      throatGain,
      snarlGain,
      noiseGain,
      colour,
      trim,
    ] = profile;
    this.bank = bank;
    this.pulse = 0;
    this.loaded = loaded[pitch] ?? loaded[fallback];
    this.pipeGain = pipeGain;
    this.collectorGain = collectorGain;
    this.throatGain = throatGain;
    this.snarlGain = snarlGain;
    this.noiseGain = noiseGain;
    this.trim = trim;
    this.rasp = rasp;
    this.pitch = pitch;
    this.pipe.configure(this.rate, pipe, 0.007);
    this.collector.configure(this.rate, collector, 0.004);
    this.throat.configure(this.rate, throat, 0.0028);
    this.snarl.configure(this.rate, snarl, 0.0016);
    this.loping = pitch === 26 ? 0.041 : pitch === 34 ? 0.028 : 0.014;
    this.filter = 1 - Math.pow(1 - colour, 48000 / this.rate);
    this.loadedFilter = 1 - Math.pow(1 - this.loaded[5], 48000 / this.rate);
    this.envelopeDecay = Math.exp(-500 / this.rate);
  }
  tune(rpm, load, gain, pan, k, damage = 0, leak = 0, coupled = true) {
    this.rpm += (rpm - this.rpm) * k;
    this.increment = (Math.max(220, this.rpm) * this.bank.length) / (120 * this.rate);
    this.drive += (load - this.drive) * k;
    const u = coupled ? clamp((this.drive - 0.18) / 0.57) * clamp((this.rpm - 1400) / 1000) : 0;
    const v = this.loaded;
    // Open twin pipes mix the two V8 banks more evenly under power.
    this.crossfeed = u * (this.pitch === 26 ? 0.56 : this.pitch === 34 ? 0.42 : 0);
    this.activePipe = this.pipeGain + u * (v[0] - this.pipeGain);
    this.activeCollector = this.collectorGain + u * (v[1] - this.collectorGain);
    this.activeInlet = this.throatGain + u * (v[2] - this.throatGain);
    this.activeSnarl = this.snarlGain + u * (v[3] - this.snarlGain);
    this.activeNoise = this.noiseGain + u * (v[4] - this.noiseGain);
    this.activeFilter = this.filter + u * (this.loadedFilter - this.filter);
    this.activeTrim = this.trim + u * (v[6] - this.trim);
    this.gain += (gain - this.gain) * k;
    this.pan += (pan - this.pan) * k;
    this.damage = damage;
    this.leak = leak;
    // These coefficients only change at control rate.
    this.inletMix = (0.38 + 0.62 * this.drive) * this.activeInlet;
    this.snarlMix = (0.18 + 0.82 * this.drive) * this.activeSnarl;
    this.noiseMix = 0.03 + this.activeNoise * this.rasp * this.drive + 0.14 * leak;
    this.idle = clamp((1700 - rpm) / 950);
    this.pulseScatter = 0.06 + 0.12 * this.idle;
    // On a closed throttle the wheels turn the V8. Retain the pumping
    // pulse but reduce combustion-driven harmonics relative to airflow.
    if (this.bank.length === 8 && coupled && this.drive < 0.16) {
      const coast = clamp((0.16 - this.drive) / 0.14) * clamp((this.rpm - 1100) / 400);
      this.activePipe *= 1 - 0.3 * coast;
      this.activeCollector *= 1 - 0.7 * coast;
      this.inletMix *= 1 - 0.86 * coast;
      this.snarlMix *= 1 - 0.9 * coast;
      this.noiseMix += (0.17 + 0.1 * this.noiseGain) * coast;
      this.pulseScatter += 0.5 * coast;
    }
    this.energy = 1 / Math.sqrt(Math.max(1, rpm / 2000));
  }
  // Keep the infrequent cylinder transition out of the per-sample
  // filter kernel. Misfires still advance the crank and consume jitter.
  fire(noise) {
    this.phase -= 1;
    this.cylinder = (this.cylinder + 1) % this.bank.length;
    this.jitter = 1 + noise * (0.002 + this.loping * this.idle + 0.055 * this.damage);
    const skip = noise < -1 + this.damage * 0.78;
    const pulse = skip
      ? 0
      : (this.bank[this.cylinder] + this.crossfeed * (0.75 - this.bank[this.cylinder])) *
        (1 + noise * this.pulseScatter);
    this.envelope = this.pulse = pulse;
    return pulse;
  }
  sample(noise) {
    this.phase += this.increment * this.jitter;
    const fire = this.phase >= 1 ? this.fire(noise) : 0;
    this.envelope *= this.envelopeDecay;
    const pressure = this.envelope * noise;
    const bark =
      this.activePipe * this.pipe.hit(fire) +
      this.activeCollector * this.collector.hit(fire) +
      this.inletMix * this.throat.hit(fire) +
      this.snarlMix * this.snarl.hit(fire);
    this.intake += (noise - this.intake) * 0.065;
    const inlet = this.drive * (0.34 * this.intake + 0.05 * pressure);
    const raw = bark + inlet + pressure * this.noiseMix;
    this.low += (raw - this.low) * this.activeFilter;
    return this.low * this.energy * this.gain * this.activeTrim;
  }
}

// Independent noise and resonances in each wheel arch and on each side
// of the roof. Short grains are triggered per metre or per second of rain.
class Side {
  constructor(rate, seed) {
    this.rate = rate;
    this.seed = seed;
    this.road = this.body = this.sand = this.wind = this.wet = this.leaf = 0;
    this.crunch = this.grains = this.squelch = this.tick = 0;
    this.brake = this.scrub = 0;
    this.rotor = new Mode(rate, seed===0x9e3779b9 ? 1730 : 1770, .0018);
    this.gravel = new Mode(rate, 2140, 0.0024);
    this.mud = new Mode(rate, 182, 0.011);
    this.ice = new Mode(rate, 3680, 0.001);
    this.snow = new Mode(rate, 685, 0.004);
    this.rain = new Mode(rate, 920, 0.004);
    this.roof = new Mode(rate, 385, 0.016);
    this.knock = new Mode(rate, 83, 0.024);
    this.bump = 0;
    this.levels = new Float32Array(9);
  }
  random() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return (x >>> 0) / 4294967296;
  }
  tune(input, offset, k, speed, slip, rain, inside, flow, gust, brake, corner) {
    this.brake += ((brake || 0) - this.brake) * k;
    this.scrub += ((corner || 0) - this.scrub) * k;
    for (let i = 0; i < 9; i++) {
      this.levels[i] += (input[offset + i] - this.levels[i]) * k;
    }
    const levels = this.levels;
    const road = levels[0],
      grass = levels[1],
      gravel = levels[2];
    const sand = levels[3],
      mud = levels[4],
      soil = levels[5];
    const snow = levels[6],
      water = levels[7],
      film = levels[8];
    const roll = clamp(speed / 18 + slip * 0.36);
    const velocity = clamp(speed / 36);
    // Loose material shears and ejects particles at the loaded outside
    // arch. Rubber sliding on a sealed road has a much narrower spectrum.
    this.scuff = this.scrub * (.088 * road + .037 * film + .13 * gravel +
      .098 * sand + .052 * mud + .067 * snow + .076 * soil + .048 * grass);
    this.aggregate = gravel + 0.4 * soil + 0.2 * grass;
    this.dirt = mud + 0.15 * soil;
    this.powder = snow;
    this.dryGain = roll * (0.014 * road + 0.057 * grass + 0.038 * gravel + 0.029 * soil + 0.13 * sand);
    this.roadGain =
      (1.2 + 0.8 * slip) *
      roll *
      (0.18 * road + 0.23 * grass + 0.3 * soil + 0.27 * gravel + 0.24 * sand + 0.14 * mud + 0.16 * snow);
    this.stoneRate = ((speed + slip * 5 + this.scrub * 10) * 3.8 * this.aggregate) / this.rate;
    this.snowRate = ((speed + slip * 3 + this.scrub * 6) * 6 * snow) / this.rate;
    this.mudRate = ((speed + slip * 4 + this.scrub * 5) * 1.4 * this.dirt) / this.rate;
    this.dropRate = (rain * (115 + velocity * 96)) / this.rate;
    this.spray = roll * (0.17 * water + 0.085 * film + 0.035 * mud);
    this.hiss = rain * (0.043 - 0.023 * inside);
    this.roofGain = 0.09 + 0.19 * inside;
    this.rolling = 0.016 + 0.054 * velocity;
    this.windGain = (flow * 0.65 + 0.38 * velocity * velocity) * gust;
  }
  sample() {
    const a = this.random() * 2 - 1,
      b = this.random() * 2 - 1;
    const dice = this.random();
    const stone = dice < this.stoneRate ? b : 0;
    const pellet = dice > 1 - this.snowRate ? a : 0;
    const clod = Math.abs(dice - 0.5) < 0.5 * this.mudRate ? a : 0;
    const drop = Math.abs(dice - 0.75) < 0.5 * this.dropRate ? b : 0;
    this.crunch = this.crunch * 0.996 + Math.abs(pellet);
    this.grains = this.grains * 0.982 + Math.abs(stone);
    this.squelch = this.squelch * 0.998 + Math.abs(clod);
    this.tick = this.tick * 0.983 + Math.abs(drop);
    this.wind += (b - this.wind) * 0.009;
    this.leaf += (b - this.leaf) * 0.045;
    this.road += (a - this.road) * this.rolling;
    this.sand += (a - this.sand) * 0.37;
    this.wet += (b - this.wet) * 0.61;
    const pad = this.brake > .0001
      ? this.brake * (.062 * (a - this.road) + .022 * this.rotor.hit(b)) : 0;
    const contact = pad + this.road * this.roadGain + (this.sand - this.road) * (this.dryGain + this.scuff);
    const grit = this.gravel.hit(stone) * 0.17 + this.grains * a * 0.12;
    const sludge = this.mud.hit(clod) * 0.12 + this.squelch * (this.sand - this.road) * 0.14;
    const crystals =
      0.092 * this.snow.hit(pellet) + 0.065 * this.ice.hit(pellet) + this.crunch * (a - this.sand) * 0.084;
    const gust = this.wind * this.windGain + 0.035 * this.leaf;
    const rain = this.roofGain * (this.roof.hit(drop) * 0.59 + this.rain.hit(drop) * 0.45 + this.tick * b * 0.49);
    const thump = this.knock.hit(this.bump);
    this.bump = 0;
    return (
      contact + grit + sludge + crystals + gust + rain + thump + (this.wet - this.leaf) * (this.spray + this.hiss)
    );
  }
}

// One circular history for direct engine, drivetrain and impact signals.
// Interpolate the moving read heads at audio rate for both Doppler and
// smooth wall tracking. Positive channel weights keep mono playback useful.
export class Reflections {
  constructor(rate, rival = false) {
    this.rival = rival;
    this.rate = rate;
    this.buffer = new Float32Array(2 ** Math.ceil(Math.log2(rate * (rival ? 0.22 : 0.8))));
    this.mask = this.buffer.length - 1;
    this.index = this.left = this.right = 0;
    this.taps = Array.from({ length: rival ? 3 : 4 }, () => ({
      gain: 0,
      pan: 0,
      delay: 0,
      step: 0,
      k: 0,
      sample: 0,
    }));
    this.glass = Math.round(rate * 0.0034);
    this.dash = Math.round(rate * 0.0058);
    this.roof = Math.round(rate * 0.0111);
    this.active = 0;
  }
  clear() {
    this.buffer.fill(0);
    this.left = this.right = 0;
    for (const tap of this.taps) tap.sample = tap.gain = tap.delay = 0;
  }
  tune(paths, inside, count, k) {
    this.inside = this.rival ? 0 : inside;
    this.active = 0;
    for (let i = 0; i < this.taps.length; i++) {
      const tap = this.taps[i],
        b = 4 * i;
      const gain = paths?.[b + 1] ?? 0;
      tap.gain += ((1 - 0.64 * inside) * gain - tap.gain) * k;
      if (tap.gain < 0.0001) {
        tap.delay = tap.sample = 0;
        continue;
      }
      this.active = i + 1;
      const delay = Math.min(this.mask - 2, Math.max(1, this.rate * (paths?.[b] ?? 0)));
      // A car entering the path can change the cutoff by an octave in
      // one frame. Smooth colour along with level, except on a fresh tap.
      const cutoff = 1 - Math.exp((-TAU * (paths?.[b + 3] ?? 0)) / this.rate);
      tap.k += (cutoff - tap.k) * (tap.delay ? k : 1);
      if (!tap.delay || tap.gain < 0.00025) tap.delay = delay;
      tap.step = Math.max(-0.48, Math.min(0.48, ((delay - tap.delay) * k) / count));
      tap.pan += ((paths?.[b + 2] ?? 0) - tap.pan) * k;
    }
  }
  // Rival reflections have no cabin taps. Advance one tap through a whole
  // render quantum so its filter, pan and fractional step stay in registers.
  block(source, count, left, right) {
    const data = this.buffer,
      mask = this.mask,
      cursor = this.index;
    // Very large device quanta or a path near the end of the ring may
    // still need samples that a full-block write would overwrite.
    for (let j = 0; j < this.active; j++) {
      const t = this.taps[j];
      if (t.delay + Math.max(0, t.step * count) + count < mask) continue;
      for (let i = 0; i < count; i++) {
        this.sample(source[i]);
        left[i] = this.left;
        right[i] = this.right;
      }
      return;
    }
    for (let i = 0; i < count; i++) data[(cursor + i) & mask] = source[i];
    this.index = (cursor + count) & mask;
    left.fill(0, 0, count);
    right.fill(0, 0, count);
    for (let j = 0; j < this.active; j++) {
      const t = this.taps[j];
      if (t.gain < 0.0001) continue;
      const step = t.step,
        k = t.k,
        gain = t.gain;
      const panL = 1 - t.pan,
        panR = 1 + t.pan;
      let delay = t.delay,
        sample = t.sample;
      for (let i = 0; i < count; i++) {
        delay += step;
        const n = delay | 0;
        const f = delay - n;
        const at = cursor + i - n;
        const echo = data[at & mask] * (1 - f) + data[(at - 1) & mask] * f;
        sample += (echo - sample) * k;
        const pressure = sample * gain;
        left[i] += pressure * panL;
        right[i] += pressure * panR;
      }
      t.delay = delay;
      t.sample = sample;
    }
    this.left = left[count - 1];
    this.right = right[count - 1];
  }
  sample(source) {
    const data = this.buffer,
      mask = this.mask,
      cursor = this.index;
    data[cursor] = source;
    let l = 0,
      r = 0;
    for (let i = 0; i < this.active; i++) {
      const tap = this.taps[i];
      if (tap.gain < 0.0001) continue;
      tap.delay += tap.step;
      const n = tap.delay | 0;
      const f = tap.delay - n;
      const echo = data[(cursor - n) & mask] * (1 - f) + data[(cursor - n - 1) & mask] * f;
      tap.sample += (echo - tap.sample) * tap.k;
      const pressure = tap.sample * tap.gain;
      l += pressure * (1 - tap.pan);
      r += pressure * (1 + tap.pan);
    }
    if (this.inside > 0.0001) {
      const side = data[(cursor - this.glass) & mask],
        dash = data[(cursor - this.dash) & mask];
      const top = data[(cursor - this.roof) & mask];
      l += this.inside * (0.17 * side + 0.09 * dash + 0.058 * top);
      r += this.inside * (0.08 * side + 0.15 * dash + 0.069 * top);
    }
    this.left = l;
    this.right = r;
    this.index = (cursor + 1) & mask;
  }
}

// Approximate forces at eight firing positions in a two-turn cycle.
// The once- and twice-per-cycle terms give sidebands ±0.5 and ±1
// around order four without starting another crank oscillator.
const crossmemberWeights = [2, 1.354, 0.5, 0.646, 1, 0.646, 0.5, 1.354];
// Opposing mount impulses over a V8 firing cycle. These are signed
// timbre weights fitted to the Nelson Ledges recording.
// The alternating component carries order two into the cabin.
const rockingWeights = [1.54, -3.64, 1.04, -2.75, 0.85, 2.2, 2.76, -2.01];

// Accessory lines sit outside the combustion model. Belt drives track
// crank speed immediately. Exhaust-driven compressors have different
// spool and bleed times. Values are tunings, not donor-car specifications.
// [onset, span, attack, release, base Hz, sweep Hz, amplitude, valve decay]
const compressors = {
  46: [1950, 3300, .31, .135, 1150, 3310, .029, .103], // single turbo
  28: [1100, 2200, .42, .22, 720, 2370, .024, .053],   // truck
  52: [1550, 4100, .17, .092, 1360, 3450, .032, .074], // twin turbo
};

export class RaceMixer {
  constructor(rate) {
    this.rate = rate;
    this.reflections = new Reflections(rate);
    this.left = new Side(rate, 0x9e3779b9);
    this.right = new Side(rate, 0x7b46a71c);
    this.engine = new Engine(rate, 0);
    this.rivals = Array.from({ length: 6 }, (_, i) => new Engine(rate, i + 1));
    this.surface = new Float32Array(18);
    this.reserve(128);
    this.rocking = new Mode(rate, 170, 0.002);
    this.crossmember = new Mode(rate, 250, 0.009);
    this.shift = new Mode(rate, 146, 0.018);
    this.shiftClick = new Mode(rate, 1140, 0.006);
    this.shiftEnergy = this.valve = this.spool = this.fan = this.gears = this.scrub = 0;
    this.boost = this.squeal = this.cabin = this.outL = this.outR = this.gust = this.run = 0;
    this.noUpdate = 0;
    this.garage = true;
    this.loading = false;
    this.revTime = this.revDuration = this.chirp = 0;
    this.room = new Float32Array(Math.round(rate * 0.037));
    this.early = Math.round(rate * 0.014);
    this.late = 0;
    this.profile({ cylinders: 4, basePitchHz: 46, turboWhine: 0.72, exhaustRasp: 0.58 });
    this.set({
      rpm: 0,
      load: 0,
      speed: 0,
      inside: 0,
      slip: 0,
      running: false,
      rivals: [],
      wind: 0,
      rain: 0,
      health: 1,
      leak: 0,
      gear: 0,
    });
  }
  rev(launch) {
    if (this.revTime >= this.revDuration) {
      this.engine.phase = 0;
      this.engine.cylinder = 0;
      this.engine.rpm = 900;
    }
    this.revTime = 0;
    this.revDuration = launch ? 1.3 : 0.83;
  }
  profile(p) {
    this.rocking.prev = this.rocking.older = 0;
    this.mountLoad = this.crossmember.prev = this.crossmember.older = 0;
    // The study supplies the centre frequency. The coupling strengths
    // are mix choices because absolute sound pressure is uncalibrated.
    this.mountStrength = p.cylinders !== 8 ? 0 : p.basePitchHz === 28 ? 0.06 : p.basePitchHz === 26 ? 0.088 : 0.076;
    this.engine.configure(p.cylinders, p.basePitchHz, p.exhaustRasp);
    this.whine = p.turboWhine;
    this.boost = this.valve = this.spool = this.accessory = 0;
    this.compressor = compressors[p.basePitchHz];
    this.valveRelease = Math.exp(-1 / ((this.compressor?.[7] ?? .083) * this.rate));
    // The Ironclad's driven blower, the buggy's air cooling fan and
    // the van's low body resonance each follow a different crank order.
    this.order = p.basePitchHz === 34 ? 9.6 : p.basePitchHz === 56 ? 12.1 : 0;
    this.panel = p.basePitchHz === 26 ? new Mode(this.rate, 114, .012) : null;
  }
  set(frame) {
    if (frame.reset) {
      this.reflections.clear();
      for (const e of this.rivals) {
        e.returns.clear();
        e.filtered = e.gain = e.blocked = 0;
      }
    }
    if (frame.reset || this.garage || this.loading) {
      this.valve = this.shiftEnergy = 0;
      if (frame.reset) {
        this.boost = this.squeal = this.accessory = 0;
        for (const side of [this.left,this.right]) {
          side.brake = side.scrub = side.rotor.prev = side.rotor.older = 0;
        }
      }
    } else {
      const previous = this.frame;
      if (previous && previous.gear !== frame.gear && previous.running && frame.running) {
        this.shiftEnergy = 0.09 + 0.13 * previous.load;
        this.valve = 0.15 * this.boost;
      } else if (previous && previous.load - frame.load > 0.32) {
        this.valve = 0.17 * this.boost;
      }
      this.left.bump = Math.max(this.left.bump, frame.bumpL || 0);
      this.right.bump = Math.max(this.right.bump, frame.bumpR || 0);
    }
    if (frame.surface) this.surface.set(frame.surface);
    this.frame = frame;
    this.noUpdate = 0;
  }
  // Reuse double-precision planes. Only a change of device quantum can
  // grow these buffers. The old interleaved mix rounded only at output.
  reserve(count) {
    this.noiseL = new Float64Array(count);
    this.noiseR = new Float64Array(count);
    this.contactL = new Float64Array(count);
    this.contactR = new Float64Array(count);
    this.windL = new Float64Array(count);
    this.windR = new Float64Array(count);
    this.fleetL = new Float64Array(count);
    this.fleetR = new Float64Array(count);
    this.source = new Float64Array(count);
    this.echoL = new Float64Array(count);
    this.echoR = new Float64Array(count);
  }
  mixRivals(count, n) {
    if (count > this.noiseL.length) this.reserve(count);
    // Consume the two deterministic PRNGs in exactly the original order.
    for (let i = 0; i < count; i++) {
      this.noiseL[i] = this.left.random() * 2 - 1;
      this.noiseR[i] = this.right.random() * 2 - 1;
      this.contactL[i] = this.left.sample();
      this.contactR[i] = this.right.sample();
      // Stale rival voices can overlap the transition into the garage.
      this.windL[i] = this.left.wind;
      this.windR[i] = this.right.wind;
    }
    const l = this.fleetL,
      r = this.fleetR;
    l.fill(0, 0, count);
    r.fill(0, 0, count);
    for (let j = 0; j < n; j++) {
      const v = this.rivals[j];
      if (v.gain < 0.0002) continue;
      const noise = j % 2 ? this.noiseR : this.noiseL;
      const events = v.eventInput;
      const left = 1 - v.pan,
        right = 1 + v.pan;
      const rawVoice = this.source,
        echoL = this.echoL,
        echoR = this.echoR;
      for (let i = 0; i < count; i++) rawVoice[i] = v.sample(noise[i]) + (events?.[i] ?? 0);
      v.returns.block(rawVoice, count, echoL, echoR);
      let filtered = v.filtered;
      for (let i = 0; i < count; i++) {
        const raw = rawVoice[i];
        filtered += (raw - filtered) * v.cutoff;
        const sound = (raw + (filtered - raw) * v.blocked) * v.direct;
        l[i] += sound * left + echoL[i];
        r[i] += sound * right + echoR[i];
      }
      v.filtered = filtered;
    }
  }
  tuneRivals(f, rivalInputs, inside, count, k) {
    let n = 0;
    for (let i = 0; i < this.rivals.length; i++) {
      const e = this.rivals[i],
        b = i * 6,
        a = f.rivals;
      // Clear once when a voice goes dormant. Repeatedly clearing at the
      // edge of the 44 m audible radius would churn its entire delay line.
      if (!(a[b + 2] > 0.0002) && e.gain < 0.0002) {
        if (e.gain) {
          e.returns.clear();
          e.gain = e.filtered = e.blocked = 0;
        }
        continue;
      }
      if (a[b + 5] && a[b + 5] !== e.pitch) e.configure(a[b + 4], a[b + 5], 0.72);
      e.eventInput = rivalInputs?.[i + 1]?.[0];
      e.blocked += ((f.blocked?.[i] ?? 0) - e.blocked) * k;
      e.direct = 1 - 0.64 * e.blocked;
      e.cutoff = 1 - Math.exp((-TAU * (8200 * Math.pow(0.065, e.blocked))) / this.rate);
      e.returns.tune(f.rivalPaths?.[i], inside, count, k);
      e.tune(a[b] || 900, a[b + 1] || 0, a[b + 2] || 0, a[b + 3] || 0, k);
      if (e.gain > 0.0002) n = i + 1;
    }
    return n;
  }
  render(left, right, events, rivalInputs) {
    const f = this.frame,
      rate = this.rate,
      dt = left.length / rate;
    this.noUpdate += dt;
    // Fade the race if the browser is busy switching maps or tab focus.
    const live = !(this.loading || this.garage || this.noUpdate > 0.35);
    const k = 1 - Math.exp(-dt / 0.032);
    this.run += (Number(live) - this.run) * k;
    this.cabin += ((live ? f.inside : 0) - this.cabin) * (1 - Math.exp(-dt / 0.095));
    const inside = this.cabin;
    this.reflections.tune(f.returns, inside, left.length, k);
    // The same selected engine resonates in the garage, with two short
    // early reflections from the side and back walls.
    if (!this.garage) this.revDuration = 0;
    const rev = this.revTime < this.revDuration;
    const t = rev ? this.revTime / this.revDuration : 1;
    this.revTime += dt;
    const throttle = clamp((0.43 - t) * 10);
    const audition = rev ? clamp(t * 24) * clamp((1 - t) * 4) : 0;
    const load = rev ? throttle : f.load;
    const velocity = clamp(f.speed / 38);
    const rpm = rev
      ? 950 + (this.revDuration > 1 ? 4450 : 3200) * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.7)), 2)
      : Math.max(500, f.rpm);
    const power = (0.2 + 0.21 * load + 0.052 * clamp(rpm / 6100)) * (1 + 0.3 * f.leak);
    this.engine.tune(
      rpm,
      load,
      rev ? 0.82 * power * audition : f.running && live ? power : 0,
      0,
      k,
      rev ? 0 : clamp((0.68 - f.health) * 1.7),
      f.leak,
      !rev && !!f.gear,
    );
    const c = this.compressor;
    const spinning = rev || (live && f.running);
    const boostTarget = c && spinning
      ? this.whine * clamp((rpm - c[0]) / c[1]) * (.09 + .91 * load) : 0;
    if (c) this.boost += (boostTarget - this.boost) * (1 - Math.exp(-dt / (boostTarget > this.boost ? c[2] : c[3])));
    const driven = this.order && spinning ? clamp((rpm-900)/4100) *
      (this.order===9.6 ? .033 * (.15+.85*load) : .019 * (.65+.35*load)) : 0;
    this.accessory += (driven - this.accessory) * k;
    this.squeal += (f.slip * 0.15 * (1 - 0.6 * f.rain) - this.squeal) * k;
    this.gust += dt * 0.24;
    const gust = 0.83 + 0.12 * sin(this.gust) + 0.05 * sin(this.gust * 1.67);
    const wind = live ? 0.055 + f.wind : this.loading ? 0 : 0.04;
    const rain = live ? f.rain : 0;
    this.left.tune(this.surface, 0, k, f.speed, f.slip, rain, inside, wind, gust, f.brakeL, f.scrubL);
    this.right.tune(this.surface, 9, k, f.speed, f.slip, rain, inside, wind, gust, f.brakeR, f.scrubR);
    // A distant bird call carries into still air and disappears under
    // tyre noise. In the garage only low ventilation rumble remains.
    const field = this.run * (1 - velocity) * (1 - rain) * (1 - 0.72 * inside) * (0.65 - 0.48 * wind);
    const garageAir = this.garage && !this.loading ? 0.052 : 0;
    const birdTime = (this.gust / 0.24) % 11.7;
    const chirpTime = birdTime % 0.28;
    const bird = birdTime < 0.84 ? field * 0.016 * clamp(chirpTime * 80) * clamp((0.15 - chirpTime) * 21) : 0;
    const pitch = 2450 + 400 * sin(this.gust) + 610 * sin(chirpTime * 5) + 140 * sin(birdTime * 23);
    const cutoff = 0.98 - 0.73 * inside;
    // The Rook's insulated cabin favours structure-borne firing orders
    // over the open exhaust. See the paired RPM sweep in audio-studio.md.
    const engine = this.engine;
    const transmission = engine.pitch === 46 ? inside : 0;
    // As firing frequency crosses 130 Hz, upper harmonics become
    // more audible through the firewall. Blend over a broad RPM band.
    const rise = clamp((engine.rpm - 3750) / 700);
    // The two sixes carry the alternating banks through the mounts at
    // order 1.5. The common firing order (3) builds faster with throttle.
    // Dune's open cabin also passes more of the airborne exhaust.
    const six = engine.bank.length === 6 ? inside : 0;
    const dune = engine.pitch === 56;
    const bankGain = six * engine.gain * (dune ? 0.225 : 0.20);
    const firing = 0.35 + 0.79 * engine.drive;
    const rasp = 0.08 + (dune ? 0.47 : 0.40) * engine.drive;
    // Above 3,700 RPM under power the V8 cabin carries less direct
    // exhaust and more vibration from the engine rocking on its mounts.
    const rock = this.mountStrength && f.gear && live
      ? inside * clamp((engine.drive - 0.5) / 0.3) * clamp((engine.rpm - 3700) / 450)
      : 0;
    const rockingGain = rock * engine.gain * (engine.pitch === 34 ? 0.32 : 0.4);
    if (!rockingGain) this.rocking.prev = this.rocking.older = 0;
    const dryMotor = 1 - 0.46 * rock - transmission * (0.74 - 0.15 * rise) - six * (dune ? 0.45 : 0.50);
    const mountGain = transmission * engine.gain * (0.17 + 0.09 * engine.drive) * (1 - 0.38 * rise);
    const secondary = 0.18 + 0.45 * rise;
    // Gearbox vibration enters the cabin through a structural mode near
    // 250 Hz. Excitation follows torque demand and decays on a lift.
    const driveMount = f.gear ? this.mountStrength * inside * engine.gain * engine.drive : 0;
    this.mountLoad += (driveMount - this.mountLoad) * k;
    if (this.mountLoad < 1e-6) this.mountLoad = this.crossmember.prev = this.crossmember.older = 0;
    const gearbox = this.mountLoad;
    const gearHz = 70 + rpm * (f.gear < 0 ? 0.23 : 0.104);
    const blowerHz = c ? c[4] + this.boost * c[5] : engine.rpm * this.order / 60;
    const accessory = c ? this.boost * c[6] : this.accessory;
    const panel = this.panel;
    const panelMix = .016 + .054 * inside;
    const tyreHz = (500 + f.slip * 350 + velocity * 130) * (1 + .19 * (f.treadWear || 0));
    const n = this.tuneRivals(f, rivalInputs, inside, left.length, k);
    const slipTone = 0.5 * (this.surface[0] + this.surface[9] + 0.48 * (this.surface[8] + this.surface[17]));
    const valveRelease = this.valveRelease;
    const gearLevel = (0.011 + 0.013 * inside + 0.026 * Number(f.gear < 0)) * clamp(f.speed / 8);
    if (n) this.mixRivals(left.length, n);
    for (let i = 0; i < left.length; i++) {
      const x = n ? this.noiseL[i] : this.left.random() * 2 - 1;
      if (!n) this.right.random();
      this.spool += blowerHz / rate;
      this.gears += gearHz / rate;
      this.scrub += (tyreHz + 20 * x) / rate;
      this.fan += (x - this.fan) * 0.22;
      const tone = accessory * (sin(this.spool) + this.fan);
      const voice = tone + (engine.pitch===52 ? .38 * accessory * sin(this.spool*1.034) : 0);
      const gear = gearLevel * (sin(this.gears) + 0.32 * sin(this.gears * 2));
      const gearChange = this.shift.hit(this.shiftEnergy) + this.shiftClick.hit(this.shiftEnergy) * 0.63;
      this.shiftEnergy = 0;
      const air = this.valve * (x - this.fan);
      this.valve *= valveRelease;
      const tyre =
        this.squeal * slipTone * (0.33 * sin(this.scrub) + 0.17 * sin(this.scrub * 1.47) + 0.77 * (x - this.fan));
      const previousPhase = engine.phase;
      const motor = engine.sample(x);
      // The pulse changes near zero crossings and drops out on a misfire.
      let mount = 0;
      if (mountGain) mount = mountGain * engine.pulse * (sin(engine.phase) + secondary * sin(2 * engine.phase));
      else if (bankGain) {
        const bank = engine.cylinder & 1 ? -1 : 1;
        const phase = engine.phase;
        const alternating = sin(phase * 0.5) + rasp * sin(phase * 1.5);
        mount = bankGain * engine.pulse * (bank * alternating + firing * sin(phase));
      } else if (gearbox) {
        const fired = engine.phase < previousPhase;
        const strike = fired ? engine.pulse * crossmemberWeights[engine.cylinder] : 0;
        mount = this.crossmember.hit(gearbox * strike);
        if (rockingGain) {
          const kick = fired ? engine.pulse * rockingWeights[engine.cylinder] : 0;
          mount += rockingGain * this.rocking.hit(kick);
        }
      }
      const resonance = panel ? panelMix * panel.hit(engine.phase < previousPhase ? engine.pulse * engine.gain : 0) : 0;
      const player = dryMotor * motor + mount + voice + resonance + gear + gearChange + air + tyre;
      const l = n ? this.fleetL[i] : 0,
        r = n ? this.fleetR[i] : 0;
      if (this.run > 0.0001) this.reflections.sample(player + (events?.[i] ?? 0));
      this.chirp += pitch / rate;
      const call = bird * sin(this.chirp);
      const early = this.room[this.early],
        late = this.room[this.late];
      const revSound = rev ? motor + voice * audition + resonance : 0;
      this.room[this.late] = revSound + 0.22 * late;
      if (++this.late >= this.room.length) this.late = 0;
      if (++this.early >= this.room.length) this.early = 0;
      const a =
        (player + l + this.reflections.left + (n ? this.contactL[i] : this.left.sample())) * this.run +
        call +
        (n ? this.windL[i] : this.left.wind) * garageAir +
        revSound +
        early * 0.31;
      const b =
        (player + r + this.reflections.right + (n ? this.contactR[i] : this.right.sample())) * this.run +
        0.57 * call +
        (n ? this.windR[i] : this.right.wind) * garageAir +
        revSound +
        late * 0.26;
      this.outL += (a - this.outL) * cutoff;
      this.outR += (b - this.outR) * cutoff;
      left[i] = this.outL;
      right[i] = this.outR;
    }
  }
}

// True look-ahead brickwall limiter (-1.0 dBFS ceiling, 4 ms stereo look-ahead,
// smooth exponential release, zero allocations in render). Replaces harsh
// master tanh waveshapers so simultaneous crashes + thunder stay punchy and clean.
export class LookaheadLimiter {
  constructor(rate, { ceiling = 0.89125, lookaheadSec = 0.004, releaseSec = 0.11 } = {}) {
    this.rate = rate;
    this.ceiling = ceiling;
    this.delayLen = Math.max(8, Math.round(rate * lookaheadSec));
    this.bufL = new Float32Array(this.delayLen);
    this.bufR = new Float32Array(this.delayLen);
    this.peakRing = new Float32Array(this.delayLen);
    this.idx = 0;
    this.env = 1.0;
    this.attackCoeff = 1 - Math.exp(-1 / Math.max(1, this.delayLen * 0.45));
    this.releaseCoeff = 1 - Math.exp(-1 / Math.max(1, rate * releaseSec));
    this.minGain = 1.0;
  }
  reset() {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.peakRing.fill(0);
    this.idx = 0;
    this.env = 1.0;
    this.minGain = 1.0;
  }
  processBlock(inL, inR, outL, outR) {
    const n = outL.length;
    const len = this.delayLen;
    const bufL = this.bufL, bufR = this.bufR, ring = this.peakRing;
    const ceil = this.ceiling, atk = this.attackCoeff, rel = this.releaseCoeff;
    let idx = this.idx, env = this.env, minG = 1.0;
    for (let i = 0; i < n; i++) {
      const xl = inL ? inL[i] : 0;
      const xr = inR ? inR[i] : xl;
      const dl = bufL[idx];
      const dr = bufR[idx];
      bufL[idx] = xl;
      bufR[idx] = xr;
      ring[idx] = Math.max(Math.abs(xl), Math.abs(xr));
      if (++idx >= len) idx = 0;

      // Exact sliding window max over the look-ahead buffer (~192 samples at 48 kHz)
      let winPeak = 0;
      for (let k = 0; k < len; k++) {
        const p = ring[k];
        if (p > winPeak) winPeak = p;
      }
      const target = winPeak > ceil ? ceil / winPeak : 1.0;
      if (target < env) env += (target - env) * atk;
      else env += (target - env) * rel;
      // Instant safety clamp in case a single-sample impulse exceeds ceiling even after smoothing
      const samplePeak = Math.max(Math.abs(dl), Math.abs(dr));
      const g = samplePeak * env > ceil ? ceil / samplePeak : env;
      if (g < minG) minG = g;
      outL[i] = dl * g;
      if (outR) outR[i] = dr * g;
    }
    this.idx = idx;
    this.env = env;
    this.minGain = minG;
  }
}

// Gameplay feeds recorded sources to the acoustic model. Input zero is
// already audible on the dry buses, so only its reflections are returned.
// Each rival has a separate mono input with its own screening and delay paths.
export class RecordedRaceMixer {
  constructor(rate) {
    this.rate = rate;
    this.player = new Reflections(rate);
    this.rivals = Array.from({ length: 6 }, () => ({
      returns: new Reflections(rate, true), blocked: 0, filtered: 0, pan: 0, active: false,
    }));
    this.frame = null;
  }

  set(frame) {
    if (!frame || frame.reset) {
      this.player.clear();
      for (const v of this.rivals) {
        v.returns.clear();
        v.active = false;
        v.blocked = v.filtered = v.pan = 0;
      }
    }
    this.frame = frame;
  }

  render(left, right, inputs) {
    const f = this.frame;
    left.fill(0);
    right.fill(0);
    if (!f) return;
    const count = left.length;
    const k = 1 - Math.exp(-count / (this.rate * 0.032));
    const player = inputs[0]?.[0];
    this.player.tune(f.returns, f.inside, count, k);
    for (let i = 0; i < count; i++) {
      this.player.sample(player?.[i] ?? 0);
      left[i] = this.player.left;
      right[i] = this.player.right;
    }
    for (let j = 0; j < this.rivals.length; j++) {
      const samples = inputs[j + 1]?.[0];
      const v = this.rivals[j];
      if (!samples || !f.rivals[j * 6 + 2]) {
        if (v.active) v.returns.clear();
        v.active = false;
        v.filtered = 0;
        continue;
      }
      const kPan = v.active ? k : 1;
      v.active = true;
      v.blocked += (f.blocked[j] - v.blocked) * kPan;
      v.pan += (f.rivals[j * 6 + 3] - v.pan) * kPan;
      const cutoff = 1 - Math.exp(-TAU * 8200 * Math.pow(0.065, v.blocked) / this.rate);
      v.returns.tune(f.rivalPaths[j], f.inside, count, k);
      for (let i = 0; i < count; i++) {
        const raw = samples[i];
        v.filtered += (raw - v.filtered) * cutoff;
        const direct = (raw + (v.filtered - raw) * v.blocked) * (1 - 0.64 * v.blocked);
        v.returns.sample(raw);
        left[i] += direct * (1 - v.pan) + v.returns.left;
        right[i] += direct * (1 + v.pan) + v.returns.right;
      }
    }
  }
}

if (typeof registerProcessor === 'function') {
  class RaceSound extends AudioWorkletProcessor {
    constructor() {
      super();
      this.mix = new RecordedRaceMixer(sampleRate);
      this.port.onmessage = ({ data }) => {
        if (data.type === 'frame') this.mix.set(data);
        if (data.type === 'scene') this.mix.set(null);
      };
    }
    process(inputs, outputs) {
      const [l, r] = outputs[0];
      if (l && r) this.mix.render(l, r, inputs);
      return true;
    }
  }
  registerProcessor('totalled-race-mixer', RaceSound);

  class LookaheadLimiterProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.limiter = new LookaheadLimiter(sampleRate, { ceiling: 0.89125, lookaheadSec: 0.004, releaseSec: 0.11 });
    }
    process(inputs, outputs) {
      const inp = inputs[0];
      const out = outputs[0];
      if (!out || !out[0]) return true;
      const inL = inp?.[0];
      const inR = inp?.[1] ?? inL;
      this.limiter.processBlock(inL, inR, out[0], out[1]);
      return true;
    }
  }
  registerProcessor('totalled-lookahead-limiter', LookaheadLimiterProcessor);
}

// Both overlapping windows share crank phase. Choose an integer pulse offset
// per window, then interpolate adjacent recorded RPMs at that same phase.
// Windows never restart when pedal position or gear changes.
export class RecordedMotor {
  constructor(rate, bank) {
    this.samples = bank.samples;
    this.anchors = bank.rpm;
    this.order = bank.pulsesPerRev;
    this.span = Math.round(bank.regionSeconds * rate);
    this.coastOffset = this.span * this.anchors.length;
    this.rate = rate;
    this.hop = Math.round(rate * .032);
    this.window = new Float32Array(this.hop);
    for (let i = 0; i < this.hop; i++) this.window[i] = .5 - .5 * Math.cos(Math.PI * i / this.hop);
    this.a = { lo: {}, hi: {}, air: 0 };
    this.b = { lo: {}, hi: {}, air: 0 };
    this.intakeStart = 2 * this.coastOffset;
    this.cutStart = this.intakeStart + this.span;
    this.hasIntake = bank.intake && this.samples.length >= this.cutStart - 2;
    this.cutLength = bank.cutRegions * this.span;
    this.hasCut = this.hasIntake && this.cutLength > 0 && this.samples.length >= this.cutStart + this.cutLength - 2;
    this.bite = 0;
    this.cutRearm = Math.round(.16 * rate);
    this.cutQuiet = this.cutRearm;
    this.cutEntryRpm = 0;
    this.cutPosition = this.cutTake = this.cutAge = this.cutLevel = 0;
    this.cutAlpha = 1 - Math.exp(-1 / (rate * .004));
    this.alpha = 1 - Math.exp(-1 / (rate * .010));
    this.seed = 17;
    this.rpm = this.phase = this.age = this.level = this.coast = 0;
    this.active = false;
  }

  cursor(head, index, speed) {
    const base = this.anchors[index];
    const period = this.rate * 60 / (base * this.order);
    const advance = this.hop * this.rpm * speed / base;
    // Protect the encoded region's faded edges even when pitch rises.
    const room = Math.max(0, Math.floor((.43 * this.span - advance) / period));
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    const offset = Math.floor(this.seed / 4294967296 * (2 * room + 1)) - room;
    head.start = index * this.span;
    head.pos = head.start + .5 * this.span +
      (this.phase + offset - Math.round(this.phase + advance / period)) * period;
    head.step = 1 / base;
  }

  start(grain, speed) {
    const anchors = this.anchors;
    let i = 0;
    while (i + 2 < anchors.length && this.rpm > anchors[i+1]) i++;
    grain.mix = Math.min(1, Math.max(0, (this.rpm - anchors[i]) / (anchors[i+1] - anchors[i])));
    this.cursor(grain.lo, i, speed);
    this.cursor(grain.hi, i + 1, speed);
    if (this.hasIntake) {
      // Intake noise has no crank phase. Vary its entry independently
      // of the exhaust, leaving room for a full two-hop window.
      this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
      grain.air = this.intakeStart + this.span * (.05 + .5 * this.seed / 4294967296);
    }
  }

  interpolate(p) {
    const i = Math.floor(p);
    return this.samples[i] + (p - i) * (this.samples[i + 1] - this.samples[i]);
  }

  cutSample(cut, speed) {
    // Only accent entry. A second engine looping under a held note beats
    // against the crank. Brief dips in cut strength must not retrigger it.
    if (this.cutQuiet === this.cutRearm) {
      if (cut < .25) return 0;
      this.cutEntryRpm = this.rpm;
      this.cutQuiet = this.cutLevel = 0;
      this.cutAge = 2 * this.hop;
      this.cutPosition = this.cutStart + this.hop + this.cutTake * this.cutLength / 5;
      this.cutTake = (this.cutTake + 1) % 4;
    } else {
      // A slow bounce can clear the cut for longer than the debounce.
      // Require a lift or a real fall in RPM before another entry accent.
      const released = this.bite < .35 || this.rpm < .94 * this.cutEntryRpm;
      this.cutQuiet = cut <= .05 && released ? this.cutQuiet + 1 : 0;
    }
    if (!this.cutAge) return 0;
    this.cutLevel += (cut - this.cutLevel) * this.cutAlpha;
    const i = --this.cutAge;
    const envelope = this.window[i < this.hop ? i : 2 * this.hop - 1 - i];
    const value = this.interpolate(this.cutPosition);
    this.cutPosition += Math.min(2, speed);
    return .12 * this.cutLevel * envelope * value;
  }

  read(head, rpm) {
    const p = head.pos;
    head.pos += rpm * head.step;
    const i = Math.floor(p);
    if (i < head.start || i + 1 >= head.start + this.span) return 0;
    const j = i + this.coastOffset;
    const s = this.samples;
    const drive = s[i] + (p - i) * (s[i + 1] - s[i]);
    const coast = s[j] + (p - i) * (s[j + 1] - s[j]);
    return drive + this.coast * (coast - drive);
  }

  sample(grain, rpm) {
    const a = this.read(grain.lo, rpm);
    return a + grain.mix * (this.read(grain.hi, rpm) - a);
  }

  render(out, target, load, gain, speed, bite = 0, cut = 0, intake = null) {
    if (gain < .0001 && this.level < .0001) {
      this.active = false;
      intake?.fill(0);
      out.fill(0);
      return;
    }
    const coast = Math.max(0, Math.min(1, -load * 3));
    if (!this.active) {
      this.active = true;
      this.rpm = target;
      this.coast = coast;
      this.bite = this.cutAge = 0;
      this.cutQuiet = this.cutRearm;
      this.age = 0;
      this.start(this.a, speed);
      this.start(this.b, speed);
    }
    for (let i = 0; i < out.length; i++) {
      this.rpm += (target - this.rpm) * this.alpha;
      this.level += (gain - this.level) * this.alpha;
      this.coast += (coast - this.coast) * this.alpha;
      const rpm = this.rpm * speed;
      const w = this.window[this.age++];
      const a = this.sample(this.a, rpm);
      const b = this.sample(this.b, rpm);
      let note = a + w * (b - a);
      let air = 0;
      if (this.hasIntake) {
        this.bite += (bite - this.bite) * this.alpha;
        const rev = Math.min(1.2, this.rpm / this.anchors[this.anchors.length - 1]);
        const step = Math.min(2, speed * (.62 + .42 * rev));
        const left = this.interpolate(this.a.air);
        const right = this.interpolate(this.b.air);
        this.a.air += step;
        this.b.air += step;
        air = (left + w * (right - left)) * this.level * this.bite;
        if (this.hasCut) note += this.cutSample(cut, speed);
      }
      // A nearby opponent uses a compact mono exterior mix. The player
      // routes each microphone through its own camera-dependent path.
      if (intake) intake[i] = air;
      out[i] = note * this.level + (intake ? 0 : .31 * air);
      this.phase += rpm * this.order / (60 * this.rate);
      if (this.phase >= 1) this.phase--;
      if (this.age === this.hop) {
        this.age = 0;
        const old = this.a;
        this.a = this.b;
        this.b = old;
        this.start(old, speed);
      }
    }
  }
}

if (typeof registerProcessor === 'function') {
  class Powertrain extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return ['rpm', 'load', 'level', 'speed', 'bite', 'cut'].map(name =>
        ({ name, automationRate: 'k-rate', defaultValue: name === 'speed' ? 1 : 0 }));
    }
    constructor(options) {
      super();
      this.motor = new RecordedMotor(sampleRate, options.processorOptions);
      this.live = true;
      this.port.onmessage = () => { this.live = false; };
    }
    process(inputs, outputs, params) {
      if (!this.live) return false;
      this.motor.render(outputs[0][0], params.rpm[0], params.load[0], params.level[0], params.speed[0],
        params.bite[0], params.cut[0], outputs[1]?.[0]);
      return true;
    }
  }
  registerProcessor('totalled-powertrain', Powertrain);
}
