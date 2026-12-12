import type { Site } from './sites';
import { starterBayPlacementIds } from './starterGarages';
import type { BuildingDef, CityConfig, DeckSlabDef, DistrictDef, DoorSide, PillarDef, PropDef, RampDef, RoadDef } from './types';

type SiteNode = Site['nodes'][string];

/**
 * Upgrade hideout areas (#108, ADR-018): a fenced compound of three or four drive-in units next to each other. Each
 * compound has one vehicle gate off the road (the chokepoint), a side gate for people on foot, cover in the yard, and
 * a stair up to a roof walk along the units, behind a parapet that looks out over the gate (overwatch).
 *
 * Authored in compound-local metres: u runs along the road fence, v runs from the road fence inward. Each unit is its
 * own garage bay (bayIndex 9 on), so a raid on one unit leaves its neighbours alone (#99), and `&bay=N` starts there.
 */
interface LocalBox {
  id: string;
  kind: PropDef['kind'];
  u: number;
  v: number;
  du: number;
  dv: number;
  height: number;
  color: number;
  solid?: boolean;
}

interface HideoutArea {
  id: string;
  name: string;
  /** what each unit is called, numbered: its neon sign or door plate */
  unitName: string;
  district: string;
  zone: DistrictDef['zone'];
  /** the middle of the road fence, and which side of the compound the road is on */
  x: number;
  z: number;
  road: DoorSide;
  roadNode: string;
  /** world points (x, z) from the road node to the road outside the gate */
  roadVia: [number, number][];
  units: number;
  unitW: number;
  unitD: number;
  unitH: number;
  yard: number;
  gateU: number;
  color: number;
  roofColor: number;
  accents: number[];
  cover: LocalBox[];
  street?: RoadDef;
  landmark?: BuildingDef;
}

