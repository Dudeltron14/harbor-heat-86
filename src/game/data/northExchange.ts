import { addHarborBank } from './harborBank';
import { addJewelryExchange } from './jewelryExchange';
import { addArtGallery } from './artGallery';
import { addCasino } from './casino';
import { addArmoredDepot } from './armoredDepot';
import { addEvidenceLockup } from './evidenceLockup';
import { addCashOutSites } from './cashOutSites';
import { addStarterGarages } from './starterGarages';
import { addHideoutAreas } from './hideoutAreas';
import { addMarshTrack } from './marshTrack';
import { addOldTown } from './oldTown';
import { addExchangeTerrain } from './exchangeTerrain';
import { addAlderPoint } from './alderPoint';
import { addTidelineBoardwalk } from './tidelineBoardwalk';
import { CITY_CONFIG } from './cityConfig';
import type { Site } from './sites';
import type { BuildingDef, CityConfig, DeckSlabDef, InteriorDef, PropDef, RampDef, RoadGraphNode } from './types';

const DISTRICT = 'North Exchange';
const BLOCK = 64;
const STREET = 20;
const SIDEWALK = 4;
const PITCH = BLOCK + STREET;
const WEST = 0;
const SOUTH = -182;

const archetypes = {
  diner: { width: 22, depth: 15, height: 6, color: 0xe3c4a7, accentColor: 0xd65d48 },
  recordShop: { width: 16, depth: 15, height: 5.8, color: 0xc4afbd, accentColor: 0xc5588e },
  videoShop: { width: 16, depth: 15, height: 5.5, color: 0xbfb999, accentColor: 0xc29239 },
  offices: { width: 24, depth: 23, height: 20, color: 0x9faeb3, accentColor: 0x566f86 },
  tenement: { width: 29, depth: 20, height: 13, color: 0xad826d, accentColor: 0xe1b580 },
  arcade: { width: 17, depth: 18, height: 9, color: 0xa096b8, accentColor: 0xd35aab, hasRoofDetails: true },
  cinema: { width: 27, depth: 20, height: 10, color: 0xbc8c80, accentColor: 0xe5a142, hasRoofDetails: true },
  officeAnnex: { width: 17, depth: 15, height: 12, color: 0x94a6a5, accentColor: 0x52b8ae },
  convenience: { width: 16, depth: 14, height: 5.6, color: 0xd8cfb8, accentColor: 0x3fae6a },
  garageOffice: { width: 10, depth: 15, height: 6, color: 0xc0ac87, accentColor: 0xdbb551 },
  rooftop: { width: 14, depth: 20, height: 4, color: 0xb8aea0, accentColor: 0xdbb551, roofDriveable: true },
} satisfies Record<string, Partial<BuildingDef>>;

interface Lot {
  id: string;
  name: string;
  archetype: keyof typeof archetypes;
  x: number;
  z: number;
  quickStop?: true;
  /** the back door's route runs round this side to the front street (when another building stands behind) */
  backAround?: 'east';
  paintedShopSign?: true;
}

const lots: Lot[] = [
  { id: 'exchange_diner', name: 'Sunrise Diner', archetype: 'diner', x: 29, z: SOUTH - 35, quickStop: true },
  { id: 'exchange_arcade', name: 'High Score Arcade', archetype: 'arcade', x: 63, z: SOUTH - 25 },
  { id: 'exchange_cinema', name: 'Marquee Cinema', archetype: 'cinema', x: 57, z: SOUTH - 63 },
  { id: 'exchange_records', name: 'Flip Side Records', archetype: 'recordShop', x: 105, z: SOUTH - 56, quickStop: true },
  { id: 'exchange_telegraph', name: 'Harbor Telegraph', archetype: 'offices', x: 126, z: SOUTH - 35 },
  { id: 'exchange_annex', name: 'Telegraph Annex', archetype: 'officeAnnex', x: 145, z: SOUTH - 63 },
  { id: 'exchange_courtyard', name: 'Exchange Court', archetype: 'tenement', x: 124, z: SOUTH - 133 },
  { id: 'exchange_video', name: 'Rewind Video', archetype: 'videoShop', x: 147, z: SOUTH - 148, quickStop: true },
  { id: 'exchange_mart', name: 'Night Owl Mart', archetype: 'convenience', x: 136, z: SOUTH - 110, quickStop: true, backAround: 'east', paintedShopSign: true },
  { id: 'exchange_garage_office', name: 'EXCHANGE GARAGE', archetype: 'garageOffice', x: 20, z: SOUTH - 126 },
  { id: 'exchange_maintenance', name: 'Exchange Maintenance', archetype: 'officeAnnex', x: 107, z: SOUTH - 102 },
  { id: 'exchange_roof', name: 'Exchange Roof Terrace', archetype: 'rooftop', x: 65, z: SOUTH - 134 },
];

