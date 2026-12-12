export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Placeholder rival street gangs (names/colors in itemConfig GANGS) */
export type GangId = 'pier_rats' | 'scrapyard_kings' | 'chrome_alley_crew';

export type VehicleArchetypeId = 'van' | 'sedan' | 'coupe' | 'truck' | 'police';

export type ItemCategory = 'compact' | 'bulk';

export type ItemKind =
  | 'cash_dirty'
  | 'cyber_stash'
  | 'vault_duffel'
  | 'freight_pallet'
  | 'garbage_bag'
  | 'sidearm';

export type UtilityToolId = 'mask' | 'lockpick' | 'keycard' | 'jammer' | 'drill';

export type DoorSide = 'north' | 'south' | 'east' | 'west';

export interface InteriorDef {
  doorSide: DoorSide;
  secondaryDoorSide?: DoorSide;
  additionalDoorSides?: DoorSide[];
  /** Where a side's door sits along its wall, in metres from the wall's centre (+x on north/south walls, +z on
   *  east/west ones). Doors are centred when absent. */
  doorOffsets?: Partial<Record<DoorSide, number>>;
  /** A side's own door size, e.g. a truck-sized loading dock; other sides use doorWidth x doorHeight */
  doorSizes?: Partial<Record<DoorSide, { width: number; height: number }>>;
  detailedBank?: boolean;
  /** A hand-dressed Big Score (ADR-020): its roof is walkable decks and its detail comes from a dressing function */
  dressing?: 'jewelry_exchange' | 'art_gallery' | 'casino' | 'armored_depot' | 'evidence_lockup';
  doorWidth: number;
  doorHeight: number;
  wallThickness: number;
  floorColor: number;
  role: 'hideout' | 'bank_vault' | 'fence' | 'lab' | 'front_shop' | 'quick_stop' | 'big_score';
  label: string;
}

export interface BuildingDef {
  id: string;
  name: string;
  district: string;
  x: number;
  baseY: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  color: number;
  accentColor?: number;
  roofDriveable?: boolean;
  hasRoofDetails?: boolean;
  houseRoof?: { color: number; rise: number; axis: 'x' | 'z'; front: DoorSide };
  shopfront?: { trim: number; awning: number };
  paintedShopSign?: boolean;
  garageBayNumber?: number;
  hasHelipad?: boolean;
  crownHeight?: number;
  /** no red beacon on the roof: it's a walkable roof (#108) */
  noRoofBeacon?: boolean;
  crownInset?: number;
  /** If defined, building has hollow navigable walls with an open doorway and FPS interior trigger */
  interior?: InteriorDef;
}

export interface DeckSlabDef {
  vehicleApron?: boolean;
  id: string;
  label: string;
  x: number;
  z: number;
  topY: number;
  thickness: number;
  width: number;
  depth: number;
  color: number;
}

export interface PillarDef {
  id: string;
  x: number;
  z: number;
  baseY: number;
  topY: number;
  width: number;
  depth: number;
  color: number;
}

export interface ParapetDef {
  id: string;
  x: number;
  z: number;
  baseY: number;
  height: number;
  width: number;
  depth: number;
  color: number;
}

/**
 * Parameterized experimental / structural ramp spec
 */
export interface RampDef {
  id: string;
  name: string;
  category: 'garage' | 'stunt' | 'return' | 'canal_stunt';
  x: number;
  z: number;
  baseY: number;
  topY: number;
  length: number;
  width: number;
  dirX: number;
  dirZ: number;
  /** Launch multiplier tuning the arc vector off the ramp lip */
  launchImpulse: number;
  solidBase: boolean;
  stairs?: boolean;
  color: number;
  stripeColor: number;
  landingTargetId?: string;
  approachClearance: number;
}

export interface BridgeDef {
  id: string;
  name: string;
  kind: 'service' | 'city_exit';
  x: number;
  z: number;
  topY: number;
  thickness: number;
  /** Span along X */
  lengthX: number;
  /** Span along Z */
  widthZ: number;
  groundY: number;
  /** Support scaffold tower positions along primary span */
  stanchionXs: number[];
  fromSurfaceId: string;
  toSurfaceId: string;
  color: number;
  railColor: number;
  /** For city_exit bridges: skyline gantry status light position */
  gantryZ?: number;
}

export interface StreetGantryDef {
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  baseY: number;
  z: number;
  spanWidth: number;
  height: number;
  yaw: number;
  color: number;
}

