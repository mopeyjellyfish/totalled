import {ARMOR_KG, ARMOR_NAMES} from './vehicles/registry.mjs';
// Draw with an inverted Y transform. WebGPU can upload RGBA directly
// without external canvas copies or allocating an intermediate flip texture.
export function garageTexture(T, ctx) {
  const {width, height} = ctx.canvas;
  const pixels = ctx.getImageData(0, 0, width, height);
  const tex = new T.DataTexture(new Uint8Array(pixels.data.buffer), width, height);
  tex.flipY = false;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Painted steel signs, pit equipment and practical lights in garage coordinates.
// All picking uses the same meshes as the renderer, including the moving tags.
export function buildPitEquipment(T, { group, cork, table, hits, vehicles, paints, bay }) {
  const steel = new T.MeshStandardMaterial({ color: 0x292c2b, roughness: 0.43, metalness: 0.62 });
  const brass = new T.MeshStandardMaterial({ color: 0xc39b59, roughness: 0.36, metalness: 0.63 });
  const box = new T.BoxGeometry();
  const plane = new T.PlaneGeometry();
  const tags = [];
  const amber = new T.Color(0xff8a23);
  const gold = new T.Color(0xffdc74);
  const lamp = () => new T.MeshBasicMaterial({ color: amber });
  const edge = { corkboard: lamp(), map: lamp(), garage: lamp() };

  function part(parent, geo, mat, x, y, z, w = 1, h = 1, d = 1) {
    const obj = new T.Mesh(geo, mat);
    obj.position.set(x, y, z);
    obj.scale.set(w, h, d);
    parent.add(obj);
    return obj;
  }
  function mount(parent, x, y, z, yaw = 0) {
    const frame = new T.Group();
    frame.position.set(x, y, z);
    frame.rotation.y = yaw;
    parent.add(frame);
    return frame;
  }
  function pick(mesh, station, kind, id) {
    const hit = { mesh, station, kind, id, group: mesh };
    hits.push(hit);
    return hit;
  }

  // Bake all typography, worn edges and rivets once per plate, in sRGB.
  function enamel(parent, x, y, z, w, h, color, draw, res = 512) {
    const frame = mount(parent, x, y, z);
    const canvas = document.createElement('canvas');
    const W = canvas.width = res;
    const H = canvas.height = Math.round(res * h / w);
    const c = canvas.getContext('2d', {willReadFrequently:true});
    c.setTransform(1, 0, 0, -1, 0, H);
    function repaint(draw) {
      c.fillStyle = color;
      c.fillRect(0, 0, W, H);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      draw(c, W, H);
      const b = Math.min(W, H);
      c.strokeStyle = '#fceccc99';
      c.lineWidth = b * 0.016;
      c.strokeRect(b * 0.042, b * 0.042, W - b * 0.084, H - b * 0.084);
      for (let i = 0; i < 740; i++) {
        c.fillStyle = i % 2 ? '#100c0940' : '#f8dbac33';
        c.fillRect((i * 83.17) % W, (i * i * 1.37) % H, 1 + i % 6, 1 + i % 2);
      }
      for (const px of [0.09 * b, W - 0.09 * b]) {
        for (const py of [0.09 * b, H - 0.09 * b]) {
          c.beginPath();
          c.arc(px, py, b * 0.026, 0, Math.PI * 2);
          c.fillStyle = '#312e25';
          c.fill();
          c.fillStyle = '#e2dac3';
          c.fillRect(px - b * 0.017, py - b * 0.016, b * 0.03, b * 0.012);
        }
      }
    }
    repaint(draw);
    const tex = garageTexture(T, c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new T.MeshStandardMaterial({ map: tex, roughness: 0.48, metalness: 0.14,
      emissive: 0xffdeb0, emissiveMap: tex, emissiveIntensity: 0.18 });
    const depth = Math.min(h * 0.12, 0.055);
    part(frame, box, steel, 0, 0, -depth / 2, w + 0.009, h + 0.009, depth);
    const face = part(frame, plane, mat, 0, 0, 0.002, w, h);
    return { frame, face, redraw(fn) {
      repaint(fn);
      tex.image.data.set(c.getImageData(0, 0, W, H).data);
      tex.needsUpdate = true;
    } };
  }

  function tag(plate, station, kind, id) {
    const hit = pick(plate.face, station, kind, id);
    tags.push({ ...plate, hit, rest: plate.frame.position.z });
    return plate;
  }
  function arrow(parent, station, dir, x, y, z, size) {
    const plate = enamel(parent, x, y, z, size, size, '#f9ad22', (c, w, h) => {
      c.fillStyle = '#1b1915';
      c.save();
      c.translate(w / 2, h / 2);
      c.scale(dir * w, h);
      c.beginPath();
      c.moveTo(-0.34, -0.09);
      for (const [u, v] of [[0, -0.09], [0, -0.31], [0.35, 0], [0, 0.31], [0, 0.09], [-0.34, 0.09]]) c.lineTo(u, v);
      c.fill();
      c.restore();
    }, 128);
    tag(plate, station, 'travel', dir);
    return plate.frame;
  }
  function checks(c, w, h) {
    const s = h / 6;
    for (let y = 0; y < 6; y++) for (let x = 0; x < 4; x++) {
      c.fillStyle = (x + y) % 2 ? '#201f1b' : '#fff3ca';
      c.fillRect(x * s, y * s, s + 1, s + 1);
      c.fillRect(w - (x + 1) * s, y * s, s + 1, s + 1);
    }
  }

  const marquee = enamel(group, -1.84, 3.36, -5.61, 4.72, 0.86, '#17252a', (c, w, h) => {
    checks(c, w, h);
    c.font = 'italic 1000 ' + h * 0.83 + 'px sans-serif';
    for (const [ink, shift] of [['#cc3418', 0.047], ['#fff1c7', 0]]) {
      c.fillStyle = ink;
      c.fillText('TOTALLED', w * (0.494 - shift * 0.1), h * (0.53 + shift), w * 0.71);
    }
  }, 2048);
  marquee.frame.rotation.x = 0.11;
  marquee.face.material.emissiveIntensity = 0.62;
  for (const x of [-3.89, 0.2]) part(group, box, steel, x, 3.98, -5.68, 0.055, 0.68, 0.06);

  // Recessed illuminated trim around the three things you can approach.
  for (const sign of [-1, 1]) {
    part(cork, box, edge.corkboard, 0, sign * 0.663, 0.068, 2.16, 0.013, 0.014);
    part(cork, box, edge.corkboard, sign * 1.08, 0, 0.068, 0.013, 1.34, 0.014);
    part(table, box, edge.map, 0, 0.03, sign * 0.546, 1.58, 0.01, 0.012);
    part(table, box, edge.map, sign * 0.79, 0.03, 0, 0.012, 0.01, 1.1);
    arrow(cork, 'corkboard', sign, sign * 0.87, -0.47, 0.102, 0.214).rotation.z = -sign * 0.045;
    arrow(table, 'map', sign, sign * 0.68, 0.048, 0.4, 0.162).rotation.x = -Math.PI / 2;
  }
  const ring = part(group, new T.RingGeometry(2.425, 2.465, 96), edge.garage, 2, 0.038, 1.2);
  ring.rotation.x = -Math.PI / 2;
  const pin = part(table, new T.RingGeometry(0.065, 0.076, 48), lamp(), 0, 0.039, 0.095);
  pin.rotation.x = -Math.PI / 2;

  // A floor-standing pit board at the left of the turntable, facing the bay camera.
  const yaw = Math.atan2(bay.pos[0] - bay.target[0], bay.pos[2] - bay.target[2]);
  const rack = mount(group, bay.pos[0] - 4.62 * Math.sin(yaw) - 1.83 * Math.cos(yaw),
    0, bay.pos[2] - 4.62 * Math.cos(yaw) + 1.83 * Math.sin(yaw), yaw + 0.21);
  rack.name = 'PitBoard';
  for (const side of [-1, 1]) {
    part(rack, box, steel, side * 0.46, 0.54, -0.07, 0.05, 1.08, 0.055);
    part(rack, box, steel, side * 0.46, 0.036, -0.07, 0.085, 0.07, 0.55);
  }
  part(rack, box, steel, 0, 1.02, 0, 1.23, 1.31, 0.09);
  for (const y of [0.38, 1.68]) part(rack, box, brass, 0, y, 0.028, 1.26, 0.024, 0.064);
  vehicles.forEach((v, i) => {
    const tagPlate = enamel(rack, (i % 3 - 1) * 0.38, 1.21 - Math.floor(i / 3) * 0.255, 0.082,
      0.34, 0.216, v.livery.paintHex, (c, w, h) => {
        c.fillStyle = '#fff3d3';
        c.font = 'italic 1000 ' + h * 0.88 + 'px sans-serif';
        c.fillText(v.livery.number, w * 0.48, h * 0.55, w * 0.74);
      }, 256);
    tag(tagPlate, 'garage', 'vehicle', i);
  });
  function drawHeader(v, level) {
    return (c,w,h) => {
      c.fillStyle = '#202622';
      c.font = 'italic 1000 ' + h * 0.51 + 'px sans-serif';
      c.fillText(v.name.toUpperCase(), w / 2, h * 0.365, w * 0.9);
      c.fillStyle = '#a6371f';
      c.font = '900 ' + h * 0.26 + 'px sans-serif';
      const kg = v.curbMassKg + ARMOR_KG[level];
      c.fillText(v.driveLabel + ' / ' + ARMOR_NAMES[level].toUpperCase() + ' / ' + kg + ' KG',
        w / 2, h * 0.76, w * .9);
    };
  }
  const header = enamel(rack, 0, 1.503, 0.086, 1.14, 0.254, '#eee0be', drawHeader(vehicles[0], 1));
  let headerKey = 1;
  for (let i = 0; i < 3; i++) {
    const shield = enamel(rack, (i - 1) * 0.235, 0.682, 0.08, 0.203, 0.18, '#36494a', (c, w, h) => {
      c.fillStyle = ['#f3efda','#ffb017','#ff481a'][i];
      c.beginPath();
      c.moveTo(w * 0.24, h * 0.17);
      c.lineTo(w * 0.76, h * 0.17);
      c.lineTo(w * 0.76, h * 0.55);
      c.lineTo(w * 0.5, h * 0.84);
      c.lineTo(w * 0.24, h * 0.55);
      c.fill();
      c.fillStyle = '#21221e';
      for (let k = 0; k <= i; k++) c.fillRect(w * (0.47 + (k - i * 0.5) * 0.114), h * 0.27, w * 0.063, h * 0.31);
    }, 128);
    tag(shield, 'garage', 'armor', i);
  }
  for (const sign of [-1, 1]) arrow(rack, 'garage', sign, sign * 0.469, 0.683, 0.08, 0.192);
  const swatches = mount(rack, 0, 0.49, 0.059);
  paints.forEach((paint, i) => {
    const chip = part(swatches, box, new T.MeshStandardMaterial({ color: paint.hex, roughness: 0.22,
      metalness: 0.4, emissive: paint.hex }), (i - 2.5) * 0.19, 0, 0, 0.162, 0.105, 0.02);
    tags.push({ frame: chip, face: chip, rest: 0, hit: pick(chip, 'garage', 'paint', i) });
  });

  // Starting tree on the near side of the open shutter. The bulbs go green in sequence.
  const tree = mount(group, 2.2, 0, 3.37, -1.34);
  part(tree, box, steel, 0, 0.98, 0, 0.085, 1.96, 0.085);
  part(tree, box, steel, 0, 0.045, 0, 0.64, 0.09, 0.52);
  const housing = part(tree, box, steel, 0, 1.58, 0.02, 0.55, 1.43, 0.18);
  pick(housing, 'confirm', 'start', 0);
  const bulbs = [0, 1, 2].map(i => {
    const y = 2.005 - i * 0.42;
    part(tree, new T.CylinderGeometry(0.191, 0.18, 0.11, 24), brass, 0, y, 0.13).rotation.x = Math.PI / 2;
    const bulb = part(tree, new T.SphereGeometry(0.158, 20, 14), lamp(), 0, y, 0.181, 1, 1, 0.56);
    return bulb;
  });
  const exit = enamel(tree, 0, 2.45, 0.07, 1.05, 0.24, '#161716', (c, w, h) => {
    checks(c, w, h);
    c.fillStyle = '#ffdd91';
    c.font = 'italic 1000 ' + h * 0.66 + 'px sans-serif';
    c.fillText('PIT EXIT', w / 2, h * 0.54, w * 0.63);
  });
  pick(exit.face, 'confirm', 'start', 0);
  arrow(tree, 'confirm', -1, 0, 0.565, 0.095, 0.4);
  const green = new T.Color(0x53ff83);
  // The stands travel on the floor as the camera enters or leaves a bay.
  // Ease from their current position so a reversal never teleports a prop.
  const stands = [
    { root: rack, station: 'garage', x: rack.position.x, z: rack.position.z, dx: -1.72, dz: -2.18, t: 0 },
    { root: tree, station: 'confirm', x: tree.position.x, z: tree.position.z, dx: 0, dz: 2.56, t: 0 },
  ];
  let timeInStation = 0;
  let lastStation;
  function update(dt, time, station, hover, selection, rolling, orbit) {
    if (station !== lastStation) timeInStation = 0;
    timeInStation += dt;
    lastStation = station;
    const pulse = 0.5 + 0.5 * Math.sin(time * 3.4);
    for (const key in edge) {
      const focus = (hover?.kind === 'station' && hover.id === key) ||
        (key === 'garage' && hover?.kind === 'start');
      edge[key].color.copy(focus ? gold : amber).multiplyScalar(focus ? 4.5 :
        station === 'establishing' ? 1.35 + 1.25 * pulse : 0.68);
    }
    pin.scale.setScalar(0.97 + 0.26 * pulse);
    pin.material.color.copy(gold).multiplyScalar(hover?.kind === 'location' ? 4 : 1.3 + pulse);
    for (const stand of stands) {
      const show = station === stand.station && !orbit;
      stand.t = Math.max(0, Math.min(1, stand.t + dt * (show ? 3.8 : -6.5)));
      const offset = 1 - stand.t * stand.t * (3 - 2 * stand.t);
      stand.root.visible = stand.t > 0;
      stand.root.position.set(stand.x + offset * stand.dx, 0, stand.z + offset * stand.dz);
    }
    const k = 1 - Math.exp(-dt * 15);
    if (rack.visible) {
      const preview = hover?.kind === 'vehicle' ? hover.id : selection.vehicle;
      const armor = hover?.kind === 'armor' ? hover.id : selection.armor;
      const key = preview*3+armor;
      if (key !== headerKey) {
        header.redraw(drawHeader(vehicles[preview], armor));
        headerKey = key;
      }
      swatches.visible = selection.vehicle === 0;
    }
    if (tree.visible) {
      bulbs.forEach((b, i) => {
        const lit = rolling || timeInStation > 0.21 + i * 0.12;
        b.material.color.copy(lit ? green : amber).multiplyScalar(lit ? (hover?.kind === 'start' ? 4 : 1.65 + pulse) : 0.3);
      });
    }
    for (const { frame, face, hit, rest } of tags) {
      if (hit.station !== station) continue;
      const selected = selection[hit.kind] === hit.id;
      const hot = hover === hit;
      frame.position.z += (rest + (hot ? 0.035 : selected ? 0.02 : 0) - frame.position.z) * k;
      const m = face.material;
      m.emissiveIntensity += ((hot ? 1.5 : selected ? 0.94 : 0.14) - m.emissiveIntensity) * k;
    }
  }
  return { update };
}
