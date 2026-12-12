import { dressHarborBank } from './bankInterior';
import { dressJewelryExchange } from './jewelryInterior';
import { dressArtGallery } from './galleryInterior';
import { dressCasino } from './casinoInterior';
import { dressArmoredDepot } from './depotInterior';
import { dressEvidenceLockup } from './lockupInterior';
import { streetLayout } from '../data/streetLayout';
import { propPose, type PropFallState } from './propMeshes';
import * as THREE from 'three';
import { sampleHeightfield, type Heightfield } from '../data/terrain';
import { buildStreetDressing } from './streetDressing';
import { PALETTE, applyWindowUVs, createDistantSkyline, createNeonSign, createStreetLighting, createWindowMaterial, neonMaterial, eraGrade } from './atmosphere';
import type { BridgeDef, BuildingDef, CityConfig, DoorSide, HideoutRackState, RampDef, RoadDef, StreetGantryDef } from '../data/types';

export interface BridgeVisualHandle {
  statusBarMat: THREE.MeshStandardMaterial;
  barricadeGroup: THREE.Group;
}

export interface BuiltCityScene {
  root: THREE.Group;
  secretBeacons: THREE.Mesh[];
  /** Hides the freight/shop ground rings at the pinned destination, under the player and under parked vehicles. */
  updateNodeRings: (
    wp: { x: number; z: number } | null,
    from: { x: number; z: number },
    vehicles?: readonly { pos: { x: number; z: number } }[]
  ) => void;
  bridgeHandles: Map<string, BridgeVisualHandle>;
  rackGroup: THREE.Group;
  updateRacks: (racks: HideoutRackState[]) => void;
  /** Draw knocked-over street props lying where they fell (and standing again once they respawn) */
  updateProps: (bodies: readonly PropFallState[]) => void;
}

function flatMat(color: number, roughness = 0.82, metalness = 0.08): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: eraGrade(color),
    roughness,
    metalness,
    flatShading: true,
  });
}

/**
 * Marks a material as a thin overlay lying on another opaque surface (a lane dash on the road, the parking
 * pad on a drivable roof). These sit only 1-4 cm above what they cover, which depth precision cannot
 * separate at a distance, so they flickered or lost to the surface below depending on draw order. Polygon
 * offset pulls them toward the camera in depth only (no visible shift). Keep it to small overlays: on a large
 * surface the offset grows at grazing angles and hides decals above it (the street-lamp light pools).
 */
function overlay<T extends THREE.Material>(mat: T, layer: number): T {
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -layer;
  mat.polygonOffsetUnits = -layer * 2;
  return mat;
}

function createSignTexture(title: string, subtitle?: string, bgHex = '#1e3a5f', titleSize = 32): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = 6;
  ctx.strokeRect(6, 6, 500, 116);

  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.font = `bold ${titleSize}px monospace`;
  ctx.fillText(title, 256, subtitle ? 58 : 76, 472);

  if (subtitle) {
    ctx.fillStyle = '#fcd34d';
    ctx.font = 'bold 20px monospace';
    ctx.fillText(subtitle, 256, 96);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createServiceStairMesh(ramp: RampDef): THREE.Group {
  const group = new THREE.Group();
  const height = ramp.topY - ramp.baseY;
  const count = Math.ceil(height / 0.24);
  const run = ramp.length / count;
  const rise = height / count;
  const steps = flatMat(ramp.color, 0.81, 0.18);
  const handrail = flatMat(0x424f49, 0.58, 0.48);
  const edges = flatMat(ramp.stripeColor, 0.65, 0.12);
  for (let i = 0; i < count; i++) {
    const z = -ramp.length / 2 + (i + 0.5) * run;
    const y = (i + 0.5) * rise;
    const step = new THREE.Mesh(new THREE.BoxGeometry(ramp.width, rise + 0.13, run), steps);
    step.position.set(0, y - (rise + 0.13) / 2, z);
    step.receiveShadow = true;
    const edge = new THREE.Mesh(new THREE.BoxGeometry(ramp.width, 0.032, 0.07), edges);
    edge.position.set(0, y + 0.012, z - run * 0.44);
    group.add(step, edge);
    if (i % 4 === 0) for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.95, 0.12), handrail);
      post.position.set(side * (ramp.width / 2 - 0.1), y + 0.47, z);
      group.add(post);
    }
  }
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.13, Math.hypot(ramp.length, height)), handrail);
    rail.position.set(side * (ramp.width / 2 - 0.1), 0.95 + height / 2, 0);
    rail.rotation.x = -Math.atan2(height, ramp.length);
    group.add(rail);
  }
  group.position.set(ramp.x, ramp.baseY, ramp.z);
  group.rotation.y = Math.atan2(ramp.dirX, ramp.dirZ);
  return group;
}

function createSolidRampMesh(ramp: RampDef): THREE.Group {
  const group = new THREE.Group();
  const h = ramp.topY - ramp.baseY;
  const hw = ramp.width * 0.5;
  const hl = ramp.length * 0.5;

  const L0 = [-hw, 0, -hl];
  const R0 = [hw, 0, -hl];
  const L1b = [-hw, 0, hl];
  const R1b = [hw, 0, hl];
  const L1t = [-hw, h, hl];
  const R1t = [hw, h, hl];

  const positions: number[] = [];
  const pushTri = (a: number[], b: number[], c: number[]) => positions.push(...a, ...b, ...c);
  pushTri(L0, L1t, R1t);
  pushTri(L0, R1t, R0);
  pushTri(L1b, R1b, R1t);
  pushTri(L1b, R1t, L1t);
  pushTri(L0, L1b, L1t);
  pushTri(R0, R1t, R1b);
  pushTri(L0, R0, R1b);
  pushTri(L0, R1b, L1b);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();

  const wedge = new THREE.Mesh(geo, flatMat(ramp.color, 0.85, 0.1));
  wedge.castShadow = true;
  wedge.receiveShadow = true;
  group.add(wedge);

  const slopeLen = Math.hypot(ramp.length, h);
  const slopeAngle = Math.atan2(h, ramp.length);
  const stripeGroup = new THREE.Group();
  stripeGroup.position.set(0, h * 0.5 + 0.02, 0);
  stripeGroup.rotation.x = -slopeAngle;

  const curbGeo = new THREE.BoxGeometry(0.28, 0.08, slopeLen);
  const curbMat = flatMat(ramp.stripeColor, 0.55, 0.15);
  const leftCurb = new THREE.Mesh(curbGeo, curbMat);
  leftCurb.position.set(-hw + 0.16, 0.03, 0);
  const rightCurb = new THREE.Mesh(curbGeo, curbMat);
  rightCurb.position.set(hw - 0.16, 0.03, 0);
  stripeGroup.add(leftCurb, rightCurb);

  const barCount = ramp.category === 'stunt' || ramp.category === 'canal_stunt' ? 4 : 3;
  for (let i = 0; i < barCount; i++) {
    const frac = -0.32 + (i / Math.max(1, barCount - 1)) * 0.72;
    const barW = ramp.category === 'garage' || ramp.category === 'return' ? ramp.width * 0.38 : ramp.width * 0.62;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(barW, 0.025, 0.55), curbMat);
    bar.position.set(0, 0.015, frac * slopeLen);
    stripeGroup.add(bar);
  }
  group.add(stripeGroup);

  group.position.set(ramp.x, ramp.baseY, ramp.z);
  group.rotation.y = Math.atan2(ramp.dirX, ramp.dirZ);
  return group;
}