const FENCE = 0x8a9396;
const NORMAL: Record<DoorSide, [number, number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const box = (id: string, kind: PropDef['kind'], u: number, v: number, du: number, dv: number, height: number, color: number): LocalBox =>
  ({ id, kind, u, v, du, dv, height, color });
/** a parked car or wreck: a low body with its cabin set back on top (the cabin box stands inside the body's footprint) */
const car = (id: string, u: number, v: number, alongU: boolean, color: number): LocalBox[] => {
  const [du, dv] = alongU ? [4.6, 1.9] : [1.9, 4.6];
  const [cu, cv] = alongU ? [2.3, 1.6] : [1.6, 2.3];
  return [box(`${id}_body`, 'crate', u, v, du, dv, 0.85, color),
    { ...box(`${id}_cabin`, 'crate', u - (alongU ? 0.3 : 0), v - (alongU ? 0 : 0.3), cu, cv, 1.4, 0x2a3038), solid: false }];
};
/** a row of concrete jersey barriers across the yard */
const barriers = (id: string, u: number, v: number, count: number): LocalBox[] =>
  Array.from({ length: count }, (_, i) => box(`${id}_${i}`, 'partition', u + (i - (count - 1) / 2) * 2.1, v, 1.9, 0.6, 0.9, 0xb9b4a8));

export const HIDEOUT_AREAS: HideoutArea[] = [
  {
    // behind the Saltway Motor Inn, where the Outskirts highway runs on west past the chop shop
    id: 'motel_annex', name: 'Saltway Motel Annex', unitName: 'Annex', district: 'Outskirts Settlement', zone: 'outskirts', x: -232, z: 136, road: 'north',
    roadNode: 'n_ow', roadVia: [[-230, 124]], units: 4, unitW: 14, unitD: 16, unitH: 6, yard: 22, gateU: 2,
    color: 0xd8c3a0, roofColor: 0x7d746a, accents: [0x2fb5a8, 0xe0703a, 0xd9b23c, 0xc0507a],
    cover: [
      ...car('car_a', -18, 7, false, 0x7a3b2f),
      ...car('car_b', 13, 9, true, 0x35506b),
      box('ice_machine', 'counter', -27.6, 19, 1.4, 1.2, 1.9, 0xdde4e6),
      box('dumpster', 'dumpster', -10, 2, 3.2, 1.6, 1.5, 0x3d6f8f),
      box('planter_a', 'planter', 11, 2, 3, 1, 0.8, 0x6b5a48),
      ...barriers('barrier', 24, 2, 3),
    ],
    street: { id: 'motel_annex_highway', name: 'Outskirts Highway', x: -231, z: 124, width: 66, depth: 16, orientation: 'ew' },
    landmark: {
      id: 'bldg_saltway_motor_inn', name: 'Saltway Motor Inn', district: 'Outskirts Settlement', x: -288, z: 158, baseY: 0,
      width: 22, depth: 40, height: 7.5, color: 0xe2cfa8, accentColor: 0x2fb5a8,
    },
  },
  {
    // the scrapyard's overflow, where Midtown Street runs on east past the auto tower
    id: 'salvage_shed', name: 'Eastside Salvage Sheds', unitName: 'Shed', district: 'Scrapyard & Auto District', zone: 'city', x: 236, z: -56, road: 'south',
    roadNode: 'n_me', roadVia: [[218, -44]], units: 4, unitW: 14, unitD: 16, unitH: 6.5, yard: 22, gateU: 18,
    color: 0x8f8a7c, roofColor: 0x5d5a52, accents: [0xd9822b, 0x4f8fb8, 0xb5b03a, 0xa84a3a],
    cover: [
      ...car('wreck_a', -14, 8, true, 0x6a4a36),
      ...car('wreck_b', 4, 8, true, 0x4d5560),
      box('container', 'container', -25, 6, 2.6, 6, 2.6, 0x9a4a32),
      box('tyres', 'crate', 10, 3, 2, 2, 1.1, 0x2a2a2a),
      box('scrap_bin', 'dumpster', 26, 18, 3.2, 1.6, 1.5, 0x5a6a3a),
      ...barriers('barrier', 24, 3, 3),
    ],
    street: { id: 'salvage_shed_street', name: 'Midtown Street', x: 233, z: -44, width: 70, depth: 18, orientation: 'ew' },
  },
];

/** The first upgrade unit's bay number, after the eight starter garages */
export const FIRST_UNIT_BAY = 9;

function build(area: HideoutArea, firstBay: number) {
  const [nx, nz] = NORMAL[area.road];
  const [rx, rz] = [-nz, nx];
  const at = (u: number, v: number) => ({ x: area.x + u * rx - v * nx, z: area.z + u * rz - v * nz });
  const p3 = (u: number, v: number, y = 0) => ({ ...at(u, v), y });
  const yaw = (dx: number, dz: number) => Math.atan2(dx, dz);
  const inward = yaw(-nx, -nz);
  const outward = yaw(nx, nz);
  const prop = (b: LocalBox, baseY = 0): PropDef => ({
    id: `${area.id}_${b.id}`, kind: b.kind, ...at(b.u, b.v), baseY, yaw: 0, solid: b.solid ?? true, height: b.height, color: b.color,
    width: Math.abs(rx) * b.du + Math.abs(nx) * b.dv, depth: Math.abs(rz) * b.du + Math.abs(nz) * b.dv,
  });
  const deck = (id: string, label: string, u0: number, u1: number, v0: number, v1: number, topY: number, thickness: number, color: number): DeckSlabDef => {
    const c = at((u0 + u1) / 2, (v0 + v1) / 2);
    return { id: `${area.id}_${id}`, label, ...c, width: Math.abs(rx) * (u1 - u0) + Math.abs(nx) * (v1 - v0),
      depth: Math.abs(rz) * (u1 - u0) + Math.abs(nz) * (v1 - v0), topY, thickness, color };
  };

  const { units: n, unitW: W, unitD: D, yard: Y, gateU } = area;
  /** the roof walk's surface: its slab sits 5 cm above the units' own roofs, so the two never fight */
  const H = area.unitH + 0.05;
  const rowW = n * W;
  const u0 = -(rowW + 5) / 2;
  const laneU = u0 + rowW;
  const stairU = laneU + 2.5;
  const hw = (rowW + 5) / 2 + 1.5;
  const back = Y + D;
  const gate = 8;
  const sideGate = { v0: Y - 5, v1: Y - 3.4 };

  const buildings: BuildingDef[] = Array.from({ length: n }, (_, i) => ({
    id: `${area.id}_unit_${i + 1}`, name: `${area.unitName} ${i + 1}`, district: area.district,
    ...at(u0 + W * (i + 0.5), Y + D / 2), baseY: 0,
    width: Math.abs(rx) * W + Math.abs(nx) * D, depth: Math.abs(rz) * W + Math.abs(nz) * D, height: area.unitH,
    color: area.color, accentColor: area.accents[i % area.accents.length], noRoofBeacon: true,
    interior: { doorSide: area.road, doorWidth: 7, doorHeight: 4.2, wallThickness: 0.6, floorColor: 0x5c6066, role: 'hideout',
      label: `${area.unitName.toUpperCase()} ${i + 1} — HIDEOUT` },
  }));

  const intoYard = [...area.roadVia.map(([x, z]) => ({ x, y: 0, z })), p3(gateU, -4), p3(gateU, 4)];
  /** the drive lane along the units' doors, kept clear of cover */
  const lane = Y - 8;
  const sites: Site[] = buildings.map((b, i) => {
    const uc = u0 + W * (i + 0.5);
    const node = (v: number, y: number, approach?: SiteNode['approach']): SiteNode => ({ ...at(uc, v), baseY: 0, yaw: y, ...(approach ? { approach } : {}) });
    return {
      id: b.id, district: area.district, tierHint: 'full_interior',
      nodes: {
        front_entry: node(Y, inward, { roadNodeId: area.roadNode, via: [...intoYard, p3(gateU, lane), p3(uc, lane)] }),
        return_parking: node(Y - 8, outward),
        return_walkway: node(Y + 4, inward),
        starter_parking: node(Y - 6, outward),
        parking: node(Y - 8, outward),
      },
    };
  });
  const roofV = Y + 1.2;
  const roofRoute = [...intoYard, p3(stairU, Y - 12), p3(stairU, Y - 9.6), p3(stairU, Y + 4.6, H), p3(stairU, Y + 7, H),
    p3(laneU - 2, Y + 7, H), p3(laneU - 2, roofV, H)];
  sites.push({
    id: area.id, district: area.district, tierHint: 'exterior',
    nodes: {
      gate: { ...at(gateU, 0), baseY: 0, yaw: inward, approach: { roadNodeId: area.roadNode, via: intoYard.slice(0, -1) } },
      side_gate: { ...at(-hw, (sideGate.v0 + sideGate.v1) / 2), baseY: 0, yaw: yaw(rx, rz) },
      overwatch: { ...at(laneU - 2, roofV), baseY: H, yaw: outward, approach: { roadNodeId: area.roadNode, via: roofRoute } },
      overwatch_west: { ...at(u0 + 3, roofV), baseY: H, yaw: outward },
    },
  });

  const fence = (id: string, ua: number, ub: number, va: number, vb: number): PropDef => prop(
    box(id, 'railing', (ua + ub) / 2, (va + vb) / 2, Math.max(Math.abs(ub - ua), 0.12), Math.max(Math.abs(vb - va), 0.12), 2.4, FENCE));
  const props: PropDef[] = [
    fence('fence_road_a', -hw, gateU - gate / 2, 0, 0),
    fence('fence_road_b', gateU + gate / 2, hw, 0, 0),
    fence('fence_side_a', -hw, -hw, 0, sideGate.v0),
    fence('fence_side_b', -hw, -hw, sideGate.v1, back),
    fence('fence_side_c', hw, hw, 0, back),
    fence('fence_back', laneU, hw, back, back),
    { ...prop(box('yard_paving', 'rack_pad', 0, Y / 2, hw * 2 - 0.3, Y - 0.3, 0.04, 0x7c7d78)), solid: false },
    // the driveway in through the gate, darker than the yard, so the way in reads from the road
    { ...prop(box('driveway', 'rack_pad', gateU, (lane - 2.5) / 2, gate - 0.4, lane + 2.5, 0.05, 0x3e4046)), solid: false },
    ...[-1, 1].map((side) => prop(box(`gatepost_${side}`, 'bollard', gateU + side * (gate / 2 + 0.25), 0, 0.5, 0.5, 2.4, 0xd9b23c))),
    // the sliding gate, run back open along the inside of the fence
    prop(box('gate_leaf', 'partition', gateU + gate, 0.45, gate, 0.1, 2.1, 0x6e7a70)),
    ...area.cover.map((c) => prop(c)),
    // the roof walk: a parapet along the front and the far end (cover for overwatch), a railing round the stair head
    prop(box('parapet_front', 'partition', u0 + rowW / 2, Y + 0.15, rowW, 0.3, 1.05, 0x9d998f), H),
    prop(box('parapet_back', 'partition', u0 + rowW / 2, back - 0.15, rowW, 0.3, 0.7, 0x9d998f), H),
    prop(box('parapet_end', 'partition', u0 + 0.15, Y + D / 2, 0.3, D - 0.6, 1.05, 0x9d998f), H),
    prop(box('rail_stair_head', 'railing', hw - 0.4, Y + 4.6 + (D - 4.6) / 2, 0.15, D - 4.6, 1.1, 0x4b5153), H),
    prop(box('rail_stair_back', 'railing', (laneU + hw - 0.4) / 2, back - 0.1, hw - 0.4 - laneU, 0.15, 1.1, 0x4b5153), H),
    prop(box('roof_unit', 'crate', u0 + W * 1.5, Y + D * 0.6, 2.4, 1.8, 1.2, 0xb9bcb8), H),
    // floodlights on the roof walk, trained on the yard and the gate: the overwatch posts
    ...[laneU - 5, u0 + 6].map((u, i) => prop(box(`roof_flood_${i}`, 'lamp', u, Y + 0.9, 0.3, 0.3, 3.4, 0x3a3f44), H)),
    // plant boxes behind the front parapet: cover along the roof walk
    ...[0.5, 2.5].map((k) => prop(box(`roof_plant_${k}`, 'crate', u0 + W * k, Y + 3, 2.2, 1.4, 1.1, 0xa9aca6), H)),
  ];
  const decks: DeckSlabDef[] = [
    deck('roof', `${area.name} roof`, u0, laneU, Y, back, H, 0.35, area.roofColor),
    deck('stair_head', `${area.name} roof walk`, laneU, hw - 0.3, Y + 4.6, back, H, 0.35, 0x5f6466),
  ];
  const ramps: RampDef[] = [{
    id: `${area.id}_roof_stair`, name: `${area.name} roof stair`, category: 'return', ...at(stairU, Y - 2.5), baseY: 0, topY: H,
    length: 14.2, width: 3, dirX: -nx, dirZ: -nz, launchImpulse: 1, solidBase: false, stairs: true,
    color: 0x6c7173, stripeColor: area.accents[0], approachClearance: 3.2, landingTargetId: `${area.id}_stair_head`,
  }];
  const pillars: PillarDef[] = [
    { id: `${area.id}_stair_post`, ...at(hw - 0.5, back - 0.5), baseY: 0, topY: H - 0.35, width: 0.35, depth: 0.35, color: 0x4b5153 },
  ];
  const [c0, c1] = [at(-hw - 2, -2), at(hw + 2, back + 2)];
  const district: DistrictDef = {
    id: `dist_${area.id}`, name: area.name, zone: area.zone, color: '#c9a36a',
    minX: Math.min(c0.x, c1.x), maxX: Math.max(c0.x, c1.x), minZ: Math.min(c0.z, c1.z), maxZ: Math.max(c0.z, c1.z),
  };
  const bays = buildings.map((_, i) => {
    const { x, z, yaw: y } = sites[i].nodes.return_parking;
    return { bayIndex: firstBay + i, x, z, yaw: y, siteId: sites[i].id };
  });
  const sign = { label: area.name.toUpperCase(), sublabel: `UNITS 1–${n}`, pos: { ...p3(gateU + gate / 2 + 2.2, -0.6, 3.2) }, baseY: 0,
    yaw: outward, width: 3.6, color: '#2b3a3f' };
  // a number plate over each door; a unit whose door faces south already has its name in neon there
  const plates = area.road === 'south' ? [] : buildings.map((b, i) => ({
    label: `${area.unitName.toUpperCase()} ${i + 1}`, sublabel: area.name.toUpperCase(), pos: p3(u0 + W * (i + 0.5), Y - 0.2, 4.9),
    baseY: 4.9 - 0.6, yaw: outward, width: 4.2, color: '#2b3a3f',
  }));
  return { buildings: area.landmark ? [...buildings, area.landmark] : buildings, sites, props, decks, ramps, pillars, district, bays, signs: [sign, ...plates] };
}

export function addHideoutAreas(city: CityConfig): CityConfig {
  let bay = FIRST_UNIT_BAY;
  const areas = HIDEOUT_AREAS.map((area) => {
    const built = build(area, bay);
    bay += area.units;
    return built;
  });
  const placements = { ...city.placements };
  for (const { bays } of areas) {
    for (const { bayIndex, siteId } of bays) {
      const ids = starterBayPlacementIds(bayIndex);
      placements[ids.entry] = { siteId, nodeId: 'front_entry' };
      placements[ids.parking] = { siteId, nodeId: 'return_parking' };
      placements[ids.returnWalkway] = { siteId, nodeId: 'return_walkway' };
    }
  }
  return {
    ...city,
    roads: [...city.roads, ...HIDEOUT_AREAS.flatMap(({ street }) => street ? [street] : [])],
    districts: [...city.districts, ...areas.map(({ district }) => district)],
    buildings: [...city.buildings, ...areas.flatMap(({ buildings }) => buildings)],
    sites: [...city.sites, ...areas.flatMap(({ sites }) => sites)],
    placements,
    garageBays: [...city.garageBays, ...areas.flatMap(({ bays }) => bays.map(({ siteId: _, ...bay }) => bay))],
    props: [...city.props, ...areas.flatMap(({ props }) => props)],
    decks: [...city.decks, ...areas.flatMap(({ decks }) => decks)],
    ramps: [...city.ramps, ...areas.flatMap(({ ramps }) => ramps)],
    pillars: [...city.pillars, ...areas.flatMap(({ pillars }) => pillars)],
    wayfindingSigns: [...(city.wayfindingSigns ?? []), ...areas.flatMap(({ signs }) => signs)],
  };
}