export interface DistrictDef {
  naturalGround?: boolean;
  id: string;
  name: string;
  zone: 'city' | 'outskirts';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  color: string;
}

export interface HeistNodeDef {
  id: string;
  name: string;
  district: string;
  tier: 1 | 2 | 3;
  kind: 'apartment_breach' | 'shop_extort' | 'lab_vault' | 'bank_vault';
  x: number;
  baseY: number;
  z: number;
  requiredTool: UtilityToolId | null;
  jammerSupported: boolean;
  durationSec: number;
  rewardKind: 'dirty_cash' | 'vault_duffel' | 'cyber_stash';
  rewardValue: number;
  heatGain: number;
}

export interface FreightNodeDef {
  id: string;
  name: string;
  district: string;
  kind: 'pickup' | 'dropoff' | 'chop_shop' | 'recycling' | 'taxi_stand';
  x: number;
  baseY: number;
  z: number;
  radius: number;
}

export interface FrontBusinessDef {
  id: string;
  name: string;
  kind: 'laundromat' | 'pawn_shop' | 'auto_respray';
  district: string;
  buildingId: string;
  x: number;
  baseY: number;
  z: number;
  costClean: number;
  launderRate: number; // e.g. 0.88 -> 88% return
  /** Chance per heat level that a drop at heat 1-2 brings a raid on this front (drops at heat 3+ are refused) */
  raidRiskPerDrop: number;
  dailyCleanRevenue: number;
}

export interface SecretTriggerDef {
  id: string;
  name: string;
  x: number;
  baseY: number;
  z: number;
  radius: number;
  rewardCash: number;
}

export interface RoadDef {
  id: string;
  name: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  orientation: 'ns' | 'ew';
  shape?: 'circle';
  surface?: 'dirt';
}

export interface PropDef {
  id: string;
  kind: 'container' | 'crate' | 'bollard' | 'lamp' | 'table' | 'dumpster' | 'rack_pad' | 'planter' | 'partition' | 'counter' | 'tree' | 'parasol' | 'reeds' | 'railing';
  x: number;
  baseY: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  yaw: number;
  color: number;
  solid: boolean;
}

export interface SpawnPointDef {
  id: string;
  kind: 'vehicle' | 'agent' | 'bot_vehicle' | 'street_car' | 'police_cruiser' | 'ai_freight';
  archetype: VehicleArchetypeId;
  /** Rival gang that owns this bot vehicle */
  gang?: GangId;
  x: number;
  baseY: number;
  z: number;
  yaw: number;
  label: string;
}

export interface RoadGraphNode {
  id: string;
  x: number;
  z: number;
  zone: 'city' | 'outskirts' | 'bridge';
  bridgeId?: string;
  neighbors: string[];
}

export interface CityConfig {
  gpsExits?: Record<string, { roadNodeId: string; via: Vec3[] }>;
  wayfindingSigns?: { label: string; sublabel: string; pos: Vec3; baseY: number; yaw: number; width: number; color: string }[];
  initialDrivePlacementId?: string;
  groundDressingHalfX?: number;
  groundDressingHalfZ?: number;
  northSkyline?: { x: number; z: number; width: number; depth: number; height: number; color: number; capHeight?: number; windowless?: boolean }[];
  terrain?: import('./terrain').Heightfield;
  landingStrips?: RoadDef[];
  sites: import('./sites').Site[];
  placements: Record<string, import('./placements').Placement>;
  name: string;
  worldHalfX: number;
  worldHalfZ: number;
  /** Canal water channel Z bounds separating City (z < canalMinZ) from Outskirts (z > canalMaxZ) */
  canalMinZ: number;
  canalMaxZ: number;
  waterY: number;
  districts: DistrictDef[];
  roads: RoadDef[];
  gantries: StreetGantryDef[];
  buildings: BuildingDef[];
  decks: DeckSlabDef[];
  pillars: PillarDef[];
  parapets: ParapetDef[];
  ramps: RampDef[];
  bridges: BridgeDef[];
  heistNodes: HeistNodeDef[];
  freightNodes: FreightNodeDef[];
  frontBusinesses: FrontBusinessDef[];
  secretTriggers: SecretTriggerDef[];
  props: PropDef[];
  spawns: SpawnPointDef[];
  roadGraph: RoadGraphNode[];
  garageBays: { bayIndex: number; x: number; z: number; yaw: number }[];
}

