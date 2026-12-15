import {contactTable} from './contact-telemetry.mjs';
// Motorsport HUD cluster (speedometer, SVG arc tachometer, gear, layout, pedals, live warning
// indicators) + Backquote (`)-cycled multi-page live telemetry overlay (Powertrain/Thermals,
// Suspension/Damage, 52-node deformed steel chassis, and color-coded Drivetrain & Suspension X-Ray).

import { XRAY_LEGEND } from './drivetrain-xray.mjs';

const MAX_RPM = 7500;
const REDLINE_RPM = 6200;
const ARC_R = 54;
const ARC_CIRC = 2 * Math.PI * ARC_R;
const ARC_SPAN_FRAC = 240 / 360; // 240-degree motorsport sweep (-210° -> +30°)
const ARC_SPAN_LEN = ARC_CIRC * ARC_SPAN_FRAC;

// Key structural beam pairs in our 52-node Rust ChassisFrame for the top-down live wireframe page
// (authentic unibody BIW: continuous rocker sills below, central floorpan tunnel, A/B/C pillars & roof rails —
// ZERO bars crossing the front or rear door openings!).
const FRAME_EDGES = [
  // Front 5-node crash bar & crush cans
  [0, 36], [36, 1], [1, 37], [37, 2],
  [36, 6], [37, 7], [0, 6], [2, 7],
  // Upper nose & front wings (forward of A-pillars)
  [3, 38], [38, 4], [4, 39], [39, 5],
  [3, 10], [5, 11], [10, 14], [11, 15],
  // Front subframe & strut towers -> firewall
  [6, 7], [8, 9], [6, 12], [7, 13], [8, 14], [9, 15],
  // Continuous boxed rocker sills (below doors) & central floorpan tunnel (46-47)
  [12, 44], [44, 18], [18, 48], [48, 24],
  [13, 45], [45, 19], [19, 49], [49, 25],
  [44, 46], [45, 46], [46, 47], [48, 47], [49, 47],
  // Floor crossmembers, A/B/C pillars & roof frame (NO bars across door openings!)
  [12, 13], [18, 19], [24, 25],
  [12, 14], [14, 16], [13, 15], [15, 17], // A-pillars
  [18, 20], [20, 22], [19, 21], [21, 23], // B-pillars
  [24, 26], [26, 50], [50, 28], [25, 27], [27, 51], [51, 29], // C-pillars
  [16, 17], [22, 23], [28, 29],
  [16, 22], [22, 28], [17, 23], [23, 29], // Roof cant rails
  // Rear 5-node crash bar & rails
  [24, 40], [25, 41], [24, 30], [25, 32],
  [30, 40], [40, 31], [31, 41], [41, 32],
  [26, 33], [27, 35], [33, 42], [42, 34], [34, 43], [43, 35],
];

// Left-flank side-elevation edges showing A/B/C pillars, sill, roof rail & OPEN door portals.
const SIDE_EDGES = [
  // Front nose & lower rail -> continuous rocker sill -> rear rail
  [0, 6], [6, 12], [12, 44], [44, 18], [18, 48], [48, 24], [24, 30],
  // Front valance & wing apron -> A-pillar cowl
  [0, 3], [3, 8], [8, 14], [6, 8],
  // A-pillar, B-pillar, C-pillar (vertical portals framing OPEN front & rear door openings)
  [12, 14], [14, 16],
  [18, 20], [20, 22],
  [24, 26], [26, 50], [50, 28],
  // Roof cant rail & rear hatch surround
  [16, 22], [22, 28],
  [28, 33], [26, 33], [33, 30],
];

const TELEMETRY_MODES = [
  'Off',
  '1/5 · Powertrain & Thermals',
  '2/5 · Suspension & Damage',
  '3/5 · 52-Node Chassis Live',
  '4/5 · Drivetrain & Suspension X-Ray',
  '5/5 · Tyre contact',
];