const quickStopInterior: InteriorDef = {
  doorSide: 'south', secondaryDoorSide: 'north', doorWidth: 3.6, doorHeight: 3, wallThickness: 0.36,
  floorColor: 0x67635b, role: 'quick_stop', label: 'SHOP & STOCKROOM',
};
const buildings: BuildingDef[] = lots.map(({ archetype, quickStop, backAround: _backAround, ...lot }) => ({
  ...archetypes[archetype], ...lot, district: DISTRICT, baseY: 0,
  ...(quickStop ? { interior: quickStopInterior } : {}),
}));

const sites = lots.map(({ id, x, z, archetype, quickStop, backAround }): Site => {
  const nodes: Site['nodes'] = {};
  if (archetype === 'rooftop') {
    nodes.terrace = { x, z, baseY: archetypes.rooftop.height, yaw: 0 };
    nodes.lookout = { x: x + 5.1, z: z - 6.2, baseY: archetypes.rooftop.height, yaw: Math.PI / 2 };
  }
  if (quickStop) {
    const nearestAvenue = Math.round((x - WEST) / PITCH);
    const frontStreet = Math.floor((SOUTH - z) / PITCH);
    const backStreet = frontStreet + 1;
    const halfDepth = archetypes[archetype].depth / 2;
    nodes.front_entry = {
      x, z: z + halfDepth, baseY: 0, yaw: Math.PI,
      approach: { roadNodeId: `exchange_${nearestAvenue}_${frontStreet}`, via: [{ x, y: 0, z: SOUTH - frontStreet * PITCH }] },
    };
    const frontZ = SOUTH - frontStreet * PITCH;
    const sideX = x + archetypes[archetype].width / 2 + 1.5;
    nodes.back_entry = {
      x, z: z - halfDepth, baseY: 0, yaw: 0,
      approach: backAround
        ? { roadNodeId: `exchange_${nearestAvenue}_${frontStreet}`, via: [
          { x: sideX, y: 0, z: frontZ }, { x: sideX, y: 0, z: z - halfDepth - 1.5 }, { x, y: 0, z: z - halfDepth - 1.5 },
        ] }
        : { roadNodeId: `exchange_${nearestAvenue}_${backStreet}`, via: [{ x, y: 0, z: SOUTH - backStreet * PITCH }] },
    };
    nodes.counter = { x: x + 2.6, z: z + 1, baseY: 0, yaw: Math.PI / 2 };
    nodes.back_room = { x, z: z - halfDepth * 0.65, baseY: 0, yaw: Math.PI };
  }
  return { id, district: DISTRICT, tierHint: quickStop ? 'quick_stop' : 'exterior', nodes };
});

const shopFixtures: PropDef[] = buildings.flatMap((building) => {
  if (building.interior?.role !== 'quick_stop') return [];
  const { id, x, z, width } = building;
  const partitionWidth = width / 2 - 2;
  const furniture = { baseY: 0, yaw: 0, solid: true };
  return [
    { ...furniture, id: `${id}_counter`, kind: 'counter', x: x + 4.2, z: z + 1, width: 1.4, depth: 3.2, height: 1.1, color: 0x987d66 },
    { ...furniture, id: `${id}_shelf`, kind: 'crate', x: x + width / 2 - 1.25, z: z - 5, width: 1.0, depth: 2.8, height: 1.7, color: 0x786a57 },
    ...[-1, 1].map((side): PropDef => ({
      ...furniture, id: `${id}_stockroom_${side}`, kind: 'partition',
      x: x + side * (2 + partitionWidth / 2), z: z - 2.8,
      width: partitionWidth, depth: 0.29, height: 2.6, color: 0xac9d89,
    })),
    // a strip curtain across the stockroom doorway: walk-through, but you can't see out the back door from the street
    { ...furniture, id: `${id}_stock_curtain`, kind: 'partition', x, z: z - 2.8, width: 4, depth: 0.08, height: 2.6, color: 0x7d8b86, solid: false },
  ];
});