export interface VehicleArchetypeSpec {
  id: VehicleArchetypeId;
  name: string;
  length: number;
  width: number;
  height: number;
  radius: number;
  maxSpeed: number;
  accelForce: number;
  mass: number;
  maxHealth: number;
  trunkCapacity: number;
  canHoldBulk: boolean;
  canEquipRamBumper: boolean;
  costClean: number;
}

export interface ItemEntity {
  id: string;
  kind: ItemKind;
  category: ItemCategory;
  label: string;
  value: number;
  /** If stowed in a vehicle trunk */
  inVehicleTrunkId: string | null;
  holderId: string | null;
  /** For sidearm: remaining magazine rounds */
  ammo?: number;
  /** For garbage bag: collected litter pieces (0..5) */
  trashCount?: number;
  /** For freight pallet: destination freight node ID & integrity 0..100 */
  freightTargetNodeId?: string;
  freightIntegrity?: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  grounded: boolean;
  /** True once the item is spent (sold, banked, delivered, confiscated); it leaves the world */
  consumed: boolean;
}

export interface VehicleState {
  id: string;
  archetype: VehicleArchetypeId;
  label: string;
  ownerId: string | null;
  isPersonalOwned: boolean;
  /** Held at the precinct impound lot after a bust until the fee is paid (#44) */
  impounded?: boolean;
  isStolen: boolean;
  hasRamBumper: boolean;
  locked: boolean;
  trunkOpen: boolean;
  trunkSlots: string[];
  color: number;
  accentColor: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  steerAngle: number;
  wheelSpin: number;
  gear: number;
  rpm: number;
  /** Air control: the player's W/S nose tilt while airborne (radians, + = nose down); 0 on the ground (#135) */
  airTilt: number;
  /** Landing thump: suspension compression (m, + = body sunk) and its rate; visual only (#135) */
  suspension: number;
  suspensionVel: number;
  drifting: boolean;
  grounded: boolean;
  health: number;
  maxHealth: number;
  disabled: boolean;
  driverId: string | null;
  sirenActive: boolean;
  airTime: number;
  lastLaunchPos: Vec3 | null;
  lastSafePos: Vec3;
  lastSafeYaw: number;
  impactFlash: number;
}

export interface AgentState {
  id: string;
  name: string;
  isLocal: boolean;
  isBot: boolean;
  isPolice: boolean;
  isFleetDriver: boolean;
  gang: GangId | null;
  suitColor: number;
  tieColor: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  vehicleId: string | null;
  /** 3 physical holdable slots [1][2][3] */
  slots: (string | null)[];
  activeSlot: number;
  /** Utility belt (Mask + contextual heist tools) */
  utilityBelt: Record<UtilityToolId, boolean>;
  masked: boolean;
  insideBuildingId: string | null;
  health: number;
  alive: boolean;
  shootCooldown: number;
  /** Holding aim (right mouse) on foot: tighter camera, slower walk, gun raised */
  aiming?: boolean;
  /** Standing on a surface (false mid-jump or falling) */
  grounded?: boolean;
  /** Feet height at the last moment the agent stood on something (take-off height of a jump or fall) */
  lastGroundY?: number;
  botState?: 'patrol' | 'chase' | 'flee' | 'return_safe' | 'police_pursuit' | 'freight_route' | 'raid';
  botPath?: string[];
  botHostileToLocal?: boolean;
  walkPhase: number;
}

export interface HideoutRackState {
  id: string;
  kind: 'money_printer' | 'cyber_bench' | 'power_cooler';
  slotIndex: number;
  powerDraw: number;
  progress: number; // 0..1
  outputReady: number; // number of cash stacks or cyber stash crates ready to collect
}

export interface ActiveHeistProgress {
  nodeId: string;
  label: string;
  progress: number; // 0..1
  durationSec: number;
  jammed: boolean;
}

export interface ActiveRaidState {
  frontId: string;
  frontName: string;
  x: number;
  z: number;
  timeRemainingSec: number;
  active: boolean;
  /** A raid brought on by a laundering drop: the clean cash that drop made, seized from the Bank if the raid succeeds */
  stakeClean?: number;
}

export interface FreightJobState {
  id: string;
  kind: 'pallet' | 'taxi';
  title: string;
  pickupNodeId: string;
  dropoffNodeId: string;
  payoutClean: number;
  pickedUp: boolean;
}