export function createTelemetryHud(opts = {}) {
  const buildLabel = opts.buildLabel ?? 'HUD 38';
  const onModeChange = opts.onModeChange ?? null;
  const root = document.getElementById('hud-root');
  const timingEl = document.getElementById('hud-timing');
  const warningsEl = document.getElementById('hud-warnings');
  const speedEl = document.getElementById('hud-speed');
  const gearEl = document.getElementById('hud-gear');
  const rpmEl = document.getElementById('hud-rpm');
  const layoutEl = document.getElementById('hud-layout');
  const arcFill = document.getElementById('hud-rpm-arc');
  const thrBar = document.getElementById('hud-bar-thr');
  const brkBar = document.getElementById('hud-bar-brk');
  const hbkBar = document.getElementById('hud-bar-hbk');
  const telPanel = document.getElementById('hud-telemetry');
  const telTitle = document.getElementById('tel-title');
  const telBody = document.getElementById('tel-body');
  const telCanvas = document.getElementById('tel-canvas');
  const telCtx = telCanvas ? telCanvas.getContext('2d') : null;
  const hzEls = {
    front: document.getElementById('hz-front'),
    eng: document.getElementById('hz-eng'),
    fl: document.getElementById('hz-fl'),
    fr: document.getElementById('hz-fr'),
    rl: document.getElementById('hz-rl'),
    rr: document.getElementById('hz-rr'),
    rear: document.getElementById('hz-rear'),
    pct: document.getElementById('hud-car-health-pct'),
    mass: document.getElementById('hud-armor-mass'),
    aFront: document.getElementById('ha-front'),
    aLeft: document.getElementById('ha-left'),
    aRight: document.getElementById('ha-right'),
    aRear: document.getElementById('ha-rear'),
  };
  const derbyBoardEl = document.getElementById('hud-derby-board');
  const dbPosEl = document.getElementById('db-pos');
  const dbLapLblEl = document.getElementById('db-lap-lbl');
  const dbLapEl = document.getElementById('db-lap');
  const dbWrecksEl = document.getElementById('db-wrecks');
  const dbAliveEl = document.getElementById('db-alive');
  const startLightsEl = document.getElementById('hud-start-lights');
  const startLabelEl = document.getElementById('hud-start-label');
  const startPods = Array.from(document.querySelectorAll('[data-f1-pod]'));
  const calloutEl = document.getElementById('hud-derby-callout');
  const calloutTitleEl = document.getElementById('hud-derby-callout-title');
  const calloutSubEl = document.getElementById('hud-derby-callout-sub');
  const radarWrapEl = document.getElementById('hud-radar-wrap');
  const radarCanvas = document.getElementById('hud-radar');
  const radarCtx = radarCanvas?.getContext('2d') ?? null;

  let calloutHideMs = 0;
  function showDerbyCallout(title, sub = '', durationMs = 1900) {
    if (!calloutEl || !calloutTitleEl) return;
    calloutTitleEl.textContent = title;
    if (calloutSubEl) calloutSubEl.textContent = sub;
    calloutEl.classList.add('open');
    calloutHideMs = performance.now() + durationMs;
  }

  function updateDerbyHud(state, pose) {
    const meta = state?.derbyMeta;
    const isActive = !!(meta && meta.length >= 16 && meta[0] > 0.5);
    derbyBoardEl?.classList.toggle('open', isActive);
    radarWrapEl?.classList.toggle('open', isActive);
    if (timingEl) timingEl.style.display = isActive ? 'none' : '';
    if (!isActive) {
      startLightsEl?.classList.remove('open');
      calloutEl?.classList.remove('open');
      return;
    }

    const mode = Math.round(meta[0]);
    const lights = Math.round(meta[3] || 0);
    const pos = Math.round(meta[4] || 1);
    const lap = Math.round(meta[5] || 1);
    const totalLaps = Math.round(meta[6] || 3);
    const wrecks = Math.round(meta[7] || 0);
    const alive = Math.round(meta[8] || 0);

    const isLapRace = mode === 1 || mode === 3;
    if (dbPosEl) dbPosEl.textContent = isLapRace ? `${pos}/7` : `${alive + 1} LEFT`;
    if (dbLapLblEl) dbLapLblEl.textContent = isLapRace ? 'LAP' : 'MODE';
    if (dbLapEl) dbLapEl.textContent = isLapRace ? `${lap}/${totalLaps}` : 'BOWL';
    if (dbWrecksEl) dbWrecksEl.textContent = String(wrecks);
    if (dbAliveEl) dbAliveEl.textContent = `${alive}/6`;

    // F1 5-Red-Light Countdown Bar
    const showLights = lights > 0 || lights < 0;
    startLightsEl?.classList.toggle('open', showLights);
    if (showLights) {
      for (let i = 0; i < startPods.length; i++) {
        const pod = startPods[i];
        pod.classList.toggle('red', lights > 0 && i < lights);
        pod.classList.toggle('green', lights < 0);
      }
      if (startLabelEl) {
        startLabelEl.textContent = lights < 0
          ? 'LIGHTS OUT · GO!'
          : (mode === 3
            ? 'THUNDERBOWL FIGURE-8 · WATCH THE CROSSOVER!'
            : mode === 1
              ? 'HOLD THROTTLE · STANDING START'
              : 'DEMOLITION DIRT BOWL · READY');
      }
    }

    if (calloutEl?.classList.contains('open') && performance.now() > calloutHideMs) {
      calloutEl.classList.remove('open');
    }

    // F1 / Forza Car-Centered Proximity Radar
    if (radarCtx && state.derbyRivals && pose) {
      const w = radarCanvas.width, h = radarCanvas.height;
      const cx = w * 0.5, cy = h * 0.5, R = 44;
      radarCtx.clearRect(0, 0, w, h);

      radarCtx.strokeStyle = 'rgba(180, 206, 232, 0.16)';
      radarCtx.lineWidth = 1;
      radarCtx.beginPath(); radarCtx.arc(cx, cy, R, 0, Math.PI * 2); radarCtx.stroke();
      radarCtx.beginPath(); radarCtx.arc(cx, cy, R * 0.46, 0, Math.PI * 2); radarCtx.stroke();
      radarCtx.beginPath();
      radarCtx.moveTo(cx, cy - R); radarCtx.lineTo(cx, cy + R);
      radarCtx.moveTo(cx - R, cy); radarCtx.lineTo(cx + R, cy);
      radarCtx.stroke();

      radarCtx.fillStyle = '#7fd4ff';
      radarCtx.beginPath();
      radarCtx.moveTo(cx, cy - 6.5);
      radarCtx.lineTo(cx + 4.5, cy + 5.5);
      radarCtx.lineTo(cx, cy + 3.0);
      radarCtx.lineTo(cx - 4.5, cy + 5.5);
      radarCtx.closePath();
      radarCtx.fill();

      const px = pose.x;
      const py = -pose.z;
      const cosY = Math.cos(pose.yaw);
      const sinY = Math.sin(pose.yaw);
      const rData = state.derbyRivals;
      const stride = state.derbyRivalStride || 16;
      const maxRangeM = 28.0;
      const pulse = 0.65 + 0.35 * Math.sin(performance.now() * 0.018);

      for (let i = 0; i < 6 && (i + 1) * stride <= rData.length; i++) {
        const b = i * stride;
        const dx = rData[b] - px;
        const dy = rData[b + 1] - py;
        const fwd = dx * cosY + dy * sinY;
        const left = -dx * sinY + dy * cosY;
        const dist = Math.hypot(fwd, left);
        if (dist > maxRangeM) continue;
        const wrecked = rData[b + 11] > 0.5;
        const sx = cx - (left / maxRangeM) * R;
        const sy = cy - (fwd / maxRangeM) * R;

        let color = '#e2e8f0';
        if (wrecked) color = 'rgba(130, 140, 154, 0.65)';
        else if (dist < 6.0) color = `rgba(255, 58, 48, ${pulse.toFixed(2)})`;
        else if (dist < 13.0) color = '#f59e0b';

        radarCtx.fillStyle = color;
        radarCtx.beginPath();
        radarCtx.arc(sx, sy, wrecked ? 3.2 : (dist < 6.0 ? 4.8 : 3.9), 0, Math.PI * 2);
        radarCtx.fill();
      }
    }
  }

  function healthStyle(hp) {
    const h = Math.max(0, Math.min(1, hp));
    if (h > 0.78) return { fill: 'rgba(52,211,153,0.44)', stroke: '#34d399' };
    if (h > 0.50) return { fill: 'rgba(250,204,21,0.52)', stroke: '#facc15' };
    if (h > 0.25) return { fill: 'rgba(251,146,60,0.62)', stroke: '#fb923c' };
    if (h > 0.08) return { fill: 'rgba(239,68,68,0.72)', stroke: '#ef4444' };
    return { fill: 'rgba(69,10,10,0.88)', stroke: '#dc2626' };
  }

  function updateCarHealthDiagram(state) {
    if (!hzEls.front) return;
    const mech = state.mechanical;
    const radDmg = mech && mech.length > 0 ? mech[0] : 0;
    const engHp = mech && mech.length > 2 ? mech[2] : 1.0;
    const shaftMask = mech && mech.length >= 6 ? Math.round(mech[5]) : 3;
    const bz = state.bodyZones;
    const zS = state.bodyZoneStride ?? 4;
    const zoneDmg = idx => (bz && bz.length > idx * zS ? Math.max(0, Math.min(1, bz[idx * zS])) : 0);

    // Compute per-zone structural health (0 = totalled, 1 = factory fresh)
    let frontCrush = Math.max(radDmg * 0.85, zoneDmg(0));
    let rearCrush = zoneDmg(1);
    let flCrush = Math.max(zoneDmg(2), (shaftMask & 1) === 0 ? 0.65 : 0);
    let frCrush = Math.max(zoneDmg(3), (shaftMask & 2) === 0 ? 0.65 : 0);
    let rlCrush = zoneDmg(4);
    let rrCrush = zoneDmg(5);

    // Incorporate live 36-node Rust chassis displacement into each structural zone!
    const nodes = state.chassisNodes;
    const ns = state.chassisNodeStride ?? 6;
    if (nodes && ns >= 6) {
      const n = Math.floor(nodes.length / ns);
      for (let i = 0; i < n; i++) {
        const b = i * ns;
        const rx = nodes[b], ry = nodes[b + 1];
        const disp = Math.hypot(nodes[b + 3], nodes[b + 4], nodes[b + 5]);
        const frac = Math.min(1, disp / 0.48);
        if (rx > 0.85) {
          frontCrush = Math.max(frontCrush, frac);
          if (ry > 0.25) flCrush = Math.max(flCrush, frac);
          if (ry < -0.25) frCrush = Math.max(frCrush, frac);
        } else if (rx < -0.85) {
          rearCrush = Math.max(rearCrush, frac);
          if (ry > 0.25) rlCrush = Math.max(rlCrush, frac);
          if (ry < -0.25) rrCrush = Math.max(rrCrush, frac);
        } else {
          if (ry > 0.25) flCrush = Math.max(flCrush, frac * 0.85);
          if (ry < -0.25) frCrush = Math.max(frCrush, frac * 0.85);
        }
      }
    }

    const hpFront = Math.max(0, 1 - frontCrush);
    const hpRear = Math.max(0, 1 - rearCrush);
    const hpFl = Math.max(0, 1 - flCrush);
    const hpFr = Math.max(0, 1 - frCrush);
    const hpRl = Math.max(0, 1 - rlCrush);
    const hpRr = Math.max(0, 1 - rrCrush);

    const paint = (el, hp, pulsing = false) => {
      if (!el) return;
      const st = healthStyle(hp);
      el.setAttribute('fill', st.fill);
      el.setAttribute('stroke', st.stroke);
      el.classList.toggle('hz-fire', !!pulsing);
    };
    const isBurning = engHp < 0.38 || (radDmg > 0.72 && engHp < 0.55);
    paint(hzEls.front, hpFront, isBurning);
    paint(hzEls.eng, engHp, isBurning);
    paint(hzEls.fl, hpFl);
    paint(hzEls.fr, hpFr);
    paint(hzEls.rl, hpRl);
    paint(hzEls.rr, hpRr);
    paint(hzEls.rear, hpRear);

    const overall = Math.round(((hpFront + hpRear + hpFl + hpFr + hpRl + hpRr + engHp * 2) / 8) * 100);
    if (hzEls.pct) {
      hzEls.pct.textContent = `${overall}%`;
      hzEls.pct.style.color = overall > 75 ? '#b9f6ca' : overall > 45 ? '#fde047' : overall > 22 ? '#fb923c' : '#f87171';
    }

    // Outer Layer: 6-Slot Physical Steel Armor Bars + Live Weight Badge (reflects shear mass loss!)
    const armor = state.armor;
    if (armor && armor.length >= 10) {
      const fInt = armor[1];
      const lInt = armor[2];
      const rInt = armor[3];
      const bInt = armor[4];
      const fAttach = Math.round(armor[5]);
      const rAttach = Math.round(armor[6]);
      const liveMassKg = Math.round(armor[7]);

      const paintArmorBar = (el, integrity, attachState) => {
        if (!el) return;
        const sheared = attachState >= 2 || integrity <= 0.01;
        el.classList.toggle('ha-sheared', sheared);
        if (sheared) {
          el.setAttribute('stroke', '#ef4444');
        } else {
          const st = healthStyle(integrity);
          el.setAttribute('stroke', st.stroke);
        }
      };
      paintArmorBar(hzEls.aFront, fInt, fAttach);
      paintArmorBar(hzEls.aLeft, lInt, lInt <= 0.01 ? 2 : 0);
      paintArmorBar(hzEls.aRight, rInt, rInt <= 0.01 ? 2 : 0);
      paintArmorBar(hzEls.aRear, bInt, rAttach);

      if (hzEls.mass) {
        hzEls.mass.textContent = `${liveMassKg}kg`;
        hzEls.mass.style.color = fAttach >= 2 ? '#fbbf24' : 'rgba(214, 224, 236, 0.76)';
      }
    }
  }

  if (arcFill) {
    arcFill.setAttribute('stroke-dasharray', `${ARC_SPAN_LEN.toFixed(2)} ${ARC_CIRC.toFixed(2)}`);
    arcFill.setAttribute('stroke-dashoffset', `${ARC_SPAN_LEN.toFixed(2)}`);
  }

  let mode = 0; // 0 = Off, 1 = Powertrain/Thermals, 2 = Suspension/Damage, 3 = 52-Node Chassis
  let visible = false;
  let lastWarningsKey = '';
  let lastTelDrawMs = 0;
  let fpsEma = 60;
  let frameMsEma = 16.6;

  function setVisible(v) {
    visible = !!v;
    root?.classList.toggle('hidden', !visible);
  }

  function setMode(next) {
    mode = ((next % TELEMETRY_MODES.length) + TELEMETRY_MODES.length) % TELEMETRY_MODES.length;
    if (telPanel) {
      telPanel.classList.toggle('open', mode !== 0);
    }
    if (telTitle) {
      telTitle.textContent = `TELEMETRY · ${TELEMETRY_MODES[mode]}  [\` cycle]`;
    }
    if (telCanvas) {
      telCanvas.style.display = mode === 3 ? 'block' : 'none';
    }
    lastTelDrawMs = 0;
    onModeChange?.(mode);
    return mode;
  }

  function cycleMode() {
    return setMode(mode + 1);
  }

  function updateTiming(text) {
    if (timingEl) timingEl.textContent = text;
  }

  function collectWarnings(state) {
    const out = [];
    const c = state.cockpit;
    const mech = state.mechanical;
    const imp = state.impact;

    // Signals & lights (cool/green/blue info telltales)
    if (c && c.length >= 13) {
      const pulse = c[12] > 0.5;
      if (c[10] > 0.5 && pulse) out.push({ label: '◀ LEFT', cls: 'info' });
      if (c[11] > 0.5 && pulse) out.push({ label: 'RIGHT ▶', cls: 'info' });
      if (c[9] >= 1.5) out.push({ label: 'MAIN BEAM', cls: 'blue' });
      else if (c[9] >= 0.5) out.push({ label: 'DIPPED', cls: 'info' });
      if (c[7] > 0.5) out.push({ label: 'PARK', cls: 'warn' });
      if (c[5] < 0.5) out.push({ label: 'OIL', cls: 'crit' });
      if (c[6] < 0.5) out.push({ label: 'ALT', cls: 'warn' });
    }

    // Engine, radiator, coolant & drivetrain faults
    if (mech && mech.length >= 8) {
      const [radDmg, , engHealth, , , shaftMask, brakeMask] = mech;
      const tempC = c?.[4] ?? 20;
      if (engHealth < 0.06) out.push({ label: 'ENG SEIZED', cls: 'crit' });
      else if (engHealth < 0.85) out.push({ label: 'ENG POWER', cls: 'warn' });
      if (radDmg > 0.01) {
        out.push({
          label: tempC > 105 ? `TEMP ${Math.round(tempC)}°C` : 'RAD LEAK',
          cls: tempC > 105 ? 'crit' : 'warn',
        });
      }
      if ((shaftMask & 3) !== 3) out.push({ label: 'CV SHAFT', cls: 'crit' });
      if ((brakeMask & 15) !== 15) out.push({ label: 'BRK LINE', cls: 'crit' });
      if (mech.length >= 11) {
        const exhMask = mech[8] | 0;
        if ((exhMask & 8) === 0) out.push({ label: 'EXHAUST LOST', cls: 'crit' });
        else if ((exhMask & 6) !== 6) out.push({ label: 'EXH DROOP', cls: 'warn' });
        else if ((exhMask & 1) === 0) out.push({ label: 'EXH LEAK', cls: 'warn' });
      }
      if (mech.length >= 16) {
        if (mech[12] > 0.005) out.push({ label: 'OIL LEAK', cls: 'crit' });
        if (mech[14] > 0.005) out.push({ label: 'FUEL LEAK', cls: 'crit' });
      }
    }

    // Brake disc overheat / flat tyres / buckled rims
    if (state.corners && state.cornerStride >= 8) {
      let maxDisc = 0, flatCnt = 0, maxBuckleDeg = 0;
      const hasBuckle = state.cornerStride >= 16;
      for (let i = 0; i < 4; i++) {
        const b = i * state.cornerStride;
        if (state.corners[b + 4] > maxDisc) maxDisc = state.corners[b + 4];
        if (state.corners[b + 2] < 120) flatCnt++;
        if (hasBuckle) {
          const deg = (Math.abs(state.corners[b + 14]) * 180) / Math.PI;
          if (deg > maxBuckleDeg) maxBuckleDeg = deg;
        }
      }
      if (maxDisc >= 480) out.push({ label: `BRK ${Math.round(maxDisc)}°C`, cls: 'warn' });
      if (flatCnt > 0) out.push({ label: `TYRE LOW×${flatCnt}`, cls: 'crit' });
      if (maxBuckleDeg >= 0.45) {
        out.push({
          label: `RIM BUCKLE ${maxBuckleDeg.toFixed(1)}°`,
          cls: maxBuckleDeg >= 2.2 ? 'crit' : 'warn',
        });
      }
    }

    // Alignment, chassis twist, spot welds (off-road tie-rod deadband so minor flex never spams ALIGN)
    const alignBad = (imp?.slice(2, 4).some(v => Math.abs(v) > 0.0025))
      || (imp?.length >= 10 && imp.slice(8, 10).some(v => Math.abs(v) > 0.008));
    if (alignBad) out.push({ label: 'ALIGN', cls: 'warn' });

    if (state.chassisMeta && state.chassisMeta.length >= 2) {
      const [tornWelds, twistDeg] = state.chassisMeta;
      if (twistDeg >= 2.2) out.push({ label: `TWIST ${twistDeg.toFixed(1)}°`, cls: 'crit' });
      else if (tornWelds >= 5) out.push({ label: `WELDS −${Math.round(tornWelds)}`, cls: 'warn' });
    }

    // Panels, bullbar/armor shear, glazing, lamps
    if (state.doors && state.doorCount && state.doorStride) {
      let det = 0, open = 0;
      for (let i = 0; i < state.doorCount; i++) {
        const mask = state.doors[i * state.doorStride + 1];
        if (mask === 0) det++;
        else if (mask < 7) open++;
      }
      if (det) out.push({ label: `PANEL LOST×${det}`, cls: 'crit' });
      else if (open) out.push({ label: `DOOR/HOOD`, cls: 'warn' });
    }
    const frontBarSheared = state.armor && state.armor.length >= 7 && state.armor[5] >= 1.5;
    const rearBarSheared = state.armor && state.armor.length >= 7 && state.armor[6] >= 1.5;
    if (frontBarSheared) {
      out.push({ label: 'BULLBAR LOST · RAD EXPOSED', cls: 'crit' });
    } else if (rearBarSheared) {
      out.push({ label: 'REAR BAR LOST', cls: 'warn' });
    } else if (state.bumpers && state.bumperStride >= 16) {
      let bDet = 0;
      for (let i = 0; i < (state.bumperCount ?? 2); i++) {
        if (state.bumpers[i * state.bumperStride] >= 2) bDet++;
      }
      if (bDet) out.push({ label: `BUMPER LOST`, cls: 'warn' });
    }
    const badLamps = state.lamps ? state.lamps.filter(v => v > 0).length : 0;
    if (badLamps) out.push({ label: `LAMP×${badLamps}`, cls: 'warn' });
    const glassBad = (state.glazing?.[0] === 1 ? 1 : 0)
      + (state.glazing ? state.glazing.slice(1).filter(v => v >= 2).length : 0);
    if (glassBad) out.push({ label: 'GLASS', cls: 'warn' });

    return out;
  }

  function renderChassisCanvas(state) {
    if (!telCtx || !telCanvas) return;
    const W = telCanvas.width, H = telCanvas.height;
    telCtx.clearRect(0, 0, W, H);
    telCtx.fillStyle = 'rgba(10, 16, 24, 0.85)';
    telCtx.fillRect(0, 0, W, H);

    // Subtle metric grid
    telCtx.strokeStyle = 'rgba(130, 170, 210, 0.10)';
    telCtx.lineWidth = 1;
    for (let x = 20; x < W; x += 24) {
      telCtx.beginPath(); telCtx.moveTo(x, 0); telCtx.lineTo(x, H); telCtx.stroke();
    }
    for (let y = 20; y < H; y += 24) {
      telCtx.beginPath(); telCtx.moveTo(0, y); telCtx.lineTo(W, y); telCtx.stroke();
    }

    // Left half: Top-Down Plan (+X front -> UP, +Y left -> LEFT)
    // Right half: Side Profile Elevation aligned on same X axis (+Z roof -> RIGHT), clearly showing A/B/C pillars & OPEN door portals!
    const splitX = 166;
    const cx = 84, cy = H * 0.53, sc = 53;
    const toX = by => cx - by * sc;
    const toY = bx => cy - bx * sc;
    const sideBaseX = splitX + 16;
    const sideToX = bz => sideBaseX + bz * sc;

    // Divider line between Plan and Side Elevation
    telCtx.strokeStyle = 'rgba(130, 170, 210, 0.22)';
    telCtx.lineWidth = 1;
    telCtx.beginPath();
    telCtx.moveTo(splitX, 18);
    telCtx.lineTo(splitX, H - 8);
    telCtx.stroke();

    // Draw 4 wheels colored by tyre temperature (plan view)
    if (state.corners && state.cornerStride >= 14) {
      const wheelRest = [
        [1.26, 0.72], [1.26, -0.72], [-1.22, 0.72], [-1.22, -0.72],
      ];
      const cs = state.cornerStride;
      const steerRad = state.current?.[4] ?? 0;
      for (let i = 0; i < 4; i++) {
        const tc = state.corners[i * cs + 3];
        const slip = state.corners[i * cs + 11];
        const col = tc >= 110 ? '#ff5f45' : tc >= 65 ? '#6ee08a' : '#6fa8dc';
        telCtx.save();
        telCtx.translate(toX(wheelRest[i][1]), toY(wheelRest[i][0]));
        if (i < 2) telCtx.rotate(-steerRad);
        telCtx.fillStyle = col;
        telCtx.globalAlpha = 0.28 + Math.min(0.65, slip * 0.08);
        telCtx.fillRect(-6, -14, 12, 28);
        telCtx.globalAlpha = 1;
        telCtx.strokeStyle = col;
        telCtx.lineWidth = 1.5;
        telCtx.strokeRect(-6, -14, 12, 28);
        telCtx.restore();
      }
      // Side profile wheel arches (FL & RL)
      for (const wx of [1.22, -1.30]) {
        telCtx.strokeStyle = 'rgba(126, 194, 232, 0.32)';
        telCtx.lineWidth = 1.3;
        telCtx.beginPath();
        telCtx.arc(sideToX(0.285), toY(wx), 0.285 * sc, 0, Math.PI * 2);
        telCtx.stroke();
      }
    }

    // Draw live deformed 52-node steel unibody (Plan + Side Elevation)
    const nodes = state.chassisNodes;
    const ns = state.chassisNodeStride ?? 6;
    const nCnt = nodes ? Math.floor(nodes.length / ns) : 0;
    if (nCnt >= 36) {
      const px = new Float32Array(nCnt);
      const py = new Float32Array(nCnt);
      const sx = new Float32Array(nCnt);
      const mag = new Float32Array(nCnt);
      for (let i = 0; i < nCnt; i++) {
        const b = i * ns;
        const bx = nodes[b] + nodes[b + 3];
        const by = nodes[b + 1] + nodes[b + 4];
        const bz = nodes[b + 2] + nodes[b + 5];
        px[i] = toX(by);
        py[i] = toY(bx);
        sx[i] = sideToX(bz);
        mag[i] = Math.hypot(nodes[b + 3], nodes[b + 4], nodes[b + 5]);
      }
      const dispColor = d => (d > 0.16 ? '#ff4d3d' : d > 0.06 ? '#f5a642' : d > 0.015 ? '#f2df68' : '#7ec2e8');

      // Plan view edges & nodes
      telCtx.lineWidth = 1.7;
      for (const [a, b] of FRAME_EDGES) {
        if (a >= nCnt || b >= nCnt) continue;
        telCtx.strokeStyle = dispColor(Math.max(mag[a], mag[b]));
        telCtx.beginPath();
        telCtx.moveTo(px[a], py[a]);
        telCtx.lineTo(px[b], py[b]);
        telCtx.stroke();
      }
      for (let i = 0; i < nCnt; i++) {
        telCtx.fillStyle = dispColor(mag[i]);
        telCtx.beginPath();
        telCtx.arc(px[i], py[i], mag[i] > 0.05 ? 2.9 : 1.9, 0, Math.PI * 2);
        telCtx.fill();
      }

      // Side elevation edges (A/B/C pillars & OPEN door portals)
      telCtx.lineWidth = 1.8;
      for (const [a, b] of SIDE_EDGES) {
        if (a >= nCnt || b >= nCnt) continue;
        telCtx.strokeStyle = dispColor(Math.max(mag[a], mag[b]));
        telCtx.beginPath();
        telCtx.moveTo(sx[a], py[a]);
        telCtx.lineTo(sx[b], py[b]);
        telCtx.stroke();
      }
      // Subtle A / B / C pillar labels on side elevation
      telCtx.fillStyle = 'rgba(168, 190, 210, 0.72)';
      telCtx.font = '600 9px ui-monospace, monospace';
      telCtx.fillText('A', sx[16] + 5, py[16] + 3);
      telCtx.fillText('B', sx[22] + 5, py[22] + 3);
      telCtx.fillText('C', sx[28] + 5, py[28] + 3);
    }

    telCtx.fillStyle = '#a8bed2';
    telCtx.font = '600 10px ui-monospace, monospace';
    telCtx.fillText('PLAN ▲', 8, 13);
    telCtx.fillText('SIDE · A/B/C', splitX + 8, 13);
    telCtx.fillStyle = 'rgba(168, 190, 210, 0.65)';
    telCtx.font = '500 9px ui-monospace, monospace';
    telCtx.fillText(`${nCnt} NODES`, 108, 13);
  }

  function update(state, pose, dtSec, layoutLabel, actInput) {
    if (!visible || !state) return;

    // Smooth FPS / frame-ms estimator
    if (dtSec > 0.001 && dtSec < 0.25) {
      const ms = dtSec * 1000;
      frameMsEma = frameMsEma * 0.9 + ms * 0.1;
      fpsEma = 1000 / Math.max(1, frameMsEma);
    }

    const speedKmh = Math.round(Math.abs(pose.speed) * 3.6);
    const dl = state.driveline;
    const rpm = dl ? Math.max(0, Math.round(dl[0])) : 0;
    const gearNum = dl ? Math.round(dl[1]) : (state.reverse ? -1 : 1);
    const gearText = gearNum < 0 ? 'R' : gearNum === 0 ? 'N' : String(gearNum);

    if (speedEl) speedEl.textContent = String(speedKmh);
    if (gearEl) {
      gearEl.textContent = gearText;
      gearEl.classList.toggle('rev', gearNum < 0);
      gearEl.classList.toggle('redline', rpm >= REDLINE_RPM);
    }
    if (rpmEl) rpmEl.textContent = `${rpm} RPM`;
    if (layoutEl) layoutEl.textContent = layoutLabel;

    if (arcFill) {
      const frac = Math.min(1, Math.max(0, rpm / MAX_RPM));
      arcFill.setAttribute('stroke-dashoffset', `${(ARC_SPAN_LEN * (1 - frac)).toFixed(2)}`);
      arcFill.style.stroke = rpm >= REDLINE_RPM ? '#ff4b3e' : rpm >= 4800 ? '#f5a642' : '#7fd4ff';
    }
    updateCarHealthDiagram(state);

    // Live pedal mini-bars [throttle, brake, steer, handbrake]
    if (actInput) {
      if (thrBar) thrBar.style.height = `${Math.round(Math.min(1, Math.max(0, actInput[0])) * 100)}%`;
      if (brkBar) brkBar.style.height = `${Math.round(Math.min(1, Math.max(0, actInput[1])) * 100)}%`;
      if (hbkBar) hbkBar.style.height = `${Math.round(Math.min(1, Math.max(0, actInput[3])) * 100)}%`;
    }

    // Warnings strip (re-renders DOM only when active warnings change -> zero GC!)
    if (warningsEl) {
      const list = collectWarnings(state);
      const key = list.map(w => w.label + w.cls).join('|');
      if (key !== lastWarningsKey) {
        lastWarningsKey = key;
        warningsEl.innerHTML = list.map(w => `<span class="warn-pill ${w.cls}">${w.label}</span>`).join('');
      }
    }

    // Backquote-cycled telemetry overlay (throttled to ~20 Hz for crisp readability & zero layout overhead)
    const nowMs = performance.now();
    if (mode !== 0 && nowMs - lastTelDrawMs >= 50) {
      lastTelDrawMs = nowMs;
      const cs = state.cornerStride || 16;
      const corners = state.corners;
      const names = ['FL', 'FR', 'RL', 'RR'];
      const surfName = k => (k > 1.5 ? 'Gravel' : k > 0.5 ? 'Grass' : 'Asphalt');

      if (mode === 1 && telBody) {
        const c = state.cockpit;
        const mech = state.mechanical;
        const coolC = c ? Math.round(c[4]) : 20;
        const engPct = mech ? Math.round(mech[2] * 100) : 100;
        const radPct = mech ? Math.round((1 - mech[0]) * 100) : 100;
        const oilPct = mech && mech.length >= 12 ? Math.round(mech[11] * 100) : 100;
        const thr = actInput ? Math.round(actInput[0] * 100) : 0;
        const brk = actInput ? Math.round(actInput[1] * 100) : 0;
        const strDeg = ((pose.steer * 180) / Math.PI).toFixed(1);
        let rows = '';
        if (corners && corners.length >= 4 * cs) {
          for (let i = 0; i < 4; i++) {
            const b = i * cs;
            const tc = Math.round(corners[b + 3]);
            const bc = Math.round(corners[b + 4]);
            const kpa = Math.round(corners[b + 2]);
            const slip = corners[b + 11].toFixed(1);
            const surf = surfName(corners[b + 13]);
            const tCol = tc >= 115 ? '#ff6b52' : tc >= 65 ? '#7ee081' : '#9cc4e4';
            const bCol = bc >= 480 ? '#ff5436' : bc >= 220 ? '#f4b350' : '#b7c7d6';
            rows += `<tr><td>${names[i]}</td><td style="color:${tCol}">${tc}°C</td><td style="color:${bCol}">${bc}°C</td><td>${kpa} kPa</td><td>${slip} m/s</td><td>${surf}</td></tr>`;
          }
        }
        telBody.innerHTML =
          `<div class="tel-kv">` +
          `<span>SPD <b>${speedKmh} km/h</b></span><span>RPM <b>${rpm}</b></span><span>GEAR <b>${gearText}</b></span><span>DRIVE <b>${layoutLabel}</b></span>` +
          `<span>THR <b>${thr}%</b></span><span>BRK <b>${brk}%</b></span><span>STEER <b>${strDeg}°</b></span><span>FPS <b>${fpsEma.toFixed(0)}</b></span>` +
          `<span>ENG <b>${engPct}%</b></span><span>OIL <b>${oilPct}%</b></span><span>RAD <b>${radPct}%</b></span><span>COOL <b>${coolC}°C</b></span>` +
          `</div>` +
          `<table class="tel-tbl"><thead><tr><th>WHL</th><th>TYRE</th><th>DISC</th><th>PRES</th><th>SLIP</th><th>SURF</th></tr></thead><tbody>${rows}</tbody></table>`;
      } else if (mode === 2 && telBody) {
        const nodes = state.chassisNodes;
        const ns = state.chassisNodeStride ?? 6;
        let maxCrushMm = 0;
        if (nodes && ns >= 6) {
          const n = Math.floor(nodes.length / ns);
          for (let i = 0; i < n; i++) {
            const b = i * ns;
            const d = Math.hypot(nodes[b + 3], nodes[b + 4], nodes[b + 5]) * 1000;
            if (d > maxCrushMm) maxCrushMm = d;
          }
        }
        const tornWelds = state.chassisMeta ? Math.round(state.chassisMeta[0]) : 0;
        const twistDeg = state.chassisMeta ? state.chassisMeta[1].toFixed(2) : '0.00';
        const poleDeg = state.poleBend ? Math.round((state.poleBend[0] * 180) / Math.PI) : 0;
        const fToe = state.impact ? (((state.impact[2] ?? 0) * 180) / Math.PI).toFixed(1) : '0.0';
        const rToe = state.impact && state.impact.length >= 10 ? (((state.impact[8] ?? 0) * 180) / Math.PI).toFixed(1) : '0.0';
        let rows = '';
        if (corners && corners.length >= 4 * cs) {
          for (let i = 0; i < 4; i++) {
            const b = i * cs;
            const jnc = (corners[b] * 1000).toFixed(0);
            const rad = (corners[b + 1] * 1000).toFixed(0);
            const rdz = (corners[b + 8] * 1000).toFixed(0);
            const cam = ((corners[b + 10] * 180) / Math.PI).toFixed(1);
            const bklDeg = cs >= 16 ? ((Math.abs(corners[b + 14]) * 180) / Math.PI) : 0;
            const bklCol = bklDeg >= 2.2 ? '#ff5436' : bklDeg >= 0.45 ? '#f4b350' : '#9cc4e4';
            const bead = corners[b + 9] > 0.5 ? 'OK' : 'OFF';
            rows += `<tr><td>${names[i]}</td><td>${jnc} mm</td><td>${rad} mm</td><td>${rdz} mm</td><td>${cam}°</td><td style="color:${bklCol}">${bklDeg.toFixed(1)}°</td><td>${bead}</td></tr>`;
          }
        }
        telBody.innerHTML =
          `<div class="tel-kv">` +
          `<span>CRUSH <b>${Math.round(maxCrushMm)} mm</b></span><span>TWIST <b>${twistDeg}°</b></span><span>WELDS <b>−${tornWelds}</b></span><span>POLE <b>${poleDeg}°</b></span>` +
          `<span>F-TOE <b>${fToe}°</b></span><span>R-TOE <b>${rToe}°</b></span><span>FRAME <b>${frameMsEma.toFixed(1)} ms</b></span><span>FPS <b>${fpsEma.toFixed(1)}</b></span>` +
          `</div>` +
          `<table class="tel-tbl"><thead><tr><th>CORNER</th><th>JOUNCE</th><th>RAD</th><th>ROAD Z</th><th>CAMBER</th><th>BUCKLE</th><th>BEAD</th></tr></thead><tbody>${rows}</tbody></table>`;
      } else if (mode === 5 && telBody) {
        telBody.innerHTML = contactTable(state);
      } else if (mode === 3 && telBody) {
        renderChassisCanvas(state);
        const nodes = state.chassisNodes;
        const ns = state.chassisNodeStride ?? 6;
        let maxCrushMm = 0;
        if (nodes && ns >= 6) {
          const n = Math.floor(nodes.length / ns);
          for (let i = 0; i < n; i++) {
            const b = i * ns;
            const d = Math.hypot(nodes[b + 3], nodes[b + 4], nodes[b + 5]) * 1000;
            if (d > maxCrushMm) maxCrushMm = d;
          }
        }
        const tornWelds = state.chassisMeta ? Math.round(state.chassisMeta[0]) : 0;
        const twistDeg = state.chassisMeta ? state.chassisMeta[1].toFixed(1) : '0.0';
        telBody.innerHTML =
          `<div class="tel-kv">` +
          `<span>MAX BEND <b>${Math.round(maxCrushMm)} mm</b></span><span>TWIST <b>${twistDeg}°</b></span><span>WELDS <b>−${tornWelds}</b></span><span>FPS <b>${fpsEma.toFixed(0)}</b></span>` +
          `</div>`;
      } else if (mode === 4 && telBody) {
        const mech = state.mechanical;
        const shaftMask = mech && mech.length >= 6 ? Math.round(mech[5]) : 3;
        const flCv = (shaftMask & 1) ? '<b style="color:#06b6d4">OK</b>' : '<b style="color:#ef4444">SNAPPED</b>';
        const frCv = (shaftMask & 2) ? '<b style="color:#06b6d4">OK</b>' : '<b style="color:#ef4444">SNAPPED</b>';
        const exhMask = mech && mech.length >= 9 ? (mech[8] | 0) : 15;
        const exhStatus = (exhMask & 8) === 0
          ? '<b style="color:#ef4444">DETACHED</b>'
          : (exhMask & 7) !== 7
            ? '<b style="color:#f59e0b">HANGER/LEAK</b>'
            : '<b style="color:#f59e0b">STOCK OK</b>';
        let maxBklDeg = 0;
        if (corners && cs >= 16 && corners.length >= 4 * cs) {
          for (let i = 0; i < 4; i++) {
            const d = (Math.abs(corners[i * cs + 14]) * 180) / Math.PI;
            if (d > maxBklDeg) maxBklDeg = d;
          }
        }
        const swatches = XRAY_LEGEND.map(
          item => `<span style="display:inline-flex;align-items:center;gap:5px;"><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${item.hex};box-shadow:0 0 5px ${item.hex}88;"></i>${item.label}</span>`
        ).join('');
        telBody.innerHTML =
          `<div class="tel-kv">` +
          `<span>SUSP <b>COIL / MACPHERSON + TWIST</b></span><span>EXH ${exhStatus}</span>` +
          `<span>CV FL ${flCv}</span><span>CV FR ${frCv}</span>` +
          `<span>MAX BUCKLE <b>${maxBklDeg.toFixed(1)}°</b></span><span>FPS <b>${fpsEma.toFixed(0)}</b></span>` +
          `</div>` +
          `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 10px;margin-top:6px;font-size:11px;line-height:1.35;color:#dbe7f3;">${swatches}</div>`;
      }
    }
  }

  return {
    setVisible,
    setMode,
    cycleMode,
    getMode: () => mode,
    updateTiming,
    updateDerbyHud,
    showDerbyCallout,
    update,
  };
}