const storefrontProps: PropDef[] = [
  { id: 'sunrise_diner_booth', kind: 'table', x: 22.4, z: SOUTH - 31.4, baseY: 0, width: 3, depth: 1.8, yaw: 0, height: 0.95, color: 0xd1af80, solid: true },
  { id: 'sunrise_diner_booth_seat', kind: 'counter', x: 19.4, z: SOUTH - 31.4, baseY: 0, width: 1.2, depth: 2.3, yaw: 0, height: 0.85, color: 0x9c4841, solid: true },
  { id: 'flip_side_record_bin', kind: 'counter', x: 101.2, z: SOUTH - 53, baseY: 0, width: 2.2, depth: 2.4, yaw: 0, height: 1.15, color: 0x6a4f69, solid: true },
  { id: 'rewind_video_display', kind: 'counter', x: 142, z: SOUTH - 145.4, baseY: 0, width: 1.3, depth: 3.5, yaw: 0, height: 1.8, color: 0xb38d4c, solid: true },
  { id: 'night_owl_cooler', kind: 'counter', x: 128.8, z: SOUTH - 107.8, baseY: 0, width: 0.9, depth: 5.6, yaw: 0, height: 2.1, color: 0xcfe0e4, solid: true },
  { id: 'night_owl_aisle', kind: 'counter', x: 132.6, z: SOUTH - 107.4, baseY: 0, width: 1, depth: 4, yaw: 0, height: 1.5, color: 0xb94f3d, solid: true },
  { id: 'night_owl_bench', kind: 'table', x: 130.4, z: SOUTH - 101.9, baseY: 0, width: 2.8, depth: 0.65, height: 0.58, yaw: 0, color: 0x9d6541, solid: true },
  { id: 'night_owl_news_boxes', kind: 'counter', x: 141.2, z: SOUTH - 101.9, baseY: 0, width: 1.2, depth: 0.5, height: 1, yaw: 0, color: 0x2f6fa8, solid: true },
  { id: 'night_owl_atm', kind: 'counter', x: 143.1, z: SOUTH - 102.6, baseY: 0, width: 1, depth: 0.7, yaw: 0, height: 1.9, color: 0x52616a, solid: true },
];

const rampStyle = { width: 7, dirX: 0, dirZ: -1, baseY: 0, topY: 4, launchImpulse: 1, solidBase: true, color: 0x908981, stripeColor: 0xe7b849, approachClearance: 7 };
const ramps: RampDef[] = [
  { ...rampStyle, id: 'exchange_garage_ramp', name: 'Exchange Garage entrance', category: 'garage', x: 42, z: SOUTH - 112, length: 20, landingTargetId: 'exchange_garage_deck' },
  { ...rampStyle, id: 'exchange_terrace_return', name: 'Exchange Terrace street descent', category: 'return', x: 65, z: SOUTH - 109, length: 30, landingTargetId: 'exchange_roof' },
  { ...rampStyle, id: 'exchange_drop_ramp', name: 'Exchange Garage alley jump', category: 'stunt', x: 42, z: SOUTH - 142, baseY: 4, topY: 5.4, length: 8, launchImpulse: 1, approachClearance: 5 },
];
const arrivalSite: Site = {
  id: 'exchange_garage_apron', district: DISTRICT, tierHint: 'exterior',
  nodes: { arrival: { x: 42, baseY: 0.05, z: SOUTH - 94, yaw: Math.PI } },
};
const terraceExit = 'exchange_terrace_road';
const terraceCenter = { x: 65, y: 4, z: SOUTH - 134 };
const terraceDescent = { x: 65, y: 4, z: SOUTH - 124 };

