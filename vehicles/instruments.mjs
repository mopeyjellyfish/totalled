// Local +X forward, +Z screen right. Mechanical hands sweep clockwise
// around X. Only the small centre readout needs an occasional GPU upload.
const clamp = (n) => Math.max(0, Math.min(1, n));
const start = 0.75 * Math.PI,
  arc = 1.5 * Math.PI;

function surface(T, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // Draw bottom-up into a CPU canvas. Updating the dashboard during
  // cockpit driving must not flush the previous frame's WebGPU queue.
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  ctx.setTransform(1, 0, 0, -1, 0, height);
  const map = new T.DataTexture(null, width, height);
  map.colorSpace = T.SRGBColorSpace;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  const upload = () => {
    const {data} = ctx.getImageData(0, 0, width, height);
    map.image.data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    map.needsUpdate = true;
  };
  return {map, ctx, upload};
}

function label(ctx, value, x, y, size, color) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold ' + size + 'px monospace';
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}

// Screen-printed backplate, graduation ink and hand enamel. The redline
// and reserve markings remain independent of trim and livery colours.
const dialFinish = {
  'asti-89':       ['#20232a', '#fff4df', '#ff5c27'],
  'ironclad-v8':   ['#eedeb3', '#2b2421', '#c22210'],
  'sierra-4x4':    ['#2b2d23', '#f4e4ac', '#ff7942'],
  'dune-viper-92': ['#1b1715', '#fff8da', '#ff8a23'],
  'bison-v8-74':   ['#182828', '#c0ffeb', '#ffda85'],
  'valkyrie-85':   ['#111d38', '#d5eeff', '#fc4c43'],
};

// Printed scales use one immutable atlas. Quarters between labelled marks
// are short, redline follows each engine rather than the end of the scale.
function printScale(ctx, x, y, r, dial, fit, model, index) {
  const ivory = model === 'ironclad-v8';
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r / 128, r / 128);
  const [plate, ink] = dialFinish[model];
  const accent = ivory ? '#753020' : fit.color;
  const warning = ivory ? '#ad2b12' : '#ff532d';
  for (const [radius, color] of [
    [128, '#14151a'],
    [121, ivory ? '#cbb684' : '#303336'],
    [118, plate],
  ]) {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
  // The rolled bezel shades the printed face most at the upper rim.
  // Print it once with the dial atlas, preserving the live lens and hand.
  const recess = ctx.createRadialGradient(0, 8, 52, 0, 5, 120);
  recess.addColorStop(0, '#00000000');
  recess.addColorStop(.66, '#0000000d');
  recess.addColorStop(1, '#010407bf');
  ctx.fillStyle = recess;
  ctx.fill();
  const n = dial.labels.length - 1;
  const utility = model === 'sierra-4x4' || model === 'bison-v8-74';
  const sport = model === 'valkyrie-85' || model === 'dune-viper-92';
  if (index < 2) {
    // Etched concentric rings for the V8, partial luminous arcs on the
    // high-revving cars, large block graduations on the truck and van.
    if (model === 'valkyrie-85' || model === 'bison-v8-74') {
      ctx.strokeStyle = accent;
      ctx.lineWidth = model === 'valkyrie-85' ? 6 : 2;
      for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, 61, start + arc * i / n, start + arc * (i + .88) / n);
        ctx.stroke();
      }
    }
    if (ivory || sport) {
      ctx.strokeStyle = accent;
      ctx.lineWidth = ivory ? 1.5 : 3;
      ctx.beginPath();
      ctx.arc(0, 0, ivory ? 50 : 94, start, start + arc);
      ctx.stroke();
    }
    if (index === 0) {
      ctx.lineWidth = utility ? 11 : 7;
      ctx.strokeStyle = warning;
      ctx.beginPath();
      ctx.arc(0, 0, 110, start + (arc * 0.89 * fit.rpm) / (n * 1000), start + arc);
      ctx.stroke();
    }
    label(ctx, index === 0 ? 'RPM' : 'SPEED', 0, -34, 14, accent);
  }
  for (let i = 0; i <= 4 * n; i++) {
    const f = i / (4 * n),
      angle = start + arc * f;
    const a = Math.cos(angle),
      b = Math.sin(angle),
      big = !(i % 4);
    const danger =
      index === 0 ? f * n * 1000 >= fit.rpm * 0.91 : index === 2 ? f <= 0.13 : index === 3 && f > 0.8;
    ctx.strokeStyle = danger ? warning : big ? ink : accent;
    ctx.lineWidth = big ? (utility ? 8 : 5) : 2;
    ctx.beginPath();
    ctx.moveTo(a * 115, b * 115);
    ctx.lineTo(a * (big ? 96 : 106), b * (big ? 96 : 106));
    ctx.stroke();
    if (big) label(ctx, dial.labels[i / 4], a * 79, b * 79, index > 1 ? 30 : index === 1 ? 19 : 23, ink);
  }
  label(ctx, dial.unit, 0, 65, index > 1 ? 24 : 18, accent);
  // The projecting hood shields the top of the large gauges from the
  // windscreen. Keep the lower half bright and the warning marks legible.
  // Bake this into the printed scale once, below the moving hand and lens.
  if (index < 2) {
    const hood = ctx.createRadialGradient(0, 28, 58, 0, 24, 144);
    hood.addColorStop(0, '#07050300');
    hood.addColorStop(.62, '#07050318');
    hood.addColorStop(1, ivory ? '#23120386' : '#03050976');
    ctx.beginPath();
    ctx.arc(0, 0, 118, 0, 2 * Math.PI);
    ctx.fillStyle = hood;
    ctx.fill();
  }
  // Narrow shadow from the retaining lip crosses the outer tick ends.
  ctx.beginPath();
  ctx.arc(0, 0, 117, 0, 2 * Math.PI);
  ctx.lineWidth = 9;
  ctx.strokeStyle = '#07080955';
  ctx.stroke();
  ctx.restore();
}