/**
 * Renders a hollow walkable Hero Interior building with open doorway, lintel, interior floor & landmark furniture.
 */
function createHollowInteriorBuilding(b: BuildingDef): THREE.Group {
  const group = new THREE.Group();
  group.position.set(b.x, b.baseY, b.z);
  const intr = b.interior!;
  const t = intr.wallThickness;
  const hw = b.width * 0.5;
  const hd = b.depth * 0.5;
  const h = b.height;
  const wallMat = flatMat(b.color, 0.84, 0.06);
  const accentMat = neonMaterial(b.accentColor ?? 0xe6b43c, b.paintedShopSign ? 0.9 : 2.6);
  // hand-dressed interiors bring their own roof (walkable decks), signage and lighting
  const detailed = intr.detailedBank || intr.dressing !== undefined;

  // Interior floor slab flush at y = 0.03
  const floor = new THREE.Mesh(new THREE.BoxGeometry(b.width - t, 0.06, b.depth - t), flatMat(intr.floorColor, 0.9, 0.05));
  floor.position.y = 0.03;
  floor.receiveShadow = true;
  group.add(floor);

  if (!detailed) {
    const roof = new THREE.Mesh(new THREE.BoxGeometry(b.width, 0.55, b.depth), wallMat);
    roof.position.y = h - 0.275;
    roof.castShadow = true;
    roof.receiveShadow = true;
    group.add(roof);

    const band = new THREE.Mesh(new THREE.BoxGeometry(b.width + 0.2, 0.7, b.depth + 0.2), accentMat);
    band.position.y = h - 0.4;
    group.add(band);
  }

  const addWall = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), wallMat);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  };

  const addDoorWallNS = (zPos: number, off = 0, doorWidth = intr.doorWidth, doorHeight = intr.doorHeight) => {
    const leftW = hw + off - doorWidth * 0.5;
    const rightW = hw - off - doorWidth * 0.5;
    addWall(-hw + leftW * 0.5, h * 0.5, zPos, leftW, h, t);
    addWall(hw - rightW * 0.5, h * 0.5, zPos, rightW, h, t);
    const lintelH = h - doorHeight;
    if (lintelH > 0.1) addWall(off, doorHeight + lintelH * 0.5, zPos, doorWidth, lintelH, t);
    // Glowing doorway header strip
    const glow = new THREE.Mesh(
      new THREE.BoxGeometry(doorWidth + 0.4, 0.26, t + 0.15),
      new THREE.MeshStandardMaterial({ color: b.accentColor ?? 0xe6b43c, emissive: b.accentColor ?? 0xe6b43c, emissiveIntensity: detailed ? 1.15 : 2.6, flatShading: true })
    );
    glow.position.set(off, doorHeight + 0.16, zPos);
    group.add(glow);
  };

  const addDoorWallEW = (xPos: number, off = 0, doorWidth = intr.doorWidth, doorHeight = intr.doorHeight) => {
    const northD = hd + off - doorWidth * 0.5;
    const southD = hd - off - doorWidth * 0.5;
    addWall(xPos, h * 0.5, -hd + northD * 0.5, t, h, northD);
    addWall(xPos, h * 0.5, hd - southD * 0.5, t, h, southD);
    const lintelH = h - doorHeight;
    if (lintelH > 0.1) addWall(xPos, doorHeight + lintelH * 0.5, off, t, lintelH, doorWidth);
    const glow = new THREE.Mesh(
      new THREE.BoxGeometry(t + 0.15, 0.26, doorWidth + 0.4),
      new THREE.MeshStandardMaterial({ color: b.accentColor ?? 0xe6b43c, emissive: b.accentColor ?? 0xe6b43c, emissiveIntensity: detailed ? 1.15 : 2.6, flatShading: true })
    );
    glow.position.set(xPos, doorHeight + 0.16, off);
    group.add(glow);
  };

  const doorOff = (side: DoorSide) => intr.doorOffsets?.[side] ?? 0;
  const doorW = (side: DoorSide) => intr.doorSizes?.[side]?.width ?? intr.doorWidth;
  const doorH = (side: DoorSide) => intr.doorSizes?.[side]?.height ?? intr.doorHeight;
  const openings = [intr.doorSide, intr.secondaryDoorSide, ...(intr.additionalDoorSides ?? [])];
  if (openings.includes('north')) addDoorWallNS(-hd + t * 0.5, doorOff('north'), doorW('north'), doorH('north'));
  else addWall(0, h * 0.5, -hd + t * 0.5, b.width, h, t);

  if (openings.includes('south')) addDoorWallNS(hd - t * 0.5, doorOff('south'), doorW('south'), doorH('south'));
  else addWall(0, h * 0.5, hd - t * 0.5, b.width, h, t);

  if (openings.includes('west')) addDoorWallEW(-hw + t * 0.5, doorOff('west'), doorW('west'), doorH('west'));
  else addWall(-hw + t * 0.5, h * 0.5, 0, t, h, b.depth);

  if (openings.includes('east')) addDoorWallEW(hw - t * 0.5, doorOff('east'), doorW('east'), doorH('east'));
  else addWall(hw - t * 0.5, h * 0.5, 0, t, h, b.depth);

  if (intr.role !== 'quick_stop' && !intr.dressing) addNeonDressing(group, b);
  if (b.garageBayNumber !== undefined) {
    const texture = createSignTexture(`BAY ${b.garageBayNumber}`, undefined, '#302e29', 58);
    if (texture) {
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.9), new THREE.MeshBasicMaterial({ map: texture }));
      plate.position.set(0, intr.doorHeight + 0.9, -hd - 0.15);
      plate.rotation.y = Math.PI;
      group.add(plate);
    }
  }
  const interiorLight = new THREE.PointLight(b.accentColor ?? 0xffc878, detailed ? 4 : 18, 26, 1.6);
  interiorLight.position.set(0, Math.min(h - 0.8, 3.6), 0);
  group.add(interiorLight);

  // Role-specific interior landmarks
  if (intr.role === 'quick_stop') {
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(b.width - 1.2, 0.25, 2), flatMat(b.accentColor ?? b.color, 0.72));
    canopy.position.set(0, intr.doorHeight + 0.46, hd + 0.85);
    canopy.castShadow = true;
    group.add(canopy);
    const signWidth = Math.min(7.2, b.width - 2);
    const paintedTexture = b.paintedShopSign ? createSignTexture(b.name.toUpperCase(), undefined, '#39312a', 54) : null;
    const sign = paintedTexture
      // lit from inside: the colour lifts above 1 so the painted sign glows at night like its neighbours' neon
      ? new THREE.Mesh(new THREE.PlaneGeometry(signWidth, signWidth / 4), new THREE.MeshBasicMaterial({ map: paintedTexture, color: new THREE.Color(1.4, 1.4, 1.4) }))
      : createNeonSign(b.name, b.accentColor ?? b.color, signWidth);
    sign.position.set(0, canopy.position.y + 0.15 + signWidth / 8, hd + 0.15);
    group.add(sign);
    const windowWidth = (b.width - intr.doorWidth) * 0.5 - 1.1;
    // shop windows show a lit interior (warm glow), so a Quick Stop reads as open at night
    const glass = new THREE.MeshStandardMaterial({ color: 0x30495a, roughness: 0.2, metalness: 0.45, emissive: 0xffb36a, emissiveIntensity: 0.055, flatShading: true });
    for (const side of [-1, 1]) {
      const window = new THREE.Mesh(new THREE.BoxGeometry(windowWidth, 1.7, 0.14), glass);
      window.position.set(side * (intr.doorWidth / 2 + (windowWidth + 1.1) / 2), 1.7, hd + 0.02);
      group.add(window);
    }
    // a side window toward the front of each side wall, so a Quick Stop seen down the street isn't a blank box
    const sideDepth = Math.min(4, b.depth * 0.35);
    for (const side of [-1, 1]) {
      const window = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.5, sideDepth), glass);
      window.position.set(side * (hw + 0.02), 1.8, hd - 1.2 - sideDepth / 2);
      group.add(window);
    }
  } else if (intr.detailedBank) {
    dressHarborBank(group);
  } else if (intr.dressing === 'jewelry_exchange') {
    dressJewelryExchange(group);
  } else if (intr.dressing === 'art_gallery') {
    dressArtGallery(group);
  } else if (intr.dressing === 'casino') {
    dressCasino(group);
  } else if (intr.dressing === 'armored_depot') {
    dressArmoredDepot(group);
  } else if (intr.dressing === 'evidence_lockup') {
    dressEvidenceLockup(group);
  } else if (intr.role === 'bank_vault') {
    const vaultDoor = new THREE.Mesh(new THREE.BoxGeometry(4.2, 3.4, 0.6), flatMat(0x475569, 0.35, 0.75));
    vaultDoor.position.set(0, 1.7, -hd + 2.2);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.65, 0.1, 8, 12), flatMat(0xf5b700, 0.3, 0.8));
    wheel.position.set(0, 1.7, -hd + 2.6);
    group.add(vaultDoor, wheel);
  } else if (intr.role === 'lab') {
    const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.2, 1.4), flatMat(0x1e293b, 0.4, 0.5));
    consoleBox.position.set(hw - 3.2, 1.1, 0);
    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(3.6, 0.8, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x14b8a6, emissive: 0x14b8a6, emissiveIntensity: 0.7 })
    );
    screen.position.set(hw - 3.2, 1.6, 0.72);
    group.add(consoleBox, screen);
  } else if (intr.role === 'front_shop') {
    for (let i = -2; i <= 2; i++) {
      const washer = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.2, 1.2), flatMat(0xe2e8f0, 0.4, 0.3));
      washer.position.set(-hw + 2.2, 0.6, i * 2.0);
      group.add(washer);
    }
  } else if (intr.role === 'hideout') {
    // Stash Vault & Terminal inside Hideout Garage Bay 1
    const desk = new THREE.Mesh(new THREE.BoxGeometry(3.6, 1.1, 1.4), flatMat(0x334155, 0.6, 0.3));
    desk.position.set(0, 0.55, hd - 2.6);
    const monitor = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 0.75, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x10b981, emissiveIntensity: 0.75 })
    );
    monitor.position.set(0, 1.45, hd - 2.6);
    group.add(desk, monitor);
  }

  return group;
}