export interface CareerEconomyState {
  week: number;
  day: number; // 1..5
  lastWeekSummary: string | null;
  dayTimeSec: number;
  dayLengthSec: number;
  clockPausedInOutskirts: boolean;
  /** Wallet: clean cash on you (can be robbed) */
  cleanCash: number;
  /** Bank: clean cash kept safe from robbery, busts and raids */
  bankCash: number;
  /** Dirty cash on you (seized in a bust) */
  dirtyCash: number;
  /** Dirty cash left at your hideout */
  hideoutDirtyCash: number;
  /** Dirty cash dropped at each owned front today (capped per front per day) */
  launderedTodayByFront: Record<string, number>;
  loanSharkDebt: number;
  dailyRent: number;
  realEstateTier: 1 | 2 | 3; // 1=Outskirts Garage, 2=Waterfront Depot, 3=Hillside Estate
  ownedFrontIds: string[];
  racks: HideoutRackState[];
  powerCapacity: number;
  powerUsed: number;
  brownoutTimer: number;
  aiFleetCount: number;
  aiFleetSmuggling: boolean;
  heat: number; // 0..5
  /** How much the police can tie crimes to you personally: unmasked crimes raise it (#46; decay and raids in #45) */
  exposure: number;
  /** An unmasked crime raised Exposure today, so it doesn't drop at the next day rollover (#45) */
  exposureRaisedToday: boolean;
  /** Illicit items in the hideout's Hidden Storage (#45); saved, since world items aren't */
  hiddenItems: { kind: ItemKind; value: number }[];
  /** A tipped-off Hideout Raid lands when the day clock reaches this (#45); null when none is coming */
  hideoutRaidAtSec: number | null;
  heatClearTimer: number;
  bustedTimer: number;
  blockedBridgeIds: string[];
  activeRaid: ActiveRaidState | null;
  activeFreightJob: FreightJobState | null;
  pinnedWaypoint: { label: string; x: number; z: number } | null;
  bayIndex: number;
  /** Your cars held at the precinct impound lot (#44); saved so a reload doesn't release them for free (#82) */
  impoundedVehicleIds: string[];
}

export interface SandboxHUDState {
  title: string;
  subtitle: string;
  eventLog: { id: number; text: string; tone: 'info' | 'gold' | 'alert' | 'success'; age: number }[];
}

export interface PlayerInput {
  throttle: number;
  steer: number;
  strafe: number;
  lookDeltaX: number;
  lookDeltaY: number;
  handbrake: boolean;
  sprint: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
  enterExitVehicle: boolean;
  interact: boolean;
  drop: boolean;
  trade: boolean;
  toggleMask: boolean;
  fireSidearm: boolean;
  /** Jump on foot (Space) */
  jump: boolean;
  /** Aim on foot (hold right mouse) */
  aim: boolean;
  /**
   * Where the player is aiming: the camera position and its centre-of-screen direction (unit vector). Shots land
   * where the crosshair points. Null (headless harness) aims along the agent's yaw and pitch instead.
   */
  aimOrigin: Vec3 | null;
  aimDir: Vec3 | null;
  recover: boolean;
  lockCar: boolean;
  selectSlot: number | null;
}

/** One pistol shot (or dry-fire click) for the renderer to play back: tracer, muzzle flash, impact, sound. */
export interface ShotEvent {
  seq: number;
  shooterId: string;
  kind: 'shot' | 'dry';
  from: Vec3;
  to: Vec3;
  hit: 'agent' | 'vehicle' | 'world' | 'none';
  targetId: string | null;
  killed: boolean;
}

export type DebugTargetId =
  | 'car'
  | 'garage_bridge'
  | 'plaza_ramp'
  | 'canal_stunt'
  | 'exit_bridges'
  | 'outskirts_bays'
  | 'rooftop_ramp'
  | 'city';

export type DebugAngleId = 'approach' | 'side' | 'ground' | 'overview';

export interface SpatialIssue {
  severity: 'error' | 'warning';
  code: string;
  entityId: string;
  message: string;
}

export interface SpatialValidationReport {
  passed: boolean;
  checkedBuildings: number;
  checkedInteriors: number;
  checkedDecks: number;
  checkedPillars: number;
  checkedRamps: number;
  checkedBridges: number;
  checkedGantries: number;
  checkedSpawns: number;
  issues: SpatialIssue[];
}