export function createNorthExchange(city: CityConfig = CITY_CONFIG): CityConfig {
  const roads = [...city.roads];
  const sidewalks: DeckSlabDef[] = [];
  const roadGraph: RoadGraphNode[] = city.roadGraph.map((node) => node.id === 'n_nc'
    ? { ...node, neighbors: [...node.neighbors, 'exchange_0_0'] }
    : node);
  for (let i = 0; i <= 2; i++) {
    const x = WEST + i * PITCH;
    const z = SOUTH - i * PITCH;
    roads.push(
      { id: `exchange_avenue_${i}`, name: 'Exchange Avenue', x, z: SOUTH - PITCH, width: STREET, depth: 2 * PITCH + STREET, orientation: 'ns' },
      { id: `exchange_cross_${i}`, name: 'Exchange Cross Street', x: WEST + PITCH, z, width: 2 * PITCH + STREET, depth: STREET, orientation: 'ew' },
    );
    for (let j = 0; j <= 2; j++) {
      const neighbors = [
        ...(i > 0 ? [`exchange_${i - 1}_${j}`] : []),
        ...(i < 2 ? [`exchange_${i + 1}_${j}`] : []),
        ...(j > 0 ? [`exchange_${i}_${j - 1}`] : []),
        ...(j < 2 ? [`exchange_${i}_${j + 1}`] : []),
        ...(i === 0 && j === 0 ? ['n_nc'] : []),
      ];
      if (j === 1 && i < 2) {
        const across = neighbors.indexOf(`exchange_${1 - i}_1`);
        neighbors[across] = terraceExit;
      }
      roadGraph.push({ id: `exchange_${i}_${j}`, x, z: SOUTH - j * PITCH, zone: 'city', neighbors });
      if (i < 2 && j < 2) {
        const cx = x + PITCH / 2;
        const cz = SOUTH - (j + 0.5) * PITCH;
        const edge = (BLOCK - SIDEWALK) / 2;
        const slab = { label: 'Exchange sidewalk', topY: 0.05, thickness: 0.05, color: 0xb7b2a9 };
        sidewalks.push(
          { ...slab, id: `exchange_walk_${i}_${j}_n`, x: cx, z: cz - edge, width: BLOCK, depth: SIDEWALK },
          { ...slab, id: `exchange_walk_${i}_${j}_s`, x: cx, z: cz + edge, width: BLOCK, depth: SIDEWALK },
          { ...slab, id: `exchange_walk_${i}_${j}_w`, x: cx - edge, z: cz, width: SIDEWALK, depth: BLOCK - 2 * SIDEWALK },
          { ...slab, id: `exchange_walk_${i}_${j}_e`, x: cx + edge, z: cz, width: SIDEWALK, depth: BLOCK - 2 * SIDEWALK },
        );
      }
    }
  }
  roadGraph.push({ id: terraceExit, x: 65, z: SOUTH - PITCH, zone: 'city', neighbors: ['exchange_0_1', 'exchange_1_1'] });
  roads.push({ id: 'exchange_connector', name: 'North Exchange Approach', x: 0, z: -152, width: 18, depth: 40, orientation: 'ns' });

  return addHideoutAreas(addEvidenceLockup(addArmoredDepot(addCasino(addArtGallery(addJewelryExchange(addHarborBank(addCashOutSites(addStarterGarages(addMarshTrack(addExchangeTerrain(addOldTown(addTidelineBoardwalk(addAlderPoint({
    ...city,
    name: 'HARBOR CITY',
    groundDressingHalfX: city.groundDressingHalfX ?? city.worldHalfX,
    groundDressingHalfZ: city.groundDressingHalfZ ?? city.worldHalfZ,
    northSkyline: [
      { x: -226, z: -435, width: 78, depth: 30, height: 17, color: 0x969086, windowless: true },
      { x: -174, z: -466, width: 40, depth: 31, height: 42, color: 0x9b8276, capHeight: 7 },
      { x: -108, z: -486, width: 37, depth: 39, height: 65, color: 0x8f9998, capHeight: 16 },
      { x: -52, z: -467, width: 55, depth: 27, height: 28, color: 0xb1a091 },
      { x: 18, z: -461, width: 74, depth: 29, height: 16, color: 0x908578, capHeight: 5, windowless: true },
      { x: 92, z: -494, width: 26, depth: 31, height: 76, color: 0xa9a397, capHeight: 10 },
      { x: 136, z: -483, width: 46, depth: 30, height: 40, color: 0x918e8b },
      { x: 193, z: -453, width: 33, depth: 24, height: 23, color: 0xa2927b, capHeight: 5 },
      { x: 246, z: -428, width: 52, depth: 24, height: 12, color: 0x8f9894, windowless: true },
    ],
    districts: [...city.districts, { id: 'dist_north_exchange', name: DISTRICT, zone: 'city', minX: -10, maxX: 178, minZ: SOUTH - 2 * PITCH - STREET / 2, maxZ: SOUTH + STREET / 2, color: '#e1b580' }],
    roads,
    roadGraph,
    gpsExits: {
      ...city.gpsExits,
      exchange_garage_deck: { roadNodeId: terraceExit, via: [{ x: 47, y: 4, z: terraceCenter.z }, terraceCenter, terraceDescent] },
      exchange_walkover: { roadNodeId: terraceExit, via: [terraceCenter, terraceDescent] },
      exchange_roof: { roadNodeId: terraceExit, via: [terraceDescent] },
      exchange_terrace_return: { roadNodeId: terraceExit, via: [] },
    },
    wayfindingSigns: [
      ...(city.wayfindingSigns ?? []),
      { label: 'LOOKOUT  →', sublabel: 'TURN RIGHT AT THE CREST', pos: { x: 51, y: 6.3, z: SOUTH - 141 }, baseY: 4, yaw: 0, width: 4.8, color: '#20434b' },
      { label: 'HARBOR LOOKOUT', sublabel: 'ROOFTOP TERRACE', pos: { x: 59.5, y: 6.4, z: SOUTH - 141 }, baseY: 4, yaw: -Math.PI / 2, width: 5.2, color: '#20434b' },
      { label: 'STUNT DROP', sublabel: 'RECOVERY LANE BELOW', pos: { x: 36, y: 5.65, z: SOUTH - 144 }, baseY: 4, yaw: 0, width: 3.25, color: '#664121' },
      { label: '↓  STREET EXIT', sublabel: 'EXCHANGE CROSS STREET', pos: { x: 68.9, y: 5.8, z: SOUTH - 124.7 }, baseY: 4, yaw: Math.PI, width: 4.2, color: '#20434b' },
      { label: 'ATM', sublabel: '24 HOUR CASH', pos: { x: 143.1, y: 2.75, z: SOUTH - 102.2 }, baseY: 0, yaw: 0, width: 1.5, color: '#1f5a3c' },
      { label: 'HARBOR LOOKOUT', sublabel: 'EXCHANGE ROOF TERRACE', pos: { x: 65, y: 5.65, z: SOUTH - 143.1 }, baseY: 4, yaw: 0, width: 4.4, color: '#5f462a' },
    ],
    buildings: [...city.buildings, ...buildings],
    sites: [...city.sites, ...sites, arrivalSite],
    placements: {
      ...city.placements,
      exchange_playtest_start: { siteId: arrivalSite.id, nodeId: 'arrival' },
    },
    props: [...city.props, ...shopFixtures, ...storefrontProps,
      { id: 'exchange_cinema_court_seat', kind: 'table', x: 57, z: SOUTH - 46.7, baseY: 0.06, width: 3, depth: 0.7, height: 0.68, yaw: 0, color: 0x976454, solid: true },
      { id: 'exchange_cinema_court_planter', kind: 'planter', x: 49.3, z: SOUTH - 47, baseY: 0.06, width: 2, depth: 5, height: 1.15, yaw: 0, color: 0xa37e69, solid: true },
      { id: 'exchange_telegraph_court_seat', kind: 'table', x: 146, z: SOUTH - 33, baseY: 0.06, width: 2.8, depth: 0.65, height: 0.58, yaw: Math.PI / 2, color: 0x776452, solid: true },
      { id: 'exchange_telegraph_court_planter', kind: 'planter', x: 151, z: SOUTH - 29, baseY: 0.06, width: 2.2, depth: 4, height: 1.3, yaw: 0, color: 0x979385, solid: true },
      { id: 'exchange_green_north_bed', kind: 'planter', x: 207, z: SOUTH - 115, baseY: 0, width: 14, depth: 2.8, height: 1.6, yaw: 0, color: 0xaaa18c, solid: true },
      { id: 'exchange_green_south_bed', kind: 'planter', x: 207, z: SOUTH - 87, baseY: 0, width: 14, depth: 2.8, height: 1.6, yaw: 0, color: 0xaaa18c, solid: true },
      { id: 'exchange_green_west_bench', kind: 'table', x: 200, z: SOUTH - 102, baseY: 0.06, width: 2.8, depth: 0.65, height: 0.58, yaw: Math.PI / 2, color: 0x9d6541, solid: true },
      { id: 'exchange_green_east_bench', kind: 'table', x: 214, z: SOUTH - 102, baseY: 0.06, width: 2.8, depth: 0.65, height: 0.58, yaw: Math.PI / 2, color: 0x9d6541, solid: true },
      { id: 'exchange_connector_north_edge', kind: 'partition', x: 56, z: SOUTH - 137.3, baseY: 4, width: 4, depth: 0.14, height: 0.025, yaw: 0, color: 0xe7b849, solid: false },
      { id: 'exchange_connector_south_edge', kind: 'partition', x: 56, z: SOUTH - 130.7, baseY: 4, width: 4, depth: 0.14, height: 0.025, yaw: 0, color: 0xe7b849, solid: false },
      { id: 'exchange_cinema_planter', kind: 'planter', x: 66, z: SOUTH - 51.6, baseY: 0, width: 4.8, depth: 1.2, height: 1.1, yaw: 0, color: 0x9b695b, solid: true },
      { id: 'exchange_diner_planter', kind: 'planter', x: 20.5, z: SOUTH - 25, baseY: 0, width: 3.6, depth: 1.4, height: 1.05, yaw: 0, color: 0xa98563, solid: true },
      { id: 'exchange_roof_planter_west', kind: 'planter', x: 60.7, z: SOUTH - 141.5, baseY: 4, width: 4.2, depth: 1.2, height: 1.05, yaw: 0, color: 0x957965, solid: true },
      { id: 'exchange_roof_planter_east', kind: 'planter', x: 69.3, z: SOUTH - 141.5, baseY: 4, width: 3.8, depth: 1.2, height: 1.05, yaw: 0, color: 0x957965, solid: true },
      { id: 'exchange_roof_bench', kind: 'table', x: 69.8, z: SOUTH - 139, baseY: 4, width: 2.8, depth: 0.65, height: 0.58, yaw: 0, color: 0x9d6541, solid: true },
      { id: 'exchange_roof_guardrail', kind: 'partition', x: 71.7, z: SOUTH - 134, baseY: 4, width: 0.35, depth: 18.8, height: 0.85, yaw: 0, color: 0x637274, solid: true },
    ],
    ramps: [...city.ramps, ...ramps],
    parapets: [...city.parapets,
      { id: 'exchange_deck_west', x: 30.25, z: SOUTH - 134, baseY: 4, height: 0.85, width: 0.5, depth: 24, color: 0x8a8883 },
      { id: 'exchange_deck_nw', x: 34, z: SOUTH - 145.75, baseY: 4, height: 0.85, width: 8, depth: 0.5, color: 0x8a8883 },
      { id: 'exchange_deck_ne', x: 50, z: SOUTH - 145.75, baseY: 4, height: 0.85, width: 8, depth: 0.5, color: 0x8a8883 },
    ],
    decks: [...city.decks, ...sidewalks,
      { id: 'exchange_cinema_court', label: 'Marquee Court', x: 58, z: SOUTH - 45, topY: 0.06, thickness: 0.06, width: 23, depth: 12, color: 0xb48c79 },
      { id: 'exchange_telegraph_court', label: 'Telegraph Courtyard', x: 148, z: SOUTH - 34, topY: 0.06, thickness: 0.06, width: 12, depth: 21, color: 0xaca598 },
      { id: 'exchange_green_inner_walk', label: 'Telegraph Green Path', x: 207, z: SOUTH - 101, topY: 0.06, thickness: 0.02, width: 25, depth: 3, color: 0xc3b7a3 },
      { id: 'exchange_green', label: 'Telegraph Green', x: 207, z: SOUTH - 101, topY: 0.04, thickness: 0.04, width: 24, depth: 24, color: 0x939d79 },
      { id: 'exchange_green_walk', label: 'Telegraph Green Walk', x: 186.5, z: SOUTH - 101, topY: 0.04, thickness: 0.04, width: 17, depth: 3, color: 0xc3b7a3 },
      { id: 'exchange_garage_deck', label: 'Exchange Garage', x: 42, z: SOUTH - 134, topY: 4, thickness: 0.45, width: 24, depth: 24, color: 0x9c968c },
      { id: 'exchange_walkover', label: 'Exchange Roof Connector', x: 56, z: SOUTH - 134, topY: 4, thickness: 0.45, width: 4, depth: 7, color: 0x858981 },
    ],
    pillars: [...city.pillars,
      { id: 'exchange_garage_nw', x: 31, z: SOUTH - 145, baseY: 0, topY: 3.55, width: 1, depth: 1, color: 0x89847d },
      { id: 'exchange_garage_ne', x: 53, z: SOUTH - 145, baseY: 0, topY: 3.55, width: 1, depth: 1, color: 0x89847d },
      { id: 'exchange_garage_sw', x: 31, z: SOUTH - 123, baseY: 0, topY: 3.55, width: 1, depth: 1, color: 0x89847d },
      { id: 'exchange_garage_se', x: 53, z: SOUTH - 123, baseY: 0, topY: 3.55, width: 1, depth: 1, color: 0x89847d },
    ],
  }))))))))))))));
}