/** Corner neon tubes, a facade sign and rooftop beacon: gives every tower its own neon identity. */
function addNeonDressing(group: THREE.Group, b: BuildingDef): void {
  const seed = Math.abs(Math.floor(b.x * 7 + b.z * 13));
  const col = b.accentColor ?? PALETTE.neon[seed % PALETTE.neon.length];
  const col2 = PALETTE.neon[(seed + 2) % PALETTE.neon.length];
  const tubeMat = neonMaterial(col2, 3);
  if (b.height >= 9) {
    for (const [sx, sz] of [[-1, -1], [1, 1]]) {
      const tube = new THREE.Mesh(new THREE.BoxGeometry(0.3, b.height - 4, 0.3), tubeMat);
      tube.position.set(sx * (b.width / 2 + 0.1), 2.5 + (b.height - 4) / 2, sz * (b.depth / 2 + 0.1));
      group.add(tube);
    }
  }
  // Facade sign on the south (+z) face and, for wide towers, the east face.
  const signW = Math.min(b.width - 2, 14);
  if (signW >= 5 && b.height >= 6) {
    const sign = createNeonSign(b.name, col, signW);
    sign.position.set(0, Math.min(b.height - 2.5, 5.2 + (seed % 3) * 2.4), b.depth / 2 + 0.15);
    group.add(sign);
    if (b.depth - 2 >= 5) {
      const side = createNeonSign(b.name, col2, Math.min(b.depth - 2, 14));
      side.position.set(b.width / 2 + 0.15, Math.min(b.height - 2.5, 4.6 + (seed % 4) * 2), 0);
      side.rotation.y = Math.PI / 2;
      group.add(side);
    }
  }
  if (b.noRoofBeacon) return;
  const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), neonMaterial(0xff2030, 4));
  beacon.position.set(b.width * 0.3, b.height + (b.crownHeight ?? 0) + 0.4, b.depth * 0.3);
  group.add(beacon);
}