// Build all five face discs and gently convex glass covers as two draws.
// Lens reflections move with the driver's eye, clear of the hand pivots.
function discs(T, dials, glass) {
  const pos = [],
    uv = [],
    idx = [];
  for (const d of dials) {
    const first = pos.length / 3;
    const steps = glass ? 4 : 1;
    for (let ring = 0; ring <= steps; ring++) {
      const t = ring / steps;
      for (let j = 0; j < 40; j++) {
        const a = (Math.PI * j) / 20,
          u = t * Math.cos(a),
          v = t * Math.sin(a);
        const depth = glass ? -0.011 - d.r * 0.075 * (1 - t * t) : 0.006;
        pos.push(d.x + depth, d.y + v * d.r, d.z + u * d.r);
        uv.push((d.u + u * d.size) / 1024, 1 - (d.v - v * d.size) / 256);
        if (ring) {
          const k = first + (ring - 1) * 40 + j,
            next = k + (j === 39 ? -39 : 1);
          idx.push(k, k + 40, next + 40);
          if (ring > 1) idx.push(k, next + 40, next);
        }
      }
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return geometry;
}

export function mountInstruments(T, controls, kit, fit, model, add, driverZ) {
  const limit = Math.ceil(fit.rpm / 1000);
  const dials = [
    { name: 'Tachometer', unit: '×1000', labels: Array.from({ length: limit + 1 }, (_, i) => i) },
    { name: 'Speedometer', unit: 'km/h', labels: Array.from({ length: 11 }, (_, i) => i * 20) },
    { name: 'Fuel', unit: 'FUEL', labels: ['E', '½', 'F'] },
    { name: 'Coolant', unit: '°C', labels: [40, 80, 120] },
    { name: 'Throttle', unit: 'THR', labels: [0, 50, 100] },
  ];
  const faces = surface(T, 1024, 256);
  const detail = new T.Group();
  detail.name = 'Instrument hardware';
  detail.visible = false;
  controls.add(detail);
  for (const main of [true, false]) {
    const pod = new T.Group();
    pod.position.set(main ? 0.422 : 0.397, main ? -0.232 : -0.271, main ? 0 : -driverZ);
    detail.add(pod);
    const prefix = main ? 'Main' : 'Aux';
    add(pod, prefix + 'Sleeves ' + prefix + 'Bezels ' + prefix + 'Spindles');
    const pointer = new T.MeshBasicMaterial({ color: dialFinish[model][2] });
    for (let i = main ? 0 : 2; i < (main ? 2 : 5); i++) {
      const d = dials[i],
        offset = main ? (i ? 0.098 : -0.098) : (i - 3) * 0.069;
      Object.assign(d, {
        x: pod.position.x,
        y: pod.position.y,
        z: pod.position.z + offset,
        r: main ? 0.04995 : 0.02595,
        u: main ? 128 + i * 256 : 592 + (i - 2) * 168,
        v: 128,
        size: main ? 127 : 79,
      });
      printScale(faces.ctx, d.u, d.v, d.size, d, fit, model, i);
      const hand = kit.getObjectByName('SweepHand').clone();
      hand.name = d.name + ' needle';
      hand.material = pointer;
      hand.position.set(0.001, 0, offset);
      hand.scale.setScalar(main ? 1 : 0.52);
      pod.add(hand);
      d.hand = hand;
    }
  }
  faces.upload();
  const scale = new T.Mesh(discs(T, dials, false), new T.MeshBasicMaterial({ map: faces.map }));
  scale.name = 'Dial scales';
  controls.add(scale);
  const glass = new T.Mesh(
    discs(T, dials, true),
    new T.MeshStandardMaterial({
      color: 0x93aabe,
      roughness: 0.17,
      transparent: true,
      opacity: 0.095,
      depthWrite: false,
    }),
  );
  glass.name = 'Instrument glass';
  detail.add(glass);
  const lamps = [0x40ff72, 0x9aff44, 0xffcf34, 0xff6417, 0xff180c].map((color, i) => {
    const lamp = kit.getObjectByName('ShiftLens').clone();
    lamp.position.set(0.386, -0.168, (i - 2) * 0.031);
    lamp.material = new T.MeshBasicMaterial({ color });
    lamp.material.color.multiplyScalar(3);
    detail.add(lamp);
    return lamp;
  });
  const { map, ctx, upload } = surface(T, 160, 208);
  map.generateMipmaps = false;
  map.minFilter = T.LinearFilter;
  const lcd = ctx.createLinearGradient(0, 0, 30, 208);
  lcd.addColorStop(0, '#040709');
  lcd.addColorStop(.24, '#131d22');
  lcd.addColorStop(.49, '#0a1115');
  lcd.addColorStop(1, '#020406');
  const panel = new T.Mesh(new T.PlaneGeometry(0.082, 0.106), new T.MeshBasicMaterial({ map }));
  panel.position.set(0.427, -0.228, 0);
  panel.rotation.y = -Math.PI / 2;
  panel.name = 'Dash display';
  // Outside the driver camera only the printed faces are visible.
  // Keep a single dashboard draw on distant cars and in the mirrors.
  detail.add(panel);
  // Livery swaps must never paint a dial white, red or black.
  detail.traverse((o) => {
    if (o.isMesh) o.userData.raceEquipment = true;
  });
  scale.userData.raceEquipment = true;
  let previous = -1,
    next = 0,
    last = '';
  function update(c, now) {
    const on = !!c?.[0],
      rpm = on ? c[2] : 0,
      speed = on ? Math.abs(c[1]) * 3.6 : 0;
    const dt = (now - previous) * 0.001;
    const snap = previous < 0 || dt > 0.25 || dt < 0 || !on;
    // The numerals are screen printed. Only the backlight comes up at
    // night, keeping the white instrument card in the fastback subdued.
    scale.material.color.setScalar(!on ? 0.39 : c[9] ? (model === 'ironclad-v8' ? 0.74 : 1.18) : 0.96);
    previous = now;
    for (let i = 0; i < 5; i++) {
      const d = dials[i];
      const target = !on
        ? 0
        : clamp(
            i === 0
              ? rpm / (limit * 1000)
              : i === 1
                ? speed / 200
                : i === 2
                  ? c[3]
                  : i === 3
                    ? (c[4] - 40) / 80
                    : c[14],
          );
      const angle = start + arc * target;
      d.hand.rotation.x += (angle - d.hand.rotation.x) * (snap ? 1 : 1 - Math.exp(-dt * (i === 4 ? 27 : 18)));
      lamps[i].visible = rpm >= fit.rpm * (0.62 + 0.055 * i);
    }
    if (!snap && now < next) return;
    next = now + 50;
    const gear = on ? (['R', 'N', '1', '2', '3', '4', '5', '6'][Math.round(c[17]) + 1] ?? 'N') : '';
    const warning = !on
      ? ''
      : c[8]
        ? 'BRAKE'
        : !c[5]
          ? 'OIL'
          : !c[6]
            ? 'BATT'
            : c[7]
              ? 'PARK'
              : rpm > fit.rpm * 0.86
                ? 'SHIFT'
                : '';
    const left = on && c[12] && c[10],
      right = on && c[12] && c[11],
      hi = on && c[9] > 1;
    const aux = on ? Math.round(c[4]) + '° ' + Math.round(c[3] * 100) + '%' : '';
    const value = String(Math.round(speed)).padStart(3, '0');
    const key = gear + warning + left + right + hi + aux + value;
    if (key === last) return;
    last = key;
    ctx.fillStyle = lcd;
    ctx.fillRect(0, 0, 160, 208);
    if (on) {
      // At the driver eye the steering column covers the centre of the
      // lower half of the panel. Keep temperature and fuel above its lip.
      label(ctx, gear, 80, 29, 48, fit.color);
      label(ctx, warning || value, 80, 66, warning ? 32 : 38, warning ? '#ff4f37' : '#fff4e1');
      label(ctx, aux, 80, 96, 21, fit.color);

      if (left) label(ctx, '◀', 20, 51, 28, '#66ff98');
      if (right) label(ctx, '▶', 140, 51, 28, '#66ff98');
      if (hi) label(ctx, 'HI', 132, 13, 19, '#6cbfff');
    }
    upload();
  }
  update(null, 0);
  return (c, now, driver) => {
    detail.visible = driver;
    if (driver && c) update(c, now);
    else if (!driver) previous = -1;
  };
}