function createBuildingMesh(b: BuildingDef): THREE.Group {
  if (b.interior) return createHollowInteriorBuilding(b);

  const group = new THREE.Group();
  group.position.set(b.x, b.baseY, b.z);

  const bodyGeo = new THREE.BoxGeometry(b.width, b.height, b.depth);
  applyWindowUVs(bodyGeo, b.width, b.height, b.depth);
  const bodyMat = b.houseRoof ? flatMat(b.color, 0.91) : createWindowMaterial(b.color, 1.25);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = b.height * 0.5;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  if (!b.houseRoof) {
    const lobbyH = Math.min(3.2, b.height * 0.45);
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(b.width + 0.14, lobbyH, b.depth + 0.14), flatMat(0x3a3e45, 0.88, 0.1));
    plinth.position.y = lobbyH * 0.5;
    plinth.receiveShadow = true;
    group.add(plinth);
  }

  if (b.accentColor) {
    const bandH = b.roofDriveable ? 0.55 : 1.1;
    const accent = new THREE.Mesh(new THREE.BoxGeometry(b.width + 0.22, bandH, b.depth + 0.22), neonMaterial(b.accentColor, 2.6));
    accent.position.y = b.height - bandH * 0.5 - 0.15;
    group.add(accent);
  }

  if (b.crownHeight && b.crownInset && !b.roofDriveable) {
    const cw = Math.max(4, b.width - b.crownInset * 2);
    const cd = Math.max(4, b.depth - b.crownInset * 2);
    const crown = new THREE.Mesh(new THREE.BoxGeometry(cw, b.crownHeight, cd), flatMat(b.color, 0.84, 0.06));
    crown.position.y = b.height + b.crownHeight * 0.5;
    crown.castShadow = true;
    crown.receiveShadow = true;
    group.add(crown);

    if (b.hasHelipad) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(Math.min(cw, cd) * 0.28, Math.min(cw, cd) * 0.34, 24),
        flatMat(b.accentColor ?? 0xe6b43c, 0.6)
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = b.height + b.crownHeight + 0.03;
      group.add(ring);
    }
  }

  if (b.houseRoof) {
    const { axis, color, rise, front } = b.houseRoof;
    const halfSpan = (axis === 'x' ? b.depth : b.width) / 2 + 0.55;
    const length = (axis === 'x' ? b.width : b.depth) + 1.1;
    const profile = new THREE.Shape();
    profile.moveTo(-halfSpan, 0);
    profile.lineTo(0, rise);
    profile.lineTo(halfSpan, 0);
    profile.closePath();
    const roofGeo = new THREE.ExtrudeGeometry(profile, { depth: length, bevelEnabled: false });
    roofGeo.translate(0, 0, -length / 2);
    const houseRoof = new THREE.Mesh(roofGeo, flatMat(color, 0.9));
    houseRoof.position.y = b.height - 0.02;
    houseRoof.rotation.y = axis === 'x' ? Math.PI / 2 : 0;
    houseRoof.castShadow = true;
    houseRoof.receiveShadow = true;
    group.add(houseRoof);
    const entry = new THREE.Group();
    const frontYaw = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 }[front];
    const frontage = front === 'south' || front === 'north' ? b.depth : b.width;
    entry.rotation.y = frontYaw;
    entry.position.set(Math.sin(frontYaw) * frontage / 2, 0, Math.cos(frontYaw) * frontage / 2);
    const stoop = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.21, 1.25), flatMat(0xa49d8e, 0.94));
    stoop.position.set(0, 0.105, 0.68);
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.05, 2.22, 0.13), flatMat(0x5d4d40, 0.88));
    door.position.set(0, 1.31, 0.13);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.27, 2.39, 0.08), flatMat(0xd8cdae, 0.86));
    trim.position.set(0, 1.31, 0.092);
    entry.add(stoop, trim, door);
    const porchLight = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.38, 0.2), neonMaterial(0xffc67e, 1.1));
    porchLight.position.set(0.95, 2.3, 0.18);
    entry.add(porchLight);
    const glass = flatMat(0x46535c, 0.45);
    for (const side of [-1, 1]) {
      const pane = new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.32, 0.13), glass);
      pane.position.set(side * 2.65, 1.75, 0.1);
      entry.add(pane);
    }
    group.add(entry);
  } else if (b.shopfront) {
    const { trim, awning } = b.shopfront;
    const front = b.depth / 2;
    const frame = flatMat(trim, 0.76);
    const glass = flatMat(0x293d47, 0.38, 0.3);
    const displayWidth = (b.width - 3.8) / 2;
    for (const side of [-1, 1]) {
      const surround = new THREE.Mesh(new THREE.BoxGeometry(displayWidth + 0.23, 2.15, 0.15), frame);
      surround.position.set(side * (1.15 + displayWidth / 2), 1.44, front + 0.11);
      const pane = new THREE.Mesh(new THREE.BoxGeometry(displayWidth - 0.15, 1.75, 0.09), glass);
      pane.position.set(surround.position.x, 1.44, front + 0.21);
      const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.8, 0.1), frame);
      mullion.position.copy(pane.position);
      mullion.position.z += 0.06;
      group.add(surround, pane, mullion);
    }
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.55, 0.18), frame);
    door.position.set(0, 1.275, front + 0.13);
    const doorGlass = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.53, 0.07), glass);
    doorGlass.position.set(0, 1.63, front + 0.25);
    const shade = new THREE.Mesh(new THREE.BoxGeometry(b.width - 0.8, 0.17, 1.05), flatMat(awning, 0.85));
    shade.position.set(0, 2.75, front + 0.57);
    shade.castShadow = true;
    const signWidth = Math.min(9.2, b.width - 1.1);
    const sign = createNeonSign(b.name, b.accentColor ?? trim, signWidth);
    sign.position.set(0, shade.position.y + 0.26 + signWidth / 8, front + 0.16);
    group.add(door, doorGlass, shade, sign);
  } else {
    addNeonDressing(group, b);
  }

  if (b.roofDriveable) {
    const pad = new THREE.Mesh(new THREE.BoxGeometry(b.width - 0.8, 0.04, b.depth - 0.8), overlay(flatMat(0x52575e, 0.9, 0.05), 1));
    pad.position.y = b.height + 0.02;
    pad.receiveShadow = true;
    group.add(pad);
  } else if (b.hasRoofDetails && !b.crownHeight) {
    const hvacMat = flatMat(0x6e747c, 0.75, 0.2);
    const box1 = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.6, 2.8), hvacMat);
    box1.position.set(-b.width * 0.22, b.height + 0.8, -b.depth * 0.15);
    const box2 = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.2, 2.2), hvacMat);
    box2.position.set(b.width * 0.2, b.height + 0.6, b.depth * 0.18);
    group.add(box1, box2);
  }

  return group;
}

function createStreetGantryMesh(g: StreetGantryDef): THREE.Group {
  const group = new THREE.Group();
  group.position.set(g.x, g.baseY, g.z);
  group.rotation.y = g.yaw;

  const steelMat = flatMat(0x475569, 0.55, 0.5);
  const hw = g.spanWidth * 0.5;
  for (const sx of [-hw, hw]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, g.height, 0.55), steelMat);
    leg.position.set(sx, g.height * 0.5, 0);
    leg.castShadow = true;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.35, 1.1), flatMat(0x6b7280, 0.88));
    foot.position.set(sx, 0.175, 0);
    group.add(leg, foot);
  }

  const beam = new THREE.Mesh(new THREE.BoxGeometry(g.spanWidth + 0.6, 0.45, 0.45), steelMat);
  beam.position.set(0, g.height, 0);
  group.add(beam);

  const hexStr = `#${g.color.toString(16).padStart(6, '0')}`;
  const tex = createSignTexture(g.label, g.sublabel, hexStr);
  const boardMat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.1, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.6 })
    : flatMat(g.color, 0.5, 0.15);
  const board = new THREE.Mesh(new THREE.BoxGeometry(Math.min(14, g.spanWidth - 2.5), 2.3, 0.28), boardMat);
  board.position.set(0, g.height - 0.1, 0);
  board.castShadow = true;
  group.add(board);

  return group;
}

function createScaffoldingBridgeMesh(br: BridgeDef): THREE.Group {
  const group = new THREE.Group();
  const undersideY = br.topY - br.thickness;
  const steelMat = flatMat(0x4b5563, 0.6, 0.45);
  const deckMat = flatMat(br.color, 0.8, 0.25);
  const railMat = flatMat(br.railColor, 0.45, 0.2);
  const plankMat = flatMat(0x8c7355, 0.88, 0.05);

  const deck = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX, br.thickness, br.widthZ), deckMat);
  deck.position.set(br.x, undersideY + br.thickness * 0.5, br.z);
  deck.castShadow = true;
  deck.receiveShadow = true;
  group.add(deck);

  for (let i = 0; i < 9; i++) {
    const px = br.x - br.lengthX * 0.44 + (i / 8) * br.lengthX * 0.88;
    const plank = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.03, br.widthZ - 0.7), i % 2 === 0 ? plankMat : flatMat(0x7c6549, 0.88, 0.05));
    plank.position.set(px, br.topY + 0.015, br.z);
    group.add(plank);
  }

  const railH = 0.95;
  for (const side of [-1, 1]) {
    const rz = br.z + side * (br.widthZ * 0.5 - 0.14);
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX, 0.12, 0.12), railMat);
    topBar.position.set(br.x, br.topY + railH, rz);
    const midBar = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX, 0.09, 0.09), railMat);
    midBar.position.set(br.x, br.topY + railH * 0.52, rz);
    const kickPlate = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX, 0.18, 0.14), railMat);
    kickPlate.position.set(br.x, br.topY + 0.09, rz);
    group.add(topBar, midBar, kickPlate);

    for (let i = 0; i < 6; i++) {
      const px = br.x - br.lengthX * 0.46 + (i / 5) * br.lengthX * 0.92;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, railH, 0.12), steelMat);
      post.position.set(px, br.topY + railH * 0.5, rz);
      group.add(post);
    }
  }

  for (const endSide of [-1, 1]) {
    const gx = br.x + endSide * (br.lengthX * 0.44);
    const archH = 3.4;
    for (const side of [-1, 1]) {
      const gz = br.z + side * (br.widthZ * 0.5 - 0.14);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, archH, 0.18), railMat);
      leg.position.set(gx, br.topY + archH * 0.5, gz);
      group.add(leg);
    }
    const header = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.28, br.widthZ), railMat);
    header.position.set(gx, br.topY + archH, br.z);
    group.add(header);
  }

  const towerH = undersideY - br.groundY;
  for (const sx of br.stanchionXs) {
    const zNorth = br.z - br.widthZ * 0.5 + 0.18;
    const zSouth = br.z + br.widthZ * 0.5 - 0.18;
    for (const sz of [zNorth, zSouth]) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.28, 0.75), flatMat(0x7c7d7f, 0.9));
      foot.position.set(sx, br.groundY + 0.14, sz);
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.32, towerH, 0.32), steelMat);
      col.position.set(sx, br.groundY + towerH * 0.5, sz);
      col.castShadow = true;
      group.add(foot, col);
    }
    const tie = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, br.widthZ), steelMat);
    tie.position.set(sx, undersideY - 0.17, br.z);
    group.add(tie);
    const braceLen = Math.hypot(br.widthZ - 0.4, towerH * 0.45);
    const braceAngle = Math.atan2(towerH * 0.45, br.widthZ - 0.4);
    for (const dir of [-1, 1]) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, braceLen), railMat);
      brace.position.set(sx, br.groundY + towerH * 0.68, br.z);
      brace.rotation.x = dir * braceAngle;
      group.add(brace);
    }
  }

  return group;
}

/**
 * Renders a City Exit Bridge spanning the Harbor Canal with towering Green/Red Status Light Gantry
 * and deployable Police Roadblock Barricades!
 */
function createCityExitBridgeMesh(br: BridgeDef): { group: THREE.Group; handle: BridgeVisualHandle } {
  const group = new THREE.Group();
  const deckMat = flatMat(br.color, 0.9, 0.05);
  const concreteMat = flatMat(0x8a8f98, 0.88, 0.08);
  const steelMat = flatMat(0x374151, 0.55, 0.5);

  // Flush bridge road deck (top strictly at y = 0.015 matching roads!)
  const deck = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX, br.thickness, br.widthZ), deckMat);
  deck.position.set(br.x, -br.thickness * 0.5 + 0.015, br.z);
  deck.receiveShadow = true;
  group.add(deck);

  // Center yellow dashed markings across bridge
  const lineMat = overlay(flatMat(0xd9be6c, 0.7), 1);
  for (let dz = -12; dz <= 12; dz += 8) {
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.014, 4.2), lineMat);
    dash.position.set(br.x, 0.032, br.z + dz);
    group.add(dash);
  }

  // Concrete side jersey barriers
  for (const side of [-1, 1]) {
    const bx = br.x + side * (br.lengthX * 0.5 - 0.32);
    const barrier = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.05, br.widthZ), concreteMat);
    barrier.position.set(bx, 0.525, br.z);
    barrier.castShadow = true;
    group.add(barrier);
  }

  // Underwater concrete bridge piers grounded into harbor bed
  for (const pz of [br.z - 9, br.z + 9]) {
    for (const side of [-1, 1]) {
      const pier = new THREE.Mesh(new THREE.BoxGeometry(1.6, 3.2, 2.0), concreteMat);
      pier.position.set(br.x + side * (br.lengthX * 0.38), -2.4, pz);
      group.add(pier);
    }
  }

  // TOWERING 14m-TALL SKYLINE STATUS LIGHT GANTRY (visible from 250m+ away!)
  const gz = br.gantryZ ?? br.z;
  const gantryH = 14.0;
  const hw = br.lengthX * 0.5 + 0.3;
  for (const side of [-1, 1]) {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(0.9, gantryH, 0.9), steelMat);
    tower.position.set(br.x + side * hw, gantryH * 0.5, gz);
    tower.castShadow = true;
    group.add(tower);
  }
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX + 1.8, 0.9, 0.9), steelMat);
  crossBeam.position.set(br.x, gantryH, gz);
  group.add(crossBeam);

  // Bridge Name Signboard
  const tex = createSignTexture(br.name, 'CITY EXIT -> OUTSKIRTS', '#0f2942');
  const signMat = tex ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.6 }) : flatMat(0x0f2942);
  const signBoard = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX - 1.5, 2.4, 0.35), signMat);
  signBoard.position.set(br.x, gantryH - 2.0, gz);
  group.add(signBoard);

  // Bright Glowing Status Light Bar (Green = Open, Flashing Red = Blocked!)
  const statusBarMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x22c55e,
    emissiveIntensity: 1.15,
    flatShading: true,
  });
  const statusBar = new THREE.Mesh(new THREE.BoxGeometry(br.lengthX + 0.4, 1.1, 1.1), statusBarMat);
  statusBar.position.set(br.x, gantryH + 1.1, gz);
  group.add(statusBar);

  // Deployable Police Roadblock Barricade (toggled visible when blocked!)
  const barricadeGroup = new THREE.Group();
  barricadeGroup.position.set(br.x, 0, gz);
  const blockCount = 4;
  for (let i = 0; i < blockCount; i++) {
    const bx = -br.lengthX * 0.36 + (i / (blockCount - 1)) * br.lengthX * 0.72;
    const jersey = new THREE.Mesh(
      new THREE.BoxGeometry(3.1, 1.15, 0.9),
      flatMat(i % 2 === 0 ? 0xdc2626 : 0xf8fafc, 0.55)
    );
    jersey.position.set(bx, 0.575, 0);
    jersey.castShadow = true;
    barricadeGroup.add(jersey);
  }
  barricadeGroup.visible = false;
  group.add(barricadeGroup);

  return { group, handle: { statusBarMat, barricadeGroup } };
}

function addHeightfield(root: THREE.Group, field: Heightfield, city: CityConfig): void {
  const positions: number[] = [];
  const colors: number[] = [];
  const naturalDistricts = city.districts.filter((district) => district.naturalGround);
  const stone = new THREE.Color(eraGrade(0x9a9992));
  const grass = new THREE.Color(eraGrade(0x777b52));
  const mud = new THREE.Color(eraGrade(0x766953));
  const landColor = new THREE.Color();
  const indices: number[] = [];
  for (let row = 0; row < field.rows; row++) {
    for (let column = 0; column < field.columns; column++) {
      const cell = row * field.columns + column;
      const x = field.minX + column * field.cellSize;
      const y = field.heights[cell];
      const z = field.minZ + row * field.cellSize;
      positions.push(x, y, z);
      const district = naturalDistricts.find((area) => x >= area.minX && x <= area.maxX && z >= area.minZ && z <= area.maxZ);
      landColor.copy(stone);
      if (district) {
        const distanceToEdge = Math.min(x - district.minX, district.maxX - x, z - district.minZ, district.maxZ - z);
        const blend = Math.min(1, distanceToEdge / 12);
        landColor.lerp(y < city.waterY + 1.3 ? mud : grass, blend);
      }
      colors.push(landColor.r, landColor.g, landColor.b);
      if (row + 1 < field.rows && column + 1 < field.columns) {
        const below = cell + field.columns;
        indices.push(cell, below, cell + 1, cell + 1, below, below + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const groundMat = flatMat(0xffffff, 0.94, 0.02);
  groundMat.color.set(0xffffff);
  groundMat.vertexColors = true;
  const ground = new THREE.Mesh(geometry, groundMat);
  ground.receiveShadow = true;
  root.add(ground);
}

function createDrapedRoad(road: RoadDef, field: Heightfield, material: THREE.Material): THREE.Mesh {
  const columns = Math.ceil(road.width);
  const rows = Math.ceil(road.depth);
  const geometry = new THREE.PlaneGeometry(road.width, road.depth, columns, rows);
  geometry.rotateX(-Math.PI / 2);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = road.x + position.getX(i);
    const z = road.z + position.getZ(i);
    position.setY(i, (sampleHeightfield(field, x, z)?.y ?? 0) + 0.045);
  }
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(road.x, 0, road.z);
  mesh.receiveShadow = true;
  return mesh;
}

export function buildCityScene(city: CityConfig): BuiltCityScene {
  const root = new THREE.Group();
  const secretBeacons: THREE.Mesh[] = [];
  const bridgeHandles = new Map<string, BridgeVisualHandle>();

  const fullW = city.worldHalfX * 2 + 40;

  if (city.terrain) {
    addHeightfield(root, city.terrain, city);
  } else {
    const cityDepth = city.canalMinZ - (-city.worldHalfZ - 20);
    const cityGround = new THREE.Mesh(new THREE.BoxGeometry(fullW, 2.4, cityDepth), flatMat(0x9a9992, 0.94, 0.02));
    cityGround.position.set(0, -1.2, -city.worldHalfZ - 20 + cityDepth * 0.5);
    cityGround.receiveShadow = true;

    const outskirtsDepth = city.worldHalfZ + 20 - city.canalMaxZ;
    const outskirtsGround = new THREE.Mesh(new THREE.BoxGeometry(fullW, 2.4, outskirtsDepth), flatMat(0xb2a996, 0.95, 0.02));
    outskirtsGround.position.set(0, -1.2, city.canalMaxZ + outskirtsDepth * 0.5);
    outskirtsGround.receiveShadow = true;
    root.add(cityGround, outskirtsGround);
  }

  // Harbor Canal Blue Water Plane (strictly tucked inside perimeter seawalls)
  const canalWater = new THREE.Mesh(
    new THREE.BoxGeometry(city.worldHalfX * 2, 0.6, city.terrain ? city.worldHalfZ * 2 : city.canalMaxZ - city.canalMinZ + 4),
    new THREE.MeshStandardMaterial({ color: 0x0b2a4a, roughness: 0.18, metalness: 0.6, emissive: 0x0a3a66, emissiveIntensity: 0.55 })
  );
  canalWater.position.set(0, city.waterY - 0.3, city.terrain ? 0 : (city.canalMinZ + city.canalMaxZ) * 0.5);
  root.add(canalWater);

  // Canal Landing Apron stripe on South Outskirts Shore opposite Secret Canal Stunt Crossing (x=62, z=104..116)
  const landingPad = new THREE.Mesh(new THREE.BoxGeometry(14, 0.04, 12), flatMat(0x22c55e, 0.7));
  landingPad.position.set(62, 0.02, 110);
  landingPad.receiveShadow = true;
  root.add(landingPad);

  // Perimeter boundary curb
  const wallMat = flatMat(0x6d7075, 0.88, 0.06);
  const bx = city.worldHalfX;
  const bz = city.worldHalfZ;
  for (const pw of city.terrain ? [] : [
    { x: 0, z: -bz, w: bx * 2, d: 2.0 },
    { x: 0, z: bz, w: bx * 2, d: 2.0 },
    { x: -bx, z: 0, w: 2.0, d: bz * 2 },
    { x: bx, z: 0, w: 2.0, d: bz * 2 },
  ]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(pw.w, 1.6, pw.d), wallMat);
    m.position.set(pw.x, 0.8, pw.z);
    root.add(m);
  }

  // 2. Asphalt road network + center dashed markings
  const roadMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3e, roughness: 0.88, metalness: 0.02 });
  const lineMat = overlay(flatMat(0xd9be6c, 0.7, 0.05), 1);
  const dirtMat = flatMat(0x8e785c, 0.94);
  for (const road of city.roads) {
    if (road.surface === 'dirt' && city.terrain) {
      root.add(createDrapedRoad(road, city.terrain, dirtMat));
      continue;
    }
    const geometry = road.shape === 'circle'
      ? new THREE.CylinderGeometry(road.width / 2, road.width / 2, 0.025, 40)
      : new THREE.BoxGeometry(road.width, 0.025, road.depth);
    const rMesh = new THREE.Mesh(geometry, road.surface === 'dirt' ? dirtMat : roadMat);
    rMesh.position.set(road.x, 0.0125, road.z);
    rMesh.receiveShadow = true;
    root.add(rMesh);
    if (road.shape === 'circle' || road.surface === 'dirt') continue;

    if (road.orientation === 'ns') {
      for (let z = road.z - road.depth * 0.47; z < road.z + road.depth * 0.47; z += 11) {
        if (Math.abs(z + 132) < 10 || Math.abs(z + 44) < 11 || Math.abs(z - 48) < 10 || Math.abs(z - 124) < 10) continue;
        const dash = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.012, 4.4), lineMat);
        dash.position.set(road.x, 0.032, z);
        root.add(dash);
      }
    } else {
      for (let x = road.x - road.width * 0.48; x < road.x + road.width * 0.48; x += 11) {
        if (Math.abs(x) < 11 || Math.abs(Math.abs(x) - 120) < 10) continue;
        const dash = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.012, 0.26), lineMat);
        dash.position.set(x, 0.032, road.z);
        root.add(dash);
      }
    }
  }

  // Parking Garage Concrete Pad + Single-Polygon Yellow Guidance Arrows + Entrance Header
  const garageFloor = new THREE.Mesh(new THREE.BoxGeometry(24, 0.03, 40), flatMat(0x7c7b76, 0.92, 0.04));
  garageFloor.position.set(34, 0.015, -82);
  garageFloor.receiveShadow = true;
  root.add(garageFloor);

  const arrowMat = flatMat(0xf5b700, 0.55, 0.1);
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(-0.32, 1.2);
  arrowShape.lineTo(0.32, 1.2);
  arrowShape.lineTo(0.32, -0.35);
  arrowShape.lineTo(0.85, -0.35);
  arrowShape.lineTo(0, -1.45);
  arrowShape.lineTo(-0.85, -0.35);
  arrowShape.lineTo(-0.32, -0.35);
  arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  arrowGeo.rotateX(-Math.PI / 2);

  const paintArrow = (x: number, y: number, z: number, yaw: number) => {
    const mesh = new THREE.Mesh(arrowGeo, arrowMat);
    mesh.position.set(x, y + 0.025, z);
    mesh.rotation.y = yaw;
    root.add(mesh);
  };
  paintArrow(26, 0.02, -66, Math.PI);
  paintArrow(34, 4.0, -96, Math.PI / 2);
  paintArrow(42, 4.0, -93, 0);
  paintArrow(34, 8.0, -68, -Math.PI / 2);
  paintArrow(30, 8.0, -86, Math.PI);
  paintArrow(40, 8.0, -95, Math.PI / 2);

  const signBack = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.9, 0.22), flatMat(0x1d4ed8, 0.45, 0.15));
  signBack.position.set(26.0, 7.2, -62.02);
  const signStripe = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.18, 0.25), flatMat(0xf5b700, 0.4, 0.15));
  signStripe.position.set(26.0, 6.9, -62.02);
  root.add(signBack, signStripe);

  // 3. Street Gantries
  for (const g of city.gantries) {
    root.add(createStreetGantryMesh(g));
  }
  for (const sign of city.wayfindingSigns ?? []) {
    const texture = createSignTexture(sign.label, sign.sublabel, sign.color);
    if (!texture) continue;
    const faceHeight = sign.width / 3.4;
    const group = new THREE.Group();
    group.position.set(sign.pos.x, sign.baseY, sign.pos.z);
    group.rotation.y = sign.yaw;
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(sign.width, faceHeight),
      new THREE.MeshBasicMaterial({ map: texture }),
    );
    board.position.y = sign.pos.y - sign.baseY;
    const backing = new THREE.Mesh(new THREE.PlaneGeometry(sign.width, faceHeight), flatMat(0x465056, 0.7));
    backing.position.set(0, board.position.y, -0.025);
    backing.rotation.y = Math.PI;
    group.add(board, backing);
    const postHeight = board.position.y - faceHeight * 0.25;
    const steel = flatMat(0x465056, 0.7);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, postHeight, 0.11), steel);
      post.position.set(side * sign.width * 0.37, postHeight / 2, -0.09);
      group.add(post);
    }
    root.add(group);
  }

  for (const sign of city.wayfindingSigns ?? []) {
    const texture = createSignTexture(sign.label, sign.sublabel, sign.color);
    if (!texture) continue;
    const faceHeight = sign.width / 3.4;
    const group = new THREE.Group();
    group.position.set(sign.pos.x, sign.baseY, sign.pos.z);
    group.rotation.y = sign.yaw;
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(sign.width, faceHeight),
      new THREE.MeshBasicMaterial({ map: texture }),
    );
    board.position.y = sign.pos.y - sign.baseY;
    const backing = new THREE.Mesh(new THREE.PlaneGeometry(sign.width, faceHeight), flatMat(0x465056, 0.7));
    backing.position.set(0, board.position.y, -0.025);
    backing.rotation.y = Math.PI;
    group.add(board, backing);
    const postHeight = board.position.y - faceHeight * 0.25;
    const steel = flatMat(0x465056, 0.7);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, postHeight, 0.11), steel);
      post.position.set(side * sign.width * 0.37, postHeight / 2, -0.09);
      group.add(post);
    }
    root.add(group);
  }

  // 4. Buildings (solid towers + 5 hollow walkable Hero Interiors)
  for (const b of city.buildings) {
    root.add(createBuildingMesh(b));
  }

  // 5. Garage Decks, Pillars, Parapets
  for (const d of city.decks) {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(d.width, d.thickness, d.depth), flatMat(d.color, 0.88, 0.05));
    slab.position.set(d.x, d.topY - d.thickness * 0.5, d.z);
    slab.castShadow = true;
    slab.receiveShadow = true;
    root.add(slab);
  }
  for (const p of city.pillars) {
    const h = p.topY - p.baseY;
    const pil = new THREE.Mesh(new THREE.BoxGeometry(p.width, h, p.depth), flatMat(p.color, 0.85, 0.08));
    pil.position.set(p.x, p.baseY + h * 0.5, p.z);
    pil.castShadow = true;
    pil.receiveShadow = true;
    root.add(pil);
  }
  for (const para of city.parapets) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(para.width, para.height, para.depth), flatMat(para.color, 0.86, 0.06));
    wall.position.set(para.x, para.baseY + para.height * 0.5, para.z);
    wall.castShadow = true;
    wall.receiveShadow = true;
    root.add(wall);
  }

  // 6. Ramps
  for (const r of city.ramps) {
    root.add(r.stairs ? createServiceStairMesh(r) : createSolidRampMesh(r));
  }

  // 7. Bridges (Service Bridge + 3 City Exit Bridges)
  for (const br of city.bridges) {
    if (br.kind === 'service') {
      root.add(createScaffoldingBridgeMesh(br));
    } else {
      const built = createCityExitBridgeMesh(br);
      root.add(built.group);
      bridgeHandles.set(br.id, built.handle);
    }
  }

  // 9. Freight / Chop Shop / Recycling / Front Business Ground Pads
  const nodeRings: THREE.Mesh[] = [];
  for (const fn of city.freightNodes) {
    const col = fn.kind === 'chop_shop' ? 0xf97316 : fn.kind === 'recycling' ? 0x22c55e : fn.kind === 'taxi_stand' ? 0xfacc15 : 0x38bdf8;
    const ring = new THREE.Mesh(
      // A thin painted kerb line rather than a big flat neon disc: it marks the spot without shouting over the scene.
      new THREE.RingGeometry(Math.min(fn.radius, 2.2) * 0.88, Math.min(fn.radius, 2.2), 40), // a spot marker, not a zone border
      new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(fn.x, fn.baseY + 0.04, fn.z);
    root.add(ring);
    nodeRings.push(ring);

    if (fn.kind === 'recycling') {
      // City Hall community-service signboard on two posts
      const postMat = flatMat(0x3f4650);
      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.2, 0.3), postMat);
        post.position.set(fn.x + side * 2.6, fn.baseY + 2.1, fn.z - 3.4);
        post.castShadow = true;
        root.add(post);
      }
      const tex = createSignTexture('CITY HALL', 'COMMUNITY SERVICE', '#14532d');
      const signMat = tex ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, emissive: 0x14532d, emissiveIntensity: 0.35 }) : flatMat(0x14532d);
      const board = new THREE.Mesh(new THREE.BoxGeometry(5.8, 1.5, 0.25), signMat);
      board.position.set(fn.x, fn.baseY + 3.9, fn.z - 3.4);
      root.add(board);
    }
  }

  for (const fb of city.frontBusinesses) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.2, 2.8, 20),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(fb.x, fb.baseY + 0.04, fb.z);
    root.add(ring);
  }

  // 10. Secret Rooftop Stash Beacons
  for (const st of city.secretTriggers) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.7, 0.1, 8, 20),
      new THREE.MeshStandardMaterial({ color: 0xf5b700, emissive: 0xf5b700, emissiveIntensity: 2.4, flatShading: true })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(st.x, st.baseY + 0.14, st.z);
    root.add(ring);
    secretBeacons.push(ring);
  }

  // 11. Props
  for (const prop of city.props) {
    if (prop.kind === 'lamp') {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, prop.height, 6), flatMat(prop.color, 0.7, 0.4));
      pole.position.set(prop.x, prop.baseY + prop.height * 0.5, prop.z);
      const head = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 0.22, 0.45),
        new THREE.MeshStandardMaterial({ color: 0xffe4a0, emissive: 0xffc864, emissiveIntensity: 3, flatShading: true })
      );
      head.position.set(prop.x, prop.baseY + prop.height, prop.z);
      root.add(pole, head);
    } else if (prop.kind === 'table') {
      const top = new THREE.Mesh(new THREE.BoxGeometry(prop.width, 0.12, prop.depth), flatMat(prop.color, 0.85));
      top.position.set(prop.x, prop.baseY + prop.height - 0.06, prop.z);
      root.add(top);
      const legH = prop.height - 0.12;
      for (const lx of [-1, 1]) {
        for (const lz of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, legH, 0.1), flatMat(0x2f343a, 0.7, 0.3));
          leg.position.set(prop.x + lx * (prop.width * 0.44), prop.baseY + legH * 0.5, prop.z + lz * (prop.depth * 0.4));
          root.add(leg);
        }
      }
    } else if (prop.kind === 'reeds') {
      const tuft = new THREE.Group();
      tuft.position.set(prop.x, prop.baseY, prop.z);
      tuft.rotation.y = prop.yaw;
      const reedMat = flatMat(prop.color, 0.9);
      for (let i = 0; i < 5; i++) {
        const angle = i * Math.PI * 0.4;
        const stemHeight = prop.height * (0.7 + (i % 3) * 0.15);
        const stem = new THREE.Mesh(new THREE.ConeGeometry(0.045, stemHeight, 3), reedMat);
        stem.position.set(Math.cos(angle) * prop.width * 0.23, stemHeight / 2 - 0.04, Math.sin(angle) * prop.depth * 0.23);
        stem.rotation.z = Math.cos(angle) * -0.17;
        stem.rotation.x = Math.sin(angle) * 0.17;
        tuft.add(stem);
      }
      root.add(tuft);
    } else if (prop.kind === 'parasol') {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, prop.height, 8), flatMat(0x807869, 0.6));
      pole.position.set(prop.x, prop.baseY + prop.height / 2, prop.z);
      const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.48, 0.65, 8), flatMat(prop.color, 0.83));
      canopy.position.set(prop.x, prop.baseY + prop.height + 0.16, prop.z);
      pole.castShadow = canopy.castShadow = true;
      root.add(pole, canopy);
    } else if (prop.kind === 'tree') {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(prop.width * 0.37, prop.width / 2, prop.height, 7), flatMat(0x66584b, 0.92));
      trunk.position.set(prop.x, prop.baseY + prop.height / 2, prop.z);
      const canopy = new THREE.Mesh(new THREE.IcosahedronGeometry(prop.height * 0.55, 0), flatMat(prop.color, 0.94));
      canopy.position.set(prop.x + 0.25, prop.baseY + prop.height, prop.z);
      canopy.scale.set(1.08, 0.91, 1.12);
      trunk.castShadow = canopy.castShadow = true;
      root.add(trunk, canopy);
    } else if (prop.kind === 'railing') {
      // a see-through rail: top and mid bars on posts, colliding as the full box
      const mat = flatMat(prop.color, 0.4, 0.6);
      const along = prop.width >= prop.depth;
      const len = along ? prop.width : prop.depth;
      for (const h of [prop.height - 0.04, prop.height * 0.5]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(along ? len : 0.07, 0.07, along ? 0.07 : len), mat);
        bar.position.set(prop.x, prop.baseY + h, prop.z);
        root.add(bar);
      }
      const posts = Math.max(2, Math.round(len / 1.4) + 1);
      for (let i = 0; i < posts; i++) {
        const t = -len / 2 + (len * i) / (posts - 1);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, prop.height, 0.06), mat);
        post.position.set(prop.x + (along ? t : 0), prop.baseY + prop.height / 2, prop.z + (along ? 0 : t));
        root.add(post);
      }
    } else if (prop.kind === 'planter') {
      const frameHeight = prop.height * 0.5;
      const frame = new THREE.Mesh(new THREE.BoxGeometry(prop.width, frameHeight, prop.depth), flatMat(prop.color, 0.9));
      frame.position.set(prop.x, prop.baseY + frameHeight / 2, prop.z);
      frame.castShadow = true;
      root.add(frame);
      const leaves = flatMat(0x4d6045, 0.92);
      for (const side of [-1, 0, 1]) {
        const shrub = new THREE.Mesh(new THREE.IcosahedronGeometry(0.52, 0), leaves);
        shrub.position.set(prop.x + side * prop.width * 0.27, prop.baseY + frameHeight, prop.z);
        shrub.scale.set(1.35, 0.8, 0.8);
        shrub.castShadow = true;
        root.add(shrub);
      }
    } else {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(prop.width, prop.height, prop.depth), flatMat(prop.color, 0.82, 0.12));
      mesh.position.set(prop.x, prop.baseY + prop.height * 0.5, prop.z);
      mesh.rotation.y = prop.yaw;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      root.add(mesh);
    }
  }

  const lighting = createStreetLighting(city);
  root.add(lighting.group);
  root.add(createDistantSkyline(city));

  // 12. Dynamic production racks inside the local hideout.
  const hideout = city.buildings.find((building) => building.id === city.placements.hideout?.siteId);
  const rackGroup = new THREE.Group();
  root.add(rackGroup);
  let lastRackSig = '';
  const updateRacks = (racks: HideoutRackState[]) => {
    const sig = racks.map((r) => `${r.id}:${r.outputReady}`).join('|');
    if (sig === lastRackSig) return;
    lastRackSig = sig;
    while (rackGroup.children.length > 0) rackGroup.remove(rackGroup.children[0]);

    if (!hideout) return;
    for (const r of racks) {
      const col = r.slotIndex % 3;
      const row = Math.floor(r.slotIndex / 3);
      const rx = hideout.x - 6 + col * 6;
      const rz = hideout.z + 4 - row * 4.5;
      const color = r.kind === 'money_printer' ? 0x16a34a : r.kind === 'cyber_bench' ? 0x0ea5e9 : 0xf59e0b;
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.0, 1.1), flatMat(0x272b33, 0.6, 0.4));
      frame.position.set(rx, 1.0, rz);
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(1.2, 0.24, 1.15),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: r.outputReady > 0 ? 1.2 : 0.45 })
      );
      led.position.set(rx, 1.65, rz);
      rackGroup.add(frame, led);
    }
  };

  // A ring at the pinned destination, one you are standing on, or one a vehicle is parked over steps aside:
  // a ring half-hidden under a car body reads as a rendering glitch, not a marker.
  const updateNodeRings = (
    wp: { x: number; z: number } | null,
    from: { x: number; z: number },
    vehicles: readonly { pos: { x: number; z: number } }[] = []
  ) => {
    for (const ring of nodeRings)
      ring.visible =
        (!wp || Math.hypot(ring.position.x - wp.x, ring.position.z - wp.z) > 1.5) &&
        Math.hypot(ring.position.x - from.x, ring.position.z - from.z) > 4.5 &&
        !vehicles.some((v) => Math.hypot(ring.position.x - v.pos.x, ring.position.z - v.pos.z) < 7);
  };

  const dressing = buildStreetDressing(city);
  root.add(dressing.group); // sidewalks, street furniture, entrances, lots, dock clutter (#33)
  // Knocked props (prop library): redraw the ones flying or sliding, and the ones that just landed or stood back up
  const layoutProps = new Map(streetLayout(city).props.map((p) => [p.id, p]));
  const shown = new Map<string, 'standing' | 'moving' | 'resting'>();
  const pose = new THREE.Matrix4();
  const updateProps = (bodies: readonly PropFallState[]) => {
    for (const b of bodies) {
      const state = !b.rigid ? 'standing' : b.rigid.asleep ? 'resting' : 'moving';
      const was = shown.get(b.id) ?? 'standing';
      if (state === was && state !== 'moving') continue;
      const p = layoutProps.get(b.id);
      if (!p) continue;
      propPose(p, b, pose);
      if (p.asset === 'street_lamp') lighting.setLampPose(b.id, pose, state === 'standing');
      else dressing.props.setPose(b.id, pose);
      shown.set(b.id, state);
    }
  };

  return { root, secretBeacons, updateNodeRings, bridgeHandles, rackGroup, updateRacks, updateProps };
}
