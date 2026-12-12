import { findStreetLampPositions, isInsideRoad } from '../data/streetLamps';
import { findConnectedRoadPath } from '../sim/pathfinding';
import { CameraRig } from '../render/cameraRig';
import { PROP_ASSETS, propColliderBox, type PropAssetId, type PropInstance } from '../data/propLibrary';
import { RESPAWN_SEC } from '../sim/propCollision';
import { corners } from '../sim/propPhysics';
import { VEHICLE_ARCHETYPES } from '../data/vehicleConfig';
import { streetLayout } from '../data/streetLayout';
import { PROP_PARTS } from '../render/propMeshes';
import { createCameraCollisionWorld, sightBlockedByCity } from '../render/cameraCollision';
import { buildShotFloorBoxes, castRay } from '../sim/ballistics';
import { createEmptyPlayerInput } from '../sim/botAI';
import { AgentHarness } from './agentHarness';
import { HARBOR_CITY } from '../data/harborCity';
import { GameSimulation } from '../sim/simulation';
import { buildSolidColliders, querySupportSurface } from '../sim/math';
import { createNorthExchange } from '../data/northExchange';
import { FIRST_UNIT_BAY, HIDEOUT_AREAS } from '../data/hideoutAreas';
import { stepAgentOnFoot } from '../sim/agentPhysics';
import { stepVehiclePhysics } from '../sim/vehiclePhysics';
import { validateCitySpatialInvariants } from '../sim/spatialValidator';
import { ITEM_TEMPLATES, RACK_CATALOG } from '../data/itemConfig';
import { gpsCurbPoint, gpsPlaces, gpsRoute, gpsZoomCenter, pickGpsPin } from '../render/gpsMinimap';
import { resolveCityPlacementVec3 } from '../data/sites';
import { findNearestRoadNode } from '../sim/pathfinding';
import * as THREE from 'three';
import { createItem } from '../sim/itemSystem';
import { glowsAtNight } from '../render/atmosphere';
import { batchStaticMeshes } from '../render/staticBatcher';
import { BUST_FINE_PER_HEAT, buyFrontBusiness, EXPOSURE_MAX, IMPOUND_FEE, FRONT_DAILY_LAUNDER_CAP, launderAtFront, loadCareerFromStorage, payClean, saveCareerToStorage } from '../modes/economy';

/**
 * Playable scenario tests: each one plays a real gameplay loop through the agent harness
 * (autopilot + button presses, same inputs as a human) and asserts the outcome.
 * Cheats are only used for setup that would otherwise take minutes of grinding.
 *
 *   npm run test:scenarios            # all scenarios
 *   npm run test:scenarios -- fence   # only scenarios whose name contains "fence"
 */

type Obs = ReturnType<AgentHarness['observe']>;

class AssertionFailed extends Error {}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new AssertionFailed(msg);
}

function arrived(h: AgentHarness, target: string, opts: Parameters<AgentHarness['goto']>[1] = {}): void {
  const r = h.goto(target, { timeoutSec: 150, ...opts });
  expect(r.status === 'arrived', `goto ${target} -> ${r.status} (${r.distanceRemaining}m left${r.note ? `, ${r.note}` : ''})`);
}

/** A placed prop of this asset on the kerb of a north-south road, and the x direction from it toward the road */
function kerbProp(h: AgentHarness, asset: PropAssetId): { prop: PropInstance; dir: number } {
  for (const prop of streetLayout(h.sim.city).props) {
    if (prop.asset !== asset) continue;
    const road = h.sim.city.roads.find((r) => r.orientation === 'ns' && Math.abs(prop.x - r.x) > r.width / 2 && Math.abs(prop.x - r.x) < r.width / 2 + 3.5 && Math.abs(prop.z - r.z) < r.depth / 2 - 10);
    if (!road) continue;
    const dir = Math.sign(road.x - prop.x);
    // a clear run-up: nothing else solid in the 8 m of road and sidewalk in front of the prop
    const blocked = [...h.sim.staticColliders, ...h.sim.props.solid()].some((b) => b.id !== prop.id && b.maxZ > prop.z - 3 && b.minZ < prop.z + 3 && b.maxX > Math.min(prop.x, prop.x + dir * 8) && b.minX < Math.max(prop.x, prop.x + dir * 8));
    // and no traffic about (a passing patrol car would knock it over mid-test)
    if (!blocked && !h.sim.vehicles.some((c) => c.driverId !== h.sim.getLocalAgent().id && Math.hypot(c.pos.x - prop.x, c.pos.z - prop.z) < 30)) return { prop, dir };
  }
  throw new Error(`no ${asset} with a clear run-up on a north-south kerb`);
}

const nearestItem = (o: Obs, kind: string) => o.nearby.items.find((i) => i.kind === kind);

interface Scenario {
  name: string;
  /** World seed; defaults to 1337. Use the seed from an issue's repro to replay it. */
  seed?: number;
  city?: typeof createNorthExchange;
  run: (h: AgentHarness) => void;
}

const scenarios: Scenario[] = [
  {
    name: 'alder point: the Wren Passage is walkable through the backyard and gate',
    run: (h) => {
      const city = h.sim.city;
      const pavement = (id: string) => city.decks.find((deck) => deck.id === id)!;
      const upper = pavement('alder_cut_through_upper');
      const turn = pavement('alder_cut_through_turn');
      const lower = pavement('alder_cut_through_lower');
      const colliders = buildSolidColliders(city);
      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      foot.pos = { x: upper.x - upper.width / 2 - 1, y: 0, z: upper.z };
      const input = { ...createEmptyPlayerInput(), throttle: 0.55 };
      const walk = (yaw: number, reached: () => boolean) => {
        foot.yaw = yaw;
        foot.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 900 && !reached(); i++) stepAgentOnFoot(foot, input, city, colliders, 1 / 60);
        expect(reached(), `pedestrian hit a shortcut obstruction at ${JSON.stringify(foot.pos)}`);
      };
      walk(Math.PI / 2, () => foot.pos.x >= turn.x);
      walk(Math.PI, () => foot.pos.z <= lower.z);
      walk(-Math.PI / 2, () => foot.pos.x <= lower.x - lower.width / 2);

      const footway = pavement('alder_court_footway');
      const courtGate = pavement('alder_court_side_gate');
      foot.pos = { x: footway.x, y: 0, z: footway.z + footway.depth / 2 + 1 };
      walk(Math.PI, () => foot.pos.z <= courtGate.z);
      walk(Math.PI / 2, () => foot.pos.x >= courtGate.x + courtGate.width / 2);
    },
  },
  {
    name: 'tideline boardwalk: cross the hotel roof and recover a short jump to the service lane',
    run: (h) => {
      const city = h.sim.city;
      const colliders = buildSolidColliders(city);
      const ramp = (id: string) => city.ramps.find((item) => item.id === id)!;
      const entrance = ramp('tideline_garage_ramp');
      const descent = ramp('tideline_roof_return');
      const jump = ramp('tideline_lower_yard_jump');
      const serviceRoad = city.roads.find(({ id }) => id === 'tideline_service_lane')!;
      const car = h.sim.getLocalVehicle()!;
      const input = { ...createEmptyPlayerInput(), throttle: 0.4 };
      const drive = (yaw: number, reached: () => boolean) => {
        car.yaw = yaw;
        car.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 900 && !reached(); i++) stepVehiclePhysics(car, input, city, colliders, 1 / 60);
        expect(reached(), `car stalled at ${JSON.stringify(car.pos)}`);
      };
      car.pos = { x: entrance.x + entrance.length / 2 + 4, y: entrance.baseY, z: entrance.z };
      drive(-Math.PI / 2, () => car.pos.x <= descent.x);
      expect(Math.abs(car.pos.y - entrance.topY) < 0.1, 'car should drive across the service bridge and onto the hotel');
      drive(Math.PI, () => car.pos.z <= serviceRoad.z + 1);
      expect(car.pos.y < 0.1, 'hotel descent should lead onto the service lane');

      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      foot.pos = { x: entrance.x + entrance.length / 2 + 2, y: entrance.baseY, z: entrance.z };
      foot.yaw = -Math.PI / 2;
      const walkInput = { ...input, throttle: 1 };
      for (let i = 0; i < 1200 && foot.pos.x > descent.x; i++) stepAgentOnFoot(foot, walkInput, city, colliders, 1 / 60);
      expect(foot.pos.x <= descent.x && Math.abs(foot.pos.y - descent.topY) < 0.1, 'bridge should also be walkable');
      foot.yaw = Math.PI;
      foot.vel = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 1200 && foot.pos.z > serviceRoad.z + 1; i++) stepAgentOnFoot(foot, walkInput, city, colliders, 1 / 60);
      expect(foot.pos.z <= serviceRoad.z + 1 && foot.pos.y < 0.1, 'pedestrians should walk down to the service lane');

      car.pos = { x: jump.x, y: jump.baseY, z: jump.z + jump.length / 2 + 2 };
      let airborne = false;
      drive(Math.PI, () => {
        airborne ||= !car.grounded;
        return airborne && car.grounded;
      });
      expect(car.pos.z < jump.z - jump.length / 2 && car.pos.y < 0.1, 'short jump should land in the lower yard');
      drive(Math.PI, () => car.pos.z <= serviceRoad.z + 1);
    },
  },
  {
    name: 'alder point: the cul-de-sac is connected and street lamps clear all roads',
    run: (h) => {
      const exchange = h.sim.city;
      const arrival = exchange.roadGraph.find(({ id }) => id === 'exchange_0_0')!;
      const court = exchange.roadGraph.find(({ id }) => id === 'alder_court')!;
      const route = findConnectedRoadPath(exchange, { ...arrival, y: 0 }, { ...court, y: 0 });
      expect(route?.at(-1)?.id === court.id, 'Alder Court should be routable from North Exchange');
      for (let i = 1; i < route.length; i++) {
        const start = route[i - 1];
        const end = route[i];
        for (let sample = 0; sample <= 10; sample++) {
          const t = sample / 10;
          const x = start.x + (end.x - start.x) * t;
          const z = start.z + (end.z - start.z) * t;
          expect(exchange.roads.some((road) => isInsideRoad(road, x, z)), `route leaves the pavement between ${start.id} and ${end.id}`);
        }
      }
      for (const city of [h.sim.city, exchange]) {
        const lamps = findStreetLampPositions(city);
        expect(lamps.length > 30, 'the city should retain working street lighting');
        for (const lamp of lamps) {
          expect(!city.roads.some((road) => isInsideRoad(road, lamp.x, lamp.z, 0.55)), 'a generated street lamp overlaps a road');
        }
      }
      const lamps = findStreetLampPositions(exchange);
      expect(lamps.some((lamp) => Math.hypot(lamp.x - court.x, lamp.z - court.z) < 25), 'Alder Court should have curbside lighting');
      const apron = exchange.decks.find(({ id }) => id === 'exchange_print_loading')!;
      expect(lamps.every((lamp) =>
        Math.abs(lamp.x - apron.x) > apron.width / 2 + 0.55 || Math.abs(lamp.z - apron.z) > apron.depth / 2 + 0.55
      ), 'Union Press needs a clear loading apron');
      const obstructed = validateCitySpatialInvariants({
        ...exchange,
        props: [...exchange.props, {
          id: 'apron_test_lamp', kind: 'lamp', x: apron.x, z: apron.z, baseY: apron.topY,
          width: 0.4, depth: 0.4, height: 6.5, yaw: 0, color: 0, solid: false,
        }],
      });
      expect(obstructed.issues.some(({ code, entityId }) => code === 'LAMP_BLOCKS_ROAD' && entityId === 'apron_test_lamp'),
        'spatial validation should reject authored lamps on a loading apron');
    },
  },
  {
    name: 'north exchange: patrons can enter quick stops and leave through the stockroom',
    run: (h) => {
      const city = h.sim.city;
      const colliders = buildSolidColliders(city);
      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      const shops = city.sites.filter((site) => site.district === 'North Exchange' && site.tierHint === 'quick_stop');
      expect(shops.length === 4, 'North Exchange should have four walkable shops');
      for (const shop of shops) {
        const front = shop.nodes.front_entry;
        const rear = shop.nodes.back_entry;
        foot.yaw = front.yaw;
        foot.pos = { x: front.x, y: front.baseY, z: front.z + 1.5 };
        foot.vel = { x: 0, y: 0, z: 0 };
        let visited = false;
        for (let i = 0; i < 450 && foot.pos.z > rear.z - 1; i++) {
          stepAgentOnFoot(foot, input, city, colliders, 1 / 60);
          visited ||= foot.insideBuildingId === shop.id;
        }
        expect(visited && foot.pos.z <= rear.z - 1 && foot.insideBuildingId === null, `should walk through both doors of ${shop.id}`);
      }
    },
  },
  {
    name: 'driving (#135): take-off comes from ramp angle and speed; garage ramps keep cars planted; landings on the wheels',
    run: (h) => {
      const sim = h.sim;
      const city = sim.city;
      const car = sim.getLocalVehicle()!;
      const jump = (rampId: string, arch: keyof typeof VEHICLE_ARCHETYPES) => {
        const r = city.ramps.find(({ id }) => id === rampId)!;
        const spec = VEHICLE_ARCHETYPES[arch];
        car.archetype = arch;
        car.health = car.maxHealth = spec.maxHealth;
        car.disabled = false;
        const back = r.length / 2 + 30;
        car.pos = { x: r.x - r.dirX * back, y: r.baseY, z: r.z - r.dirZ * back };
        car.yaw = Math.atan2(r.dirX, r.dirZ);
        car.vel = { x: r.dirX * spec.maxSpeed, y: 0, z: r.dirZ * spec.maxSpeed };
        car.grounded = true;
        car.airTime = 0;
        let launched = false;
        let air = 0;
        for (let i = 0; i < 600; i++) {
          sim.step({ ...createEmptyPlayerInput(), throttle: launched ? 0 : 1 }, 1 / 60);
          launched ||= !car.grounded;
          if (launched && !car.grounded) air += 1 / 60;
          if (launched && car.grounded && air > 0.05) break;
        }
        return { surface: querySupportSurface(city, car.pos.x, car.pos.z, car.pos.y).surfaceId, air, z: car.pos.z, hp: car.health / car.maxHealth };
      };
      // Today's ~17 deg stunt ramps give a coupe at full speed some air, and it lands on its wheels unhurt.
      // Big jumps come from the steeper kickers #168 builds.
      const sky = jump('ramp_rooftop_sky', 'coupe');
      expect(sky.air > 0.3, `a coupe at full speed should catch some air off the sky ramp (${sky.air.toFixed(2)} s)`);
      expect(sky.hp === 1, 'a level landing should do no damage');
      // A garage ramp (~14 deg) keeps a car planted over its crest at a normal speed, and only throws it at a high one.
      const garage = city.ramps.find(({ category }) => category === 'garage')!;
      const crest = (speed: number) => {
        car.archetype = 'coupe';
        const back = garage.length / 2 + 2;
        car.pos = { x: garage.x - garage.dirX * back, y: garage.baseY, z: garage.z - garage.dirZ * back };
        car.yaw = Math.atan2(garage.dirX, garage.dirZ);
        car.vel = { x: garage.dirX * speed, y: 0, z: garage.dirZ * speed };
        car.grounded = true;
        let air = 0;
        for (let i = 0; i < 120; i++) {
          sim.step({ ...createEmptyPlayerInput(), throttle: speed > 25 ? 1 : 0.15 }, 1 / 60);
          if (!car.grounded) air += 1 / 60;
        }
        return air;
      };
      expect(crest(14) < 0.05, `at 50 km/h a car should stay planted over a garage ramp's crest (${crest(14).toFixed(2)} s airborne)`);
      expect(crest(32) > 0.1, 'at 115 km/h a car should catch some air off a garage ramp crest');
    },
  },
  {
    name: 'north exchange: streets and garage-to-rooftop route pass spatial checks',
    run: (h) => {
      const city = h.sim.city;
      const report = validateCitySpatialInvariants(city);
      expect(report.passed, report.issues.map((issue) => `${issue.entityId}: ${issue.message}`).join('\n'));
      const roof = city.sites.find(({ id }) => id === 'exchange_roof')!.nodes.terrace;
      expect(querySupportSurface(city, roof.x, roof.z, roof.baseY).surfaceId === 'exchange_roof', 'terrace needs driveable support');
      // a new career starts at home: in the sedan at starter bay 1, in the Outskirts (#176)
      const spawn = resolveCityPlacementVec3(city, 'starter_bay_1_parking');
      const preview = new GameSimulation('scenario-north-exchange', undefined, city);
      try {
        const spawned = preview.getLocalVehicle()?.pos;
        expect(spawned && Math.hypot(spawned.x - spawn.x, spawned.z - spawn.z) < 1, `a new career should start at starter bay 1 (${JSON.stringify(spawned)})`);
      } finally {
        preview.dispose();
      }

      const destination = resolveCityPlacementVec3(city, 'hideout');
      const garage = city.decks.find(({ id }) => id === 'exchange_garage_deck')!;
      const route = gpsRoute(city, { x: garage.x, y: garage.topY, z: garage.z }, destination, []);
      expect(route[0]?.z === roof.z && route[3]?.id === 'exchange_terrace_road', 'GPS should lead off the deck via the terrace descent');
      const car = h.sim.getLocalVehicle()!;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 0.4 };
      const ramp = city.ramps.find(({ id }) => id === 'exchange_garage_ramp')!;
      const drive = (yaw: number, done: () => boolean) => {
        car.yaw = yaw;
        car.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 600 && !done(); i++) stepVehiclePhysics(car, input, city, colliders, 1 / 60);
        expect(done(), `car stalled at ${JSON.stringify(car.pos)}`);
      };
      car.pos = { x: ramp.x, y: ramp.baseY, z: ramp.z + ramp.length / 2 + 4 };
      // at speed the car hops off the top of a ramp (real gravity, #135): check its height once it has touched down
      drive(Math.PI, () => car.pos.z <= roof.z && car.grounded);
      expect(Math.abs(car.pos.y - roof.baseY) < 0.1, 'car should climb from the street onto the garage deck');
      drive(Math.PI / 2, () => car.pos.x >= roof.x && car.grounded);
      expect(Math.abs(car.pos.y - roof.baseY) < 0.1, 'car should cross the connector onto the terrace');
      const descent = city.ramps.find(({ id }) => id === 'exchange_terrace_return')!;
      drive(0, () => car.pos.z > descent.z + descent.length / 2 + 1 && car.grounded);
      expect(car.pos.y < 0.15, 'car should return to street height');

      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      foot.pos = { x: ramp.x, y: ramp.baseY, z: ramp.z + ramp.length / 2 + 2 };
      const walk = (yaw: number, done: () => boolean) => {
        foot.yaw = yaw;
        foot.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 900 && !done(); i++) {
          stepAgentOnFoot(foot, { ...input, throttle: 1 }, city, colliders, 1 / 60);
        }
        expect(done(), `pedestrian stalled at ${JSON.stringify(foot.pos)}`);
      };
      walk(Math.PI, () => foot.pos.z <= roof.z);
      walk(Math.PI / 2, () => foot.pos.x >= roof.x);
      expect(Math.abs(foot.pos.y - roof.baseY) < 0.1, 'pedestrian should reach the terrace');
      walk(0, () => foot.pos.z > descent.z + descent.length / 2 + 1);
      expect(foot.pos.y < 0.15, 'pedestrian should return to street height');

      const jump = city.ramps.find(({ id }) => id === 'exchange_drop_ramp')!;
      car.pos = { x: jump.x, y: jump.baseY, z: jump.z + jump.length / 2 + 2 };
      let launched = false;
      drive(Math.PI, () => {
        launched ||= !car.grounded;
        return launched && car.grounded;
      });
      expect(car.pos.z < jump.z - jump.length / 2 && car.pos.y < 0.15, 'short jump should land on the lower recovery lane');
      const northStreet = city.roads.find(({ id }) => id === 'exchange_cross_2')!;
      drive(Math.PI, () => car.pos.z <= northStreet.z);
      expect(car.grounded && car.pos.y < 0.15, 'short jump recovery should lead back to the street');

    },
  },
  {
    name: 'north exchange: a live lockdown reroutes the pinned hideout across an open bridge',
    run: (h) => {
      const { sim } = h;
      const garage = sim.city.decks.find(({ id }) => id === 'exchange_garage_deck')!;
      const from = { x: garage.x, y: garage.topY, z: garage.z };
      const hideout = resolveCityPlacementVec3(sim.city, 'hideout');
      sim.setPinnedWaypoint({ ...hideout, label: 'Your Hideout' });
      const waypoint = sim.career.pinnedWaypoint!;
      const route = () => gpsRoute(sim.city, from, waypoint, sim.career.blockedBridgeIds);
      const preferred = route().find((node) => node.bridgeId)?.bridgeId;
      expect(preferred, 'the initial route from the garage should cross a bridge');

      const exits = sim.city.bridges.filter((bridge) => bridge.kind === 'city_exit');
      const alternate = exits.findIndex((bridge) => bridge.id !== preferred);
      sim.career.dayTimeSec = ((alternate - sim.career.day % exits.length + exits.length) % exits.length) * 35;
      sim.addHeat(3);

      expect(sim.career.blockedBridgeIds.includes(preferred), 'the live lockdown should close the preferred bridge');
      const detour = route();
      expect(detour.some((node) => node.bridgeId === exits[alternate].id), 'GPS should route over the open bridge');
      expect(detour.every((node) => !node.bridgeId || !sim.career.blockedBridgeIds.includes(node.bridgeId)), 'the detour should avoid all locked bridges');
      expect(detour[3]?.id === 'exchange_terrace_road', 'rerouting should keep the rooftop exit');
    },
  },
  {
    name: 'starter garages: every bay spawns, parks next to neighbors, and returns players to its own hideout',
    run: () => {
      const city = createNorthExchange();
      const starters = city.garageBays.filter(({ bayIndex }) => bayIndex < FIRST_UNIT_BAY);
      expect(starters.length === 8, 'preview should have eight personal starter bays');
      for (const bay of starters) {
        const sim = new GameSimulation(`scenario-starter-bay-${bay.bayIndex}`, undefined, city, undefined, bay.bayIndex);
        try {
          const car = sim.getLocalVehicle()!;
          const entry = resolveCityPlacementVec3(sim.city, 'hideout');
          const expectedBay = sim.city.placements.hideout.siteId;
          const garage = city.buildings.find(({ id }) => id === expectedBay)!;
          const highway = city.roadGraph.find(({ id }) => id === 'n_oc')!;
          expect(sim.career.bayIndex === bay.bayIndex && car.pos.x === bay.x && car.pos.z === bay.z, 'driver should spawn at the selected bay');
          expect(entry.x === bay.x && garage.interior?.role === 'hideout', 'the selected garage should have a walkable hideout');
          expect(gpsPlaces(sim.city).find(({ kind }) => kind === 'hideout')?.x === entry.x, 'GPS should pin the selected hideout');
          for (const neighbor of starters.filter((other) => Math.abs(other.bayIndex - bay.bayIndex) === 1)) {
            sim.vehicles.push({ ...car, id: `test_neighbor_${neighbor.bayIndex}`, driverId: null, ownerId: null,
              pos: { x: neighbor.x, y: car.pos.y, z: neighbor.z }, vel: { ...car.vel }, lastSafePos: { ...car.lastSafePos },
            });
          }
          const input = { ...createEmptyPlayerInput(), throttle: 0.5 };
          for (let tick = 0; tick < 360 && car.pos.z > highway.z; tick++) sim.step(input, 1 / 60);
          expect(car.pos.z <= highway.z && Math.abs(car.pos.x - bay.x) < 2, 'sedan should leave without hitting neighboring cars');

          car.yaw = 0;
          car.vel = { x: 0, y: 0, z: 0 };
          for (let tick = 0; tick < 480 && car.pos.z < garage.z; tick++) sim.step(input, 1 / 60);
          expect(car.pos.z >= garage.z && Math.abs(car.pos.x - bay.x) < 2, 'sedan should re-enter its garage');
          sim.step({ ...createEmptyPlayerInput(), enterExitVehicle: true }, 1 / 60);
          const local = sim.getLocalAgent();
          expect(local.vehicleId === null, 'driver should exit to test pedestrian return');
          sim.career.heat = 1;
          (sim as unknown as { triggerBusted(a: unknown): void }).triggerBusted(local);
          const returnPoint = resolveCityPlacementVec3(sim.city, 'hideout_agent_return');
          expect(local.pos.x === returnPoint.x && local.pos.z === returnPoint.z, 'on-foot return should land in the selected garage');
          sim.step(createEmptyPlayerInput(), 1 / 60);
          expect(local.insideBuildingId === expectedBay, 'return should be inside the selected hideout');
        } finally {
          sim.dispose();
        }
      }
    },
  },
  {
    name: 'hideout areas (#108): drive through each gate into every unit, pick a unit as home, and climb to the overwatch',
    run: (h) => {
      const city = h.sim.city;
      const colliders = buildSolidColliders(city);
      const car = h.sim.getLocalVehicle()!;
      const input = { ...createEmptyPlayerInput(), throttle: 0.45 };
      // drive straight at each point in turn until the car has passed it
      const driveThrough = (points: { x: number; z: number }[]) => {
        for (const p of points) {
          const [dx, dz] = [p.x - car.pos.x, p.z - car.pos.z];
          if (Math.hypot(dx, dz) < 0.5) continue;
          car.yaw = Math.atan2(dx, dz);
          car.vel = { x: 0, y: 0, z: 0 };
          let i = 0;
          for (; i < 900 && (p.x - car.pos.x) * dx + (p.z - car.pos.z) * dz > 0; i++) stepVehiclePhysics(car, input, city, colliders, 1 / 60);
          expect(i < 900, `car stalled at ${car.pos.x.toFixed(1)}, ${car.pos.z.toFixed(1)} short of ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`);
        }
      };
      const foot = h.sim.getLocalAgent();
      for (const area of HIDEOUT_AREAS) {
        const units = city.buildings.filter(({ id }) => id.startsWith(`${area.id}_unit_`));
        expect(units.length >= 3 && units.length <= 4 && units.every((u) => u.interior?.role === 'hideout'), `${area.id} should have three or four hideout units`);
        for (const unit of units) {
          const { front_entry: door, return_walkway: inside } = city.sites.find(({ id }) => id === unit.id)!.nodes;
          const [start, ...via] = door.approach!.via;
          car.pos = { x: start.x, y: 0, z: start.z };
          driveThrough([...via, door, inside]);
          const inUnit = Math.abs(car.pos.x - unit.x) < unit.width / 2 - 1 && Math.abs(car.pos.z - unit.z) < unit.depth / 2 - 1;
          expect(inUnit, `the car should end up inside ${unit.id} (at ${car.pos.x.toFixed(1)}, ${car.pos.z.toFixed(1)})`);
        }
        // the roof walk: up the stair to the parapet over the gate
        const watch = city.sites.find(({ id }) => id === area.id)!.nodes.overwatch;
        foot.vehicleId = null;
        const [first, ...steps] = watch.approach!.via;
        foot.pos = { x: first.x, y: 0, z: first.z };
        for (const p of [...steps, watch]) {
          for (let i = 0; i < 900 && Math.hypot(p.x - foot.pos.x, p.z - foot.pos.z) > 0.4; i++) {
            foot.yaw = Math.atan2(p.x - foot.pos.x, p.z - foot.pos.z);
            stepAgentOnFoot(foot, { ...createEmptyPlayerInput(), throttle: 1 }, city, colliders, 1 / 60);
          }
        }
        expect(Math.hypot(watch.x - foot.pos.x, watch.z - foot.pos.z) < 0.8 && Math.abs(foot.pos.y - watch.baseY) < 0.2,
          `${area.id}: the stair should lead to the overwatch on the roof (at ${foot.pos.x.toFixed(1)}, ${foot.pos.y.toFixed(1)}, ${foot.pos.z.toFixed(1)})`);
      }
      // every unit is its own home bay: picking one starts you there, with the GPS pin on it
      for (const bay of city.garageBays.filter(({ bayIndex }) => bayIndex >= FIRST_UNIT_BAY)) {
        const sim = new GameSimulation(`scenario-unit-bay-${bay.bayIndex}`, undefined, city, undefined, bay.bayIndex);
        try {
          const home = sim.city.placements.hideout.siteId;
          const spawned = sim.getLocalVehicle()!;
          expect(home.includes('_unit_') && spawned.pos.x === bay.x && spawned.pos.z === bay.z, `bay ${bay.bayIndex} should start at its unit (${home})`);
        } finally {
          sim.dispose();
        }
      }
    },
  },
  {
    name: 'old town: the pawn shop and quick stops have working front and stockroom doors',
    run: (h) => {
      const city = h.sim.city;
      const shops = city.sites.filter((site) => site.district === 'Old Town' && site.tierHint === 'quick_stop');
      expect(shops.length === 4, 'foundry street should have four walkable quick stops');
      expect(city.placements.pawn_shop.siteId === 'old_town_pawn', 'pawn placement should resolve to the Old Town shop');
      const colliders = buildSolidColliders(city);
      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      for (const shop of shops) {
        const front = shop.nodes.front_entry;
        const rear = shop.nodes.back_entry;
        foot.pos = { x: front.x, y: front.baseY, z: front.z + 1.5 };
        foot.vel = { x: 0, y: 0, z: 0 };
        foot.yaw = front.yaw;
        let entered = false;
        for (let tick = 0; tick < 480 && foot.pos.z > rear.z - 1; tick++) {
          stepAgentOnFoot(foot, input, city, colliders, 1 / 60);
          entered ||= foot.insideBuildingId === shop.id;
        }
        expect(entered && foot.pos.z <= rear.z - 1 && foot.insideBuildingId === null, `should be able to walk through ${shop.id}`);
      }
    },
  },
  {
    name: 'quick stops (#106): the financial core and Old Town have eight, and each counter is reachable from the front door',
    run: (h) => {
      const city = h.sim.city;
      const shops = city.sites.filter((site) => site.tierHint === 'quick_stop' && (site.district === 'North Exchange' || site.district === 'Old Town'));
      expect(shops.length === 8, `expected 8 Quick Stops in the financial core and Old Town, found ${shops.length}`);
      const colliders = buildSolidColliders(city);
      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      for (const shop of shops) {
        for (const node of ['front_entry', 'back_entry', 'counter', 'back_room']) expect(!!shop.nodes[node], `${shop.id} needs a ${node} node`);
        const front = shop.nodes.front_entry;
        const counter = shop.nodes.counter;
        foot.pos = { x: front.x, y: front.baseY, z: front.z + 1.5 };
        foot.vel = { x: 0, y: 0, z: 0 };
        // walk in through the front door, then across the shop floor to the counter
        const waypoints = [{ x: front.x, z: counter.z }, { x: counter.x, z: counter.z }];
        let reached = false;
        for (const wp of waypoints) {
          for (let tick = 0; tick < 480; tick++) {
            const dx = wp.x - foot.pos.x;
            const dz = wp.z - foot.pos.z;
            if (Math.hypot(dx, dz) < 0.4) break;
            foot.yaw = Math.atan2(dx, dz);
            stepAgentOnFoot(foot, { ...createEmptyPlayerInput(), throttle: 1 }, city, colliders, 1 / 60);
          }
        }
        reached = Math.hypot(counter.x - foot.pos.x, counter.z - foot.pos.z) < 0.8 && foot.insideBuildingId === shop.id;
        expect(reached, `should reach the counter of ${shop.id} (stopped at ${foot.pos.x.toFixed(1)}, ${foot.pos.z.toFixed(1)})`);
      }
    },
  },
  {
    name: 'old town: the Foundry route connects to the streets and its stunt drop has a drive-out',
    run: (h) => {
      const city = h.sim.city;
      const car = h.sim.getLocalVehicle()!;
      const ramp = (id: string) => city.ramps.find((candidate) => candidate.id === id)!;
      const entrance = ramp('old_town_garage_ramp');
      const descent = ramp('old_town_foundry_return');
      const jump = ramp('old_town_yard_drop');
      const foundry = city.sites.find(({ id }) => id === 'old_town_foundry')!;
      const approach = foundry.nodes.garage_approach;
      const roof = foundry.nodes.roof;
      const input = { ...createEmptyPlayerInput(), throttle: 0.4 };
      const colliders = buildSolidColliders(city);
      const drive = (yaw: number, done: () => boolean) => {
        car.yaw = yaw;
        car.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 900 && !done(); i++) stepVehiclePhysics(car, input, city, colliders, 1 / 60);
        expect(done(), `car stalled at ${JSON.stringify(car.pos)}`);
      };

      car.pos = { x: approach.x, y: approach.baseY, z: approach.z };
      drive(approach.yaw, () => car.pos.x <= roof.x);
      expect(Math.abs(car.pos.y - entrance.topY) < 0.1, 'car should cross onto the foundry roof');
      const hideout = resolveCityPlacementVec3(city, 'hideout');
      const roofRoute = gpsRoute(city, car.pos, hideout, []);
      expect(roofRoute[1]?.id === 'old_town_foundry_exit', 'roof GPS should join the road at the foundry descent');
      drive(0, () => car.pos.z >= descent.z + descent.length / 2 + 1);
      expect(car.pos.y < 0.15, 'car should descend onto Foundry Street');

      car.pos = { x: jump.x, y: jump.baseY, z: jump.z + jump.length / 2 + 2 };
      let airborne = false;
      drive(Math.PI, () => {
        airborne ||= !car.grounded;
        return airborne && car.grounded;
      });
      expect(car.pos.y < 0.15 && car.pos.z < jump.z - jump.length / 2, 'short jump should land in the lower yard');
      const recoveryRoad = city.roadGraph.find(({ id }) => id === 'old_town_recovery')!;
      drive(Math.PI, () => car.pos.z <= recoveryRoad.z);
      const gate = city.roadGraph.find(({ id }) => id === 'old_town_yard_gate')!;
      drive(Math.PI / 2, () => car.pos.x >= gate.x);
      expect(car.grounded && car.pos.y < 0.15, 'yard lane should reach Casting Street');

      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      foot.pos = { x: approach.x, y: approach.baseY, z: approach.z };
      const walk = (yaw: number, done: () => boolean) => {
        foot.yaw = yaw;
        foot.vel = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 1500 && !done(); i++) {
          stepAgentOnFoot(foot, { ...input, throttle: 1 }, city, colliders, 1 / 60);
        }
        expect(done(), `pedestrian stalled at ${JSON.stringify(foot.pos)}`);
      };
      walk(approach.yaw, () => foot.pos.x <= roof.x);
      expect(Math.abs(foot.pos.y - roof.baseY) < 0.1, 'pedestrians should reach the foundry roof');
      walk(0, () => foot.pos.z >= descent.z + descent.length / 2 + 1);
      expect(foot.pos.y < 0.15, 'pedestrians should reach Foundry Street');
    },
  },
  {
    name: 'south marsh: drive the dirt track from highway to highway',
    run: (h) => {
      const { city } = h.sim;
      const path = city.roadGraph.filter((node) => node.id.startsWith('marsh_'));
      const roads = city.roads.filter((road) => road.id.startsWith('marsh_track_'));
      expect(path.length === roads.length + 1 && roads.every((road) => road.surface === 'dirt'), 'each track leg should have a dirt road');
      const first = path[0];
      const last = path.at(-1)!;
      const highway = city.roads.find((road) => road.id === 'county_highway_extension')!;
      expect(isInsideRoad(highway, first.x, first.z) && isInsideRoad(highway, last.x, last.z), 'both ends should connect to the highway');

      const car = h.sim.getLocalVehicle()!;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 0.35 };
      car.pos = { x: first.x, y: 0, z: first.z };
      for (let index = 1; index < path.length; index++) {
        const start = path[index - 1];
        const end = path[index];
        expect(start.neighbors.includes(end.id) && end.neighbors.includes(start.id), 'track links should work in both directions');
        const length = Math.hypot(end.x - start.x, end.z - start.z);
        for (let sample = 0; sample <= Math.ceil(length); sample++) {
          const t = sample / Math.ceil(length);
          const x = start.x + (end.x - start.x) * t;
          const z = start.z + (end.z - start.z) * t;
          expect(!querySupportSurface(city, x, z, 0).isWater, `track dips underwater between ${start.id} and ${end.id}`);
          expect(roads.some((road) => isInsideRoad(road, x, z)) || isInsideRoad(highway, x, z), 'the route should stay on the authored road');
        }

        const dx = (end.x - start.x) / length;
        const dz = (end.z - start.z) / length;
        const reached = () => (end.x - car.pos.x) * dx + (end.z - car.pos.z) * dz < 0.12;
        car.yaw = Math.atan2(dx, dz);
        car.vel = { x: 0, y: 0, z: 0 };
        for (let tick = 0; tick < 1800 && !reached(); tick++) {
          stepVehiclePhysics(car, input, city, colliders, 1 / 60);
        }
        expect(reached() && Math.hypot(car.pos.x - end.x, car.pos.z - end.z) < 2, `car missed ${end.id} at ${JSON.stringify(car.pos)}`);
      }
      expect(isInsideRoad(highway, car.pos.x, car.pos.z), 'the car should finish back on pavement');
    },
  },
  {
    name: 'harbor bank: walk every entrance, use the teller, and reach the vault through the roof hatch',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_clearing_bank')!;
      const { front_entry: front, side_entry: side, back_entry: rear, vault } = site.nodes;
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      const walk = (yaw: number, reached: () => boolean, throttle = 1) => {
        local.yaw = yaw;
        local.vel = { x: 0, y: 0, z: 0 };
        for (let tick = 0; tick < 1500 && !reached(); tick++) stepAgentOnFoot(local, { ...input, throttle }, city, colliders, 1 / 60);
        expect(reached(), `pedestrian stalled at ${JSON.stringify(local.pos)}`);
      };

      local.pos = { x: front.x, y: front.baseY, z: front.z + 1.2 };
      walk(front.yaw, () => local.pos.z < front.z - 1.4);
      expect(local.insideBuildingId === site.id, 'front door should lead to the public lobby');
      walk(front.yaw, () => local.pos.z <= side.z);
      walk(-side.yaw, () => local.pos.x <= side.x - 1);
      expect(local.insideBuildingId === null, 'the west door should lead out of the bank');
      walk(side.yaw, () => local.pos.x >= front.x);
      walk(front.yaw, () => local.pos.z <= rear.z - 1);
      expect(local.insideBuildingId === null, 'the rear security door should lead out of the bank');
      walk(rear.yaw, () => local.pos.z >= vault.z - 0.1);
      expect(local.insideBuildingId === site.id, 'the rear door should lead back to the vault corridor');

      const counter = resolveCityPlacementVec3(city, 'bank_counter');
      local.pos = { ...counter };
      local.vel = { x: 0, y: 0, z: 0 };
      h.sim.career.cleanCash = 900;
      h.press('interact');
      expect(h.sim.career.bankCash === 900 && h.sim.career.cleanCash === 0, 'the new teller point should accept deposits');

      const lower = city.ramps.find(({ id }) => id === 'bank_stair_lower')!;
      const upper = city.ramps.find(({ id }) => id === 'bank_stair_upper')!;
      const roof = resolveCityPlacementVec3(city, 'bank_roof_entry');
      local.pos = { x: lower.x, y: lower.baseY, z: lower.z + lower.length / 2 + 1 };
      walk(Math.PI, () => local.pos.z <= lower.z - lower.length / 2 - 1);
      expect(Math.abs(local.pos.y - lower.topY) < 0.12, 'lower stair should reach the landing');
      walk(Math.PI / 2, () => local.pos.x >= upper.x);
      walk(0, () => local.pos.z >= upper.z + upper.length / 2 + 1);
      expect(Math.abs(local.pos.y - upper.topY) < 0.12, 'upper stair should reach the roof walkway');
      walk(-Math.PI / 2, () => local.pos.x <= site.nodes.roof_access.x);
      walk(Math.PI, () => local.pos.z <= roof.z);
      local.utilityBelt.drill = true;
      h.press('interact');
      expect(h.sim.activeHeist === null, 'the roof must not start a heist on the floor below');
      const hatchLanding = (level: number) => city.decks.find(({ id }) => id === `bank_hatch_landing_${level}`)!;
      const top = hatchLanding(1);
      const middle = hatchLanding(2);
      const bottom = hatchLanding(3);
      walk(Math.PI / 2, () => local.pos.x >= top.x, 0.4);
      const land = (topY: number) => {
        for (let tick = 0; tick < 180 && (Math.abs(local.pos.y - topY) > 0.1 || !local.grounded); tick++) {
          stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60);
        }
        expect(Math.abs(local.pos.y - topY) < 0.1 && local.grounded, `expected hatch landing at ${topY}`);
      };
      land(top.topY);
      walk(Math.PI, () => local.pos.z <= middle.z, 0.35);
      land(middle.topY);
      walk(0, () => local.pos.z >= bottom.z, 0.35);
      land(bottom.topY);
      walk(Math.PI, () => local.pos.z <= middle.z, 0.35);
      land(vault.baseY);
      expect(local.insideBuildingId === site.id, 'the hatch should lead into the security corridor');
      walk(-Math.PI / 2, () => local.pos.x <= vault.x);
      h.press('interact');
      expect((h.sim.activeHeist as { nodeId: string } | null)?.nodeId === 'heist_bank_vault', 'vault remains playable after entering from the roof');
      const heist = city.heistNodes.find(({ id }) => id === 'heist_bank_vault')!;
      h.wait(heist.durationSec + 0.2);
      expect(local.slots.some((slot) => h.sim.items.some((item) => item.id === slot && item.kind === 'vault_duffel')),
        'the existing vault should still award its duffel after the drill finishes');
    },
  },
  {
    name: 'jewelry exchange (#101, #150): front, side, service and roof entries all reach the strongroom; a heavy bag goes out to the getaway',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_jewelry_exchange')!;
      const shell = city.buildings.find(({ id }) => id === site.id)!;
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      // the building's own local metres (east +x, south +z), as authored in data/jewelryExchange.ts
      const L = (lx: number, lz: number) => ({ x: shell.x + lx, z: shell.z + lz });
      const place = (lx: number, lz: number, y = 0) => {
        local.pos = { ...L(lx, lz), y };
        local.vel = { x: 0, y: 0, z: 0 };
      };
      const walk = (label: string, path: [number, number][]) => {
        for (const [lx, lz] of path) {
          const to = L(lx, lz);
          let tick = 0;
          for (; tick < 1500 && Math.hypot(to.x - local.pos.x, to.z - local.pos.z) > 0.3; tick++) {
            local.yaw = Math.atan2(to.x - local.pos.x, to.z - local.pos.z);
            stepAgentOnFoot(local, input, city, colliders, 1 / 60);
          }
          expect(tick < 1500, `${label}: stalled at (${(local.pos.x - shell.x).toFixed(1)}, ${(local.pos.z - shell.z).toFixed(1)}, y ${local.pos.y.toFixed(2)}) heading for (${lx}, ${lz})`);
          local.vel = { x: 0, y: 0, z: 0 };
        }
        for (let tick = 0; tick < 120; tick++) stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60); // settle after any drop
      };
      const loot = site.nodes.vault;
      const atLoot = () => Math.hypot(local.pos.x - loot.x, local.pos.z - loot.z) < 0.5 && local.pos.y < 0.2;
      const keycardToVault: [number, number][] = [[-11.8, 0], [-11.8, -8.6], [9.2, -8.6], [9.2, -4.5], [9.2, 7.5]];

      // 1. Front door (loud): showroom, the keycard door behind the counter, the staff corridor, the strongroom
      place(-18, 0);
      walk('front', [[-12, 0]]);
      expect(local.insideBuildingId === site.id, 'the front door should lead into the showroom');
      walk('front', keycardToVault);
      expect(atLoot(), 'the front route should reach the strongroom loot');

      // 2. Service door (quiet): the alley, the staff corridor, the strongroom
      place(0, -16);
      walk('service', [[0, -12], [0, -9.2]]);
      expect(local.insideBuildingId === site.id, 'the alley door should lead into the staff corridor');
      walk('service', [[9.2, -8.6], [9.2, -4.5], [9.2, 7.5]]);
      expect(atLoot(), 'the service route should reach the strongroom loot');

      // 3. Roof (quiet): the fire escape, the hatch into the security room, then staff offices, the public
      //    gallery and balcony, the grand stair, and down through the showroom to the strongroom
      place(24, 12.5);
      walk('fire escape', [[16, 12.5], [16, 9.2], [16, -4.3], [16, -6], [17.9, -6], [17.9, -4.2], [17.9, 9.3], [17.2, 10], [7.2, 10], [7.2, -7.8]]);
      expect(Math.abs(local.pos.y - shell.height) < 0.15 && local.insideBuildingId === null, `the fire escape should reach the roof: y ${local.pos.y.toFixed(2)}`);
      walk('hatch', [[7.2, -9.5], [7.2, -10]]); // straight down the hatch ladder to the security office floor
      expect(Math.abs(local.pos.y - 4) < 0.15 && local.insideBuildingId === site.id, `the hatch should drop into the security room: y ${local.pos.y.toFixed(2)}`);
      walk('offices', [[7, -9], [-4.8, -9], [-4.8, -3.5], [-12.5, -3.5], [-12.5, 9.2], [-11.1, 9.2]]);
      expect(Math.abs(local.pos.y - 4) < 0.15, `the gallery and balcony are on the upper floor: y ${local.pos.y.toFixed(2)}`);
      walk('grand stair', [[1.2, 9.2], [3, 9.2], [3, 0]]);
      expect(local.pos.y < 0.15, `the grand stair should come down to the showroom: y ${local.pos.y.toFixed(2)}`);
      walk('roof route', keycardToVault);
      expect(atLoot(), 'the roof route should reach the strongroom loot');

      // 4. Side door (#150): the private door on the harbor face, by the foot of the grand stair, then the
      //    showroom and the keycard door to the strongroom
      place(2.9, 16);
      walk('side door', [[2.9, 12], [2.9, 9.2]]);
      expect(local.insideBuildingId === site.id, 'the side door should lead into the showroom');
      walk('side door', [[3, 0], ...keycardToVault]);
      expect(atLoot(), 'the side-door route should reach the strongroom loot');

      // 5. Carry-out: a heavy bag from the strongroom to the van spot in the alley
      const bagId = h.cheatGiveItem('vault_duffel');
      expect(bagId !== null, 'the bag should go into your hands');
      walk('carry-out', [[9.2, -4.5], [9.2, -8.6], [0, -8.6], [0, -12], [0, -16]]);
      const getaway = resolveCityPlacementVec3(city, 'jewelry_getaway');
      expect(local.slots.includes(bagId!) && Math.hypot(local.pos.x - getaway.x, local.pos.z - getaway.z) < 0.5,
        'the bag should reach the getaway spot still in your hands');
    },
  },
  {
    name: 'art gallery (#102, #150): front, harbor, service and roof entries all reach the vault; a heavy bag goes straight out to the van bay',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_art_gallery')!;
      const shell = city.buildings.find(({ id }) => id === site.id)!;
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      const L = (lx: number, lz: number) => ({ x: shell.x + lx, z: shell.z + lz });
      const place = (lx: number, lz: number, y = 0) => {
        local.pos = { ...L(lx, lz), y };
        local.vel = { x: 0, y: 0, z: 0 };
      };
      const walk = (label: string, path: [number, number][]) => {
        for (const [lx, lz] of path) {
          const to = L(lx, lz);
          let tick = 0;
          for (; tick < 1500 && Math.hypot(to.x - local.pos.x, to.z - local.pos.z) > 0.3; tick++) {
            local.yaw = Math.atan2(to.x - local.pos.x, to.z - local.pos.z);
            stepAgentOnFoot(local, input, city, colliders, 1 / 60);
          }
          expect(tick < 1500, `${label}: stalled at (${(local.pos.x - shell.x).toFixed(1)}, ${(local.pos.z - shell.z).toFixed(1)}, y ${local.pos.y.toFixed(2)}) heading for (${lx}, ${lz})`);
          local.vel = { x: 0, y: 0, z: 0 };
        }
        for (let tick = 0; tick < 120; tick++) stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60);
      };
      const loot = site.nodes.vault;
      const atLoot = () => Math.hypot(local.pos.x - loot.x, local.pos.z - loot.z) < 0.5 && local.pos.y < 0.2;
      const hallToVault: [number, number][] = [[3, -4.8], [7, -4.8], [14.2, -4.8], [14.2, 0], [9, 0], [8, 4.5]];

      // 1. Front door (loud): the hall, the keycard door into the workshop, the corridor, the vault
      place(0, -11);
      walk('front', [[0, -6]]);
      expect(local.insideBuildingId === site.id, 'the front door should lead into the exhibition hall');
      walk('front', hallToVault);
      expect(atLoot(), 'the front route should reach the vault');

      // 2. Service door (quiet): the yard, straight down the corridor to the vault door
      place(25, 0);
      walk('service', [[18, 0], [15, 0]]);
      expect(local.insideBuildingId === site.id, 'the service door should lead into the staff corridor');
      walk('service', [[9, 0], [8, 4.5]]);
      expect(atLoot(), 'the service route should reach the vault');

      // 3. Roof (quiet): the fire escape from the promenade, the hatch into the security office, the north
      //    balcony through the upstairs keycard door, the west balcony, the grand stair, the hall, the vault
      place(-20, -10);
      walk('fire escape', [[-20, -6.3], [-20, 6.3], [-20, 7.8], [-23.5, 7.8], [-23.5, 6.3], [-23.5, -6.3], [-22, -7], [-16, -7], [10, -2.6], [14.25, -2.6]]);
      expect(Math.abs(local.pos.y - shell.height) < 0.15 && local.insideBuildingId === null, `the fire escape should reach the roof: y ${local.pos.y.toFixed(2)}`);
      walk('hatch', [[14.25, -5.25], [14.25, -7]]);
      expect(Math.abs(local.pos.y - 4) < 0.15 && local.insideBuildingId === site.id, `the hatch should drop into the security office: y ${local.pos.y.toFixed(2)}`);
      walk('balconies', [[7, -6.5], [3, -6.5], [-15.5, -6.8], [-15.5, 6.4], [-14.3, 6.4]]);
      expect(Math.abs(local.pos.y - 4) < 0.15, `the balconies are on the upper floor: y ${local.pos.y.toFixed(2)}`);
      walk('grand stair', [[-1.9, 6.4], [2, 6.4], [2, -1]]);
      expect(local.pos.y < 0.15, `the grand stair should come down to the hall: y ${local.pos.y.toFixed(2)}`);
      walk('roof route', hallToVault);
      expect(atLoot(), 'the roof route should reach the vault');

      // 4. Harbor door (#150): the promenade, the harbor walk under the fire escape, in by the foot of the
      //    grand stair, then the hall and the keycard door to the vault
      place(-27, -1, 0.12);
      walk('harbor walk', [[-27, 11], [0, 11], [0, 9]]);
      walk('harbor door', [[0, 5], [2, -1]]);
      expect(local.insideBuildingId === site.id, 'the harbor door should lead into the exhibition hall');
      walk('harbor door', hallToVault);
      expect(atLoot(), 'the harbor-door route should reach the vault');

      // 5. Carry-out: a heavy bag out of the vault, straight down the corridor to the van bay
      const bagId = h.cheatGiveItem('vault_duffel');
      expect(bagId !== null, 'the bag should go into your hands');
      walk('carry-out', [[9, 0], [17.5, 0], [25, 0]]);
      const getaway = resolveCityPlacementVec3(city, 'gallery_getaway');
      expect(local.slots.includes(bagId!) && Math.hypot(local.pos.x - getaway.x, local.pos.z - getaway.z) < 0.5,
        'the bag should reach the van bay still in your hands');
    },
  },
  {
    name: 'armored-car depot (#104): front, side, dock and roof entries all reach the vault; a heavy bag goes out the dock to the yard',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_armored_depot')!;
      const shell = city.buildings.find(({ id }) => id === site.id)!;
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      // the building's own local metres (east +x, south +z), as authored in data/armoredDepot.ts
      const L = (lx: number, lz: number) => ({ x: shell.x + lx, z: shell.z + lz });
      const place = (lx: number, lz: number, y = 0) => {
        local.pos = { ...L(lx, lz), y };
        local.vel = { x: 0, y: 0, z: 0 };
      };
      const walk = (label: string, path: [number, number][]) => {
        for (const [lx, lz] of path) {
          const to = L(lx, lz);
          let tick = 0;
          for (; tick < 1500 && Math.hypot(to.x - local.pos.x, to.z - local.pos.z) > 0.3; tick++) {
            local.yaw = Math.atan2(to.x - local.pos.x, to.z - local.pos.z);
            stepAgentOnFoot(local, input, city, colliders, 1 / 60);
          }
          expect(tick < 1500, `${label}: stalled at (${(local.pos.x - shell.x).toFixed(1)}, ${(local.pos.z - shell.z).toFixed(1)}, y ${local.pos.y.toFixed(2)}) heading for (${lx}, ${lz})`);
          local.vel = { x: 0, y: 0, z: 0 };
        }
        for (let tick = 0; tick < 120; tick++) stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60);
      };
      const loot = site.nodes.vault;
      const atLoot = () => Math.hypot(local.pos.x - loot.x, local.pos.z - loot.z) < 0.5 && local.pos.y < 0.2;
      // across the truck bay, through the staff keycard door, along the corridor and through the blast door
      const bayToVault: [number, number][] = [[-5, -6], [-5, 0], [-12.8, 0], [-12.8, 7]];

      // 1. Front door (loud): the dispatch lobby, the keycard door at the counter's north end, the truck bay
      place(24, 0);
      walk('front', [[15, 0]]);
      expect(local.insideBuildingId === site.id, 'the front door should lead into the dispatch lobby');
      walk('front', [[15, -9.1], [10.5, -9.1], [10.5, -6], ...bayToVault]);
      expect(atLoot(), 'the front route should reach the vault');

      // 2. Side door (quiet): the west alley straight into the staff corridor
      place(-24, 0);
      walk('side', [[-16, 0]]);
      expect(local.insideBuildingId === site.id, 'the side door should lead into the staff corridor');
      walk('side', [[-12.8, 0], [-12.8, 7]]);
      expect(atLoot(), 'the side route should reach the vault');

      // 3. Loading dock (loud): through the yard gate, up to the roll-up door, across the bay
      place(0, 42);
      walk('dock', [[0, 34], [0, 16], [0, 9]]);
      expect(local.insideBuildingId === site.id, 'the loading dock should lead into the truck bay');
      walk('dock', [[0, 6], [-5, 6], ...bayToVault.slice(1)]);
      expect(atLoot(), 'the dock route should reach the vault');

      // 4. Roof (quiet): the north fire stair, the hatch into the security room, its keycard door, the bay stair down
      place(-15.5, -15);
      walk('fire stair', [[-12.1, -15], [0.1, -15], [1.5, -15], [1.5, -18.5], [0.1, -18.5], [-12.1, -18.5], [-13, -17], [-13, -10.5]]);
      expect(Math.abs(local.pos.y - shell.height) < 0.15 && local.insideBuildingId === null, `the fire stair should reach the roof: y ${local.pos.y.toFixed(2)}`);
      walk('roof', [[11, -10.5], [11, -5.5], [14, -5.5]]);
      walk('hatch', [[14, -7], [14, -8]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15 && local.insideBuildingId === site.id, `the hatch should drop into the security room: y ${local.pos.y.toFixed(2)}`);
      walk('upstairs', [[14, -5.2], [10.5, -5.2], [10.5, 10.3], [-6, 10.3], [-12, 0], [-6, 10.3], [10.5, 10.3], [10.5, -10.2], [9.6, -10.2]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15, `the catwalk and the crew floor are upstairs: y ${local.pos.y.toFixed(2)}`);
      walk('bay stair', [[-3.6, -10.2], [-5, -8]]);
      expect(local.pos.y < 0.15, `the bay stair should come down to the truck bay: y ${local.pos.y.toFixed(2)}`);
      walk('roof route', bayToVault);
      expect(atLoot(), 'the roof route should reach the vault');

      // 5. Carry-out: a heavy bag back along the corridor, across the bay and out the loading dock to the van spot
      const bagId = h.cheatGiveItem('vault_duffel');
      expect(bagId !== null, 'the bag should go into your hands');
      walk('carry-out', [[-12.8, 0], [-5, 0], [-5, 6], [0, 6], [0, 16], [0, 22]]);
      const getaway = resolveCityPlacementVec3(city, 'depot_getaway');
      expect(local.slots.includes(bagId!) && Math.hypot(local.pos.x - getaway.x, local.pos.z - getaway.z) < 0.5,
        'the bag should reach the van spot still in your hands');
    },
  },
  {
    name: 'casino (#103): front, side, service and roof entries all reach the vault; a heavy bag goes out to the van bay',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_pierlight_casino')!;
      const shell = city.buildings.find(({ id }) => id === site.id)!;
      expect(!city.buildings.some(({ id }) => id === 'tideline_ballroom'), 'the casino takes over the ballroom lot');
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      // the building's own local metres (east +x, south +z), as authored in data/casino.ts
      const L = (lx: number, lz: number) => ({ x: shell.x + lx, z: shell.z + lz });
      const place = (lx: number, lz: number, y = 0) => {
        local.pos = { ...L(lx, lz), y };
        local.vel = { x: 0, y: 0, z: 0 };
      };
      const walk = (label: string, path: [number, number][]) => {
        for (const [lx, lz] of path) {
          const to = L(lx, lz);
          let tick = 0;
          for (; tick < 1500 && Math.hypot(to.x - local.pos.x, to.z - local.pos.z) > 0.3; tick++) {
            local.yaw = Math.atan2(to.x - local.pos.x, to.z - local.pos.z);
            stepAgentOnFoot(local, input, city, colliders, 1 / 60);
          }
          expect(tick < 1500, `${label}: stalled at (${(local.pos.x - shell.x).toFixed(1)}, ${(local.pos.z - shell.z).toFixed(1)}, y ${local.pos.y.toFixed(2)}) heading for (${lx}, ${lz})`);
          local.vel = { x: 0, y: 0, z: 0 };
        }
        for (let tick = 0; tick < 120; tick++) stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60);
      };
      const loot = site.nodes.vault;
      const atLoot = () => Math.hypot(local.pos.x - loot.x, local.pos.z - loot.z) < 0.5 && local.pos.y < 0.2;
      // across the casino floor, through the cage's keycard door, the count room and the blast door
      const floorToVault: [number, number][] = [[-1, 0], [-1, -8.8], [-8, -8.8], [-8, -2.8], [-14.5, -2.8], [-14.5, 3], [-12, 5]];

      // 1. Front door (loud): Marina Way, the casino floor, the cage, the count room, the vault
      place(21, 0);
      walk('front', [[15, 0]]);
      expect(local.insideBuildingId === site.id, 'the front door should lead onto the casino floor');
      walk('front', floorToVault);
      expect(atLoot(), 'the front route should reach the vault');

      // 2. Side door (the hotel guests' entrance, south): onto the floor east of the grand stair
      place(14.6, 16);
      walk('side', [[14.6, 12], [14.6, 8]]);
      expect(local.insideBuildingId === site.id, 'the side door should lead onto the casino floor');
      walk('side', [[14.6, 0], ...floorToVault]);
      expect(atLoot(), 'the side route should reach the vault');

      // 3. Service door (quiet): the yard, straight through the count room to the blast door
      place(-14.5, -16);
      walk('service', [[-14.5, -12], [-14.5, -9]]);
      expect(local.insideBuildingId === site.id, 'the service door should lead into the count room');
      walk('service', [[-14.5, 3], [-12, 5]]);
      expect(atLoot(), 'the service route should reach the vault');

      // 4. Roof (quiet): the west fire stair, the hatch into the security hub, the keycard door onto the mezzanine,
      //    the west gallery and the grand stair down to the floor, then the cage route
      place(-20, -14);
      walk('fire stair', [[-20, -6.3], [-20, 6.3], [-20, 7.8], [-23.5, 7.8], [-23.5, 6.3], [-23.5, -6.3], [-22, -7], [-16, -7], [-9.75, -6.3]]);
      expect(Math.abs(local.pos.y - shell.height) < 0.15 && local.insideBuildingId === null, `the fire stair should reach the roof: y ${local.pos.y.toFixed(2)}`);
      walk('hatch', [[-9.75, -7.5], [-9.75, -8.25]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15 && local.insideBuildingId === site.id, `the hatch should drop into the security hub: y ${local.pos.y.toFixed(2)}`);
      walk('upstairs', [[-7.5, -9.5], [-4.25, -9.5], [-4.25, 9.2], [-2.6, 9.2]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15, `the mezzanine and the west gallery are upstairs: y ${local.pos.y.toFixed(2)}`);
      walk('grand stair', [[9.8, 9.2], [14.2, 9.2], [14.2, 0]]);
      expect(local.pos.y < 0.15, `the grand stair should come down to the floor: y ${local.pos.y.toFixed(2)}`);
      walk('roof route', floorToVault);
      expect(atLoot(), 'the roof route should reach the vault');

      // 5. Carry-out: a heavy bag through the blast door and the count room, out to the van bay in the yard
      const bagId = h.cheatGiveItem('vault_duffel');
      expect(bagId !== null, 'the bag should go into your hands');
      walk('carry-out', [[-14.5, 3], [-14.5, -9], [-14.5, -12], [-14.5, -18], [-6, -18]]);
      const getaway = resolveCityPlacementVec3(city, 'casino_getaway');
      expect(local.slots.includes(bagId!) && Math.hypot(local.pos.x - getaway.x, local.pos.z - getaway.z) < 0.5,
        'the bag should reach the van bay still in your hands');
    },
  },
  {
    name: 'evidence lockup (#105): front, side, back and roof entries all reach the evidence cage; a heavy bag goes out to the sally port',
    run: (h) => {
      const city = h.sim.city;
      const site = city.sites.find(({ id }) => id === 'bldg_evidence_lockup')!;
      const shell = city.buildings.find(({ id }) => id === site.id)!;
      const local = h.sim.getLocalAgent();
      const car = h.sim.getLocalVehicle()!;
      car.driverId = null;
      local.vehicleId = null;
      const colliders = buildSolidColliders(city);
      const input = { ...createEmptyPlayerInput(), throttle: 1 };
      // the building's own local metres (east +x, south +z), as authored in data/evidenceLockup.ts
      const L = (lx: number, lz: number) => ({ x: shell.x + lx, z: shell.z + lz });
      const place = (lx: number, lz: number, y = 0) => {
        local.pos = { ...L(lx, lz), y };
        local.vel = { x: 0, y: 0, z: 0 };
      };
      const walk = (label: string, path: [number, number][]) => {
        for (const [lx, lz] of path) {
          const to = L(lx, lz);
          let tick = 0;
          for (; tick < 1500 && Math.hypot(to.x - local.pos.x, to.z - local.pos.z) > 0.3; tick++) {
            local.yaw = Math.atan2(to.x - local.pos.x, to.z - local.pos.z);
            stepAgentOnFoot(local, input, city, colliders, 1 / 60);
          }
          expect(tick < 1500, `${label}: stalled at (${(local.pos.x - shell.x).toFixed(1)}, ${(local.pos.z - shell.z).toFixed(1)}, y ${local.pos.y.toFixed(2)}) heading for (${lx}, ${lz})`);
          local.vel = { x: 0, y: 0, z: 0 };
        }
        for (let tick = 0; tick < 120; tick++) stepAgentOnFoot(local, createEmptyPlayerInput(), city, colliders, 1 / 60);
      };
      const loot = site.nodes.vault;
      const atLoot = () => Math.hypot(local.pos.x - loot.x, local.pos.z - loot.z) < 0.5 && local.pos.y < 0.2;
      // across the squad room and through the evidence cage's door
      const squadToCage: [number, number][] = [[-3, -7.8], [-8, -7.8], [-11.5, -6.8]];

      // 1. Front door (loud): the public lobby, the keycard gate beside the front desk, the squad room
      place(0, 17);
      walk('front', [[0, 11]]);
      expect(local.insideBuildingId === site.id, 'the front door should lead into the lobby');
      walk('front', [[4.8, 9], [4.8, 1], [-3, 1], ...squadToCage]);
      expect(atLoot(), 'the front route should reach the evidence cage');

      // 2. Side door (quiet): the alley, the records office, the squad room
      place(-22, 0);
      walk('side', [[-14, 0]]);
      expect(local.insideBuildingId === site.id, 'the side door should lead into the records office');
      walk('side', [[-5, 0], [-3, 0], ...squadToCage]);
      expect(atLoot(), 'the side route should reach the evidence cage');

      // 3. Back door: the alley, the sally port's gate, the back door straight into the squad room
      place(-26, -28);
      walk('back', [[-22, -28], [-17, -28], [0, -20], [0, -15], [0, -11]]);
      expect(local.insideBuildingId === site.id, 'the back door should lead into the squad room');
      walk('back', [[-3, -9], ...squadToCage]);
      expect(atLoot(), 'the back route should reach the evidence cage');

      // 4. Roof (quiet): the east fire stair, the hatch into the security room, the locker room, the walkway and the
      //    squad-room stair down, then the cage
      place(26, -10);
      walk('fire stair', [[19, -10], [19, -6.3], [19, 6.3], [19, 7.8], [22.5, 7.8], [22.5, 6.3], [22.5, -6.3], [21, -7], [15, -7], [14, -9.2], [-11, -9.2]]);
      expect(Math.abs(local.pos.y - shell.height) < 0.15 && local.insideBuildingId === null, `the fire stair should reach the roof: y ${local.pos.y.toFixed(2)}`);
      walk('hatch', [[-11, -8], [-11, -7]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15 && local.insideBuildingId === site.id, `the hatch should drop into the security room: y ${local.pos.y.toFixed(2)}`);
      walk('upstairs', [[-9, -4], [-9, 3], [-9, -4], [-9, -11.6], [-5, -11.6], [14.2, -11.6], [14.2, -10.7]]);
      expect(Math.abs(local.pos.y - 4.5) < 0.15, `the locker room and the walkway are upstairs: y ${local.pos.y.toFixed(2)}`);
      walk('stair', [[14.2, 1.6], [10, 3.5]]);
      expect(local.pos.y < 0.15, `the stair should come down to the squad room: y ${local.pos.y.toFixed(2)}`);
      walk('roof route', [[4.8, 1], [-3, 1], ...squadToCage]);
      expect(atLoot(), 'the roof route should reach the evidence cage');

      // 5. Carry-out: a heavy bag back across the squad room, out the back door to the van in the sally port
      const bagId = h.cheatGiveItem('vault_duffel');
      expect(bagId !== null, 'the bag should go into your hands');
      walk('carry-out', [[-8, -7.8], [-3, -7.8], [-3, -9], [0, -11], [0, -15], [0, -20], [-8, -26]]);
      const getaway = resolveCityPlacementVec3(city, 'lockup_getaway');
      expect(local.slots.includes(bagId!) && Math.hypot(local.pos.x - getaway.x, local.pos.z - getaway.z) < 0.5,
        'the bag should reach the van in the sally port still in your hands');
    },
  },
  {
    name: 'cash-out sites: the van has clear parking and the port has a clear patrol lane',
    run: (h) => {
      const city = h.sim.city;
      const lamps = findStreetLampPositions(city);
      for (const id of ['foundry', 'exchange', 'tideline']) {
        const feature = `fence_van_stop_${id}`;
        const position = resolveCityPlacementVec3(city, feature);
        const apron = city.decks.find((deck) => deck.id === `fence_van_${id}_apron`)!;
        expect(apron.vehicleApron && position.x === apron.x && position.z === apron.z, `parking should resolve to the ${id} apron`);
        const support = querySupportSurface(city, position.x, position.z, position.y);
        expect(support.surfaceId === apron.id, `${id} parking should have solid support, got ${support.surfaceId}`);
        expect(lamps.every((lamp) =>
          Math.abs(lamp.x - apron.x) > apron.width / 2 + 0.55 || Math.abs(lamp.z - apron.z) > apron.depth / 2 + 0.55
        ), 'lamps should remain clear of the van apron');
      }
      const berth = city.sites.find(({ id }) => id === 'port_buyer_berth')!;
      for (const key of ['guard_post', 'searchlight_mount']) {
        const node = berth.nodes[key];
        expect(querySupportSurface(city, node.x, node.z, node.baseY).surfaceId === berth.id, `${key} should sit on the berth`);
      }
      const { patrol_west: west, patrol_east: east } = berth.nodes;
      for (let x = west.x; x <= east.x; x++) {
        expect(querySupportSurface(city, x, west.z, west.baseY).isWater, 'the patrol lane should stay in open water');
      }
    },
  },
  {
    name: 'expanded harbor: the lighthouse causeway stays dry and shore recovery stays on that island',
    run: (h) => {
      const city = h.sim.city;
      const shore = city.roadGraph.find((node) => node.id === 'lighthouse_shore')!;
      const island = city.roadGraph.find((node) => node.id === 'lighthouse_strip_junction')!;
      const route = gpsRoute(city, { ...shore, y: 0 }, island, []);
      expect(route.length === 2 && route[1].id === island.id, 'GPS should connect the causeway to the island');
      for (let x = shore.x; x <= island.x; x++) {
        expect(!querySupportSurface(city, x, shore.z, 0).isWater, 'the causeway should have continuous support');
      }
      expect(city.landingStrips?.length === 4, 'expect the public airstrip and three island strips');
      const dry = { ...island, y: 0 };
      const car = h.sim.getLocalVehicle()!;
      car.lastSafePos = dry;
      car.lastSafeYaw = Math.PI;
      const strip = city.landingStrips.find((item) => item.id === 'lighthouse_strip')!;
      car.pos = { x: strip.x, y: city.waterY, z: strip.z + strip.depth };
      expect(querySupportSurface(city, car.pos.x, car.pos.z, car.pos.y).isWater, 'fixture should be offshore');
      stepVehiclePhysics(car, createEmptyPlayerInput(), city, buildSolidColliders(city), 1 / 60);
      expect(car.pos.x === dry.x && car.pos.z === dry.z && car.yaw === Math.PI, 'a splash should recover to the last safe point on the island');
    },
  },
  {
    name: 'expanded harbor: drive the port catwalk and descend to the yard',
    run: (h) => {
      const city = h.sim.city;
      const car = h.sim.getLocalVehicle()!;
      const entrance = city.ramps.find((ramp) => ramp.id === 'port_crane_entry')!;
      const exit = city.ramps.find((ramp) => ramp.id === 'port_crane_return')!;
      const input = { ...createEmptyPlayerInput(), throttle: 0.4 };
      const colliders = buildSolidColliders(city);
      car.pos = { x: entrance.x - entrance.length / 2 - 3, y: entrance.baseY, z: entrance.z };
      car.yaw = Math.PI / 2;
      for (let i = 0; i < 900 && car.pos.x < (entrance.x + exit.x) / 2; i++) {
        stepVehiclePhysics(car, input, city, colliders, 1 / 60);
      }
      expect(Math.abs(car.pos.y - entrance.topY) < 0.1, 'car should reach the elevated catwalk');
      for (let i = 0; i < 900 && car.pos.x < exit.x + exit.length / 2 + 1; i++) {
        stepVehiclePhysics(car, input, city, colliders, 1 / 60);
      }
      expect(car.pos.x >= exit.x + exit.length / 2 + 1 && car.pos.y < 0.15, 'car should return to the yard');
    },
  },
  {
    name: 'terrain: support follows both mesh triangles and treats water separately',
    run: () => {
      const terrain = { minX: 0, minZ: 0, cellSize: 4, columns: 2, rows: 2, heights: [0, 4, 4, 0] };
      const city = { ...HARBOR_CITY, terrain, waterY: 0.5, bridges: [], decks: [], ramps: [], buildings: [] };
      const lower = querySupportSurface(city, 1, 1, 5);
      const upper = querySupportSurface(city, 3, 3, 5);
      expect(lower.y === 2 && lower.normal.x < 0 && lower.normal.z < 0, 'first triangle supports at its own slope');
      expect(upper.y === 2 && upper.normal.x > 0 && upper.normal.z > 0, 'second triangle supports at its own slope');
      expect(querySupportSurface(city, 0, 0, 5).isWater, 'submerged terrain should return water');
      expect(querySupportSurface(city, 5, 5, 5).isWater, 'outside the heightfield should return water');
      const invalid = validateCitySpatialInvariants({ ...city, terrain: { ...terrain, heights: [0] } });
      expect(invalid.issues.some((issue) => issue.code === 'INVALID_HEIGHTFIELD'), 'incomplete heightfield should fail spatial verification');
    },
  },
  {
    name: 'gps: cursor zoom keeps the same world point after panning and zooming back out',
    run: () => {
      const center = { x: 0, z: 0 };
      const offset = { x: 240, z: -135 }; // synthetic fixture: screen pixels relative to the map center
      const first = gpsZoomCenter(center, offset, 0.5, 1);
      expect(first.x === 240 && first.z === -135, 'first zoom should stay under the cursor');
      const panned = { x: first.x + 73, z: first.z - 52 };
      const zoomedIn = gpsZoomCenter(panned, offset, 1, 2);
      const zoomedOut = gpsZoomCenter(zoomedIn, offset, 2, 1);
      expect(zoomedOut.x === panned.x && zoomedOut.z === panned.z, 'zooming back out should preserve the panned view');
    },
  },
  {
    name: 'gps: a zoomed-in click between intersections pins the visible road',
    run: (h) => {
      const city = h.sim.city;
      const causeway = city.roads.find(({ id }) => id === 'lighthouse_causeway')!;
      const places = gpsPlaces(city);
      const pin = pickGpsPin(city, places, causeway.x, causeway.z, 5, 9);
      expect(pin?.x === causeway.x && pin.z === causeway.z, 'clicking the middle of the causeway should pin that exact point');
      expect(pickGpsPin(city, places, causeway.x, causeway.z + causeway.depth, 5, 9) === null,
        'clicking nearby open water should leave the pin alone');
    },
  },
  {
    name: 'gps: the route follows the roads to the pin and detours around a barricaded bridge',
    run: (h) => {
      const city = h.sim.city;
      const places = gpsPlaces(city);
      const bank = places.find((p) => p.kind === 'heist' && p.label.includes('Bank'));
      expect(bank, `bank vault missing from the GPS places: ${places.map((p) => p.label)}`);
      expect(places.some((p) => p.kind === 'hideout'), 'your hideout should be on the map');
      const from = resolveCityPlacementVec3(city, 'hideout');
      const linked = (route: { id: string; neighbors: string[] }[]) => route.every((n, i) => i === 0 || route[i - 1].neighbors.includes(n.id));

      const route = gpsRoute(city, from, bank, []);
      expect(route.length > 1 && linked(route), `route should be a chain of connected road nodes: ${route.map((n) => n.id)}`);
      const end = route.at(-1)!;
      const bankRoad = findNearestRoadNode(city, { x: bank.x, y: 0, z: bank.z });
      expect(end.id === bankRoad.id, `route should end at the bank's road node ${bankRoad.id}, ends at ${end.id}`);
      // the last leg runs along the road beside the bank, not across a block
      const curb = gpsCurbPoint(city, bank);
      expect(city.roads.some((r) => Math.abs(curb.x - r.x) <= r.width / 2 && Math.abs(curb.z - r.z) <= r.depth / 2), `curb point ${JSON.stringify(curb)} should be on a road`);
      const crossed = route.find((n) => n.bridgeId)?.bridgeId;
      expect(crossed, 'hideout to bank should cross the canal on a bridge');

      // the bridge it took is barricaded: the route goes round by another bridge
      const detour = gpsRoute(city, from, bank, [crossed]);
      expect(detour.length > 1 && linked(detour) && !detour.some((n) => n.bridgeId === crossed), `detour should avoid ${crossed}: ${detour.map((n) => n.id)}`);
      // every bridge closed: no route at all, rather than a line through the canal
      expect(gpsRoute(city, from, bank, city.bridges.map((b) => b.id)).length === 0, 'no bridge open should mean no route');

      // clicks: near a named place pins it by name; near only a road pins the road; open water pins nothing
      expect(pickGpsPin(city, places, bank.x + 3, bank.z - 2, 14, 24)?.label === bank.label, 'a click beside the bank should pin the bank by name');
      const quiet = city.roadGraph.find((n) => places.every((p) => Math.hypot(p.x - n.x, p.z - n.z) > 40))!;
      const roadPin = pickGpsPin(city, places, quiet.x + 2, quiet.z, 14, 24);
      expect(roadPin?.label.startsWith('GPS PIN') && roadPin.x === quiet.x, `a click by a road should pin that road: ${JSON.stringify(roadPin)}`);
      expect(pickGpsPin(city, places, city.worldHalfX + 300, 0, 14, 24) === null, 'a click off the map should pin nothing');
    },
  },
  {
    name: 'placements: spatial validation rejects blocked and disconnected entries',
    run: (h) => {
      const city = h.sim.city;
      const blocked = validateCitySpatialInvariants({
        ...city,
        props: [...city.props, {
          id: 'fence_approach_obstruction', kind: 'crate', width: 2, depth: 2, height: 2, color: 0, solid: true,
          ...city.sites.find((site) => site.id === city.placements.fence.siteId)!.nodes.front_entry,
        }],
      });
      expect(blocked.issues.some(({ code }) => code === 'SITE_ENTRY_BLOCKED'), 'should reject a crate in the entrance');
      const disconnected = validateCitySpatialInvariants({
        ...city,
        roadGraph: city.roadGraph.map((node) => ({ ...node, neighbors: [] })),
      });
      expect(disconnected.issues.some(({ code }) => code === 'SITE_ENTRY_UNREACHABLE'), 'should reject a disconnected entrance');
    },
  },
  {
    name: 'placements: spatial validation rejects missing Sites and nodes',
    run: (h) => {
      const city = h.sim.city;
      const report = validateCitySpatialInvariants({
        ...city,
        placements: {
          ...city.placements,
          fence: { ...city.placements.fence, nodeId: 'missing_node' },
          spawn_police_1: { ...city.placements.spawn_police_1, siteId: 'missing_site' },
        },
      });
      expect(!report.passed, 'invalid placements should fail spatial validation');
      const invalidFeatures = report.issues.filter((issue) => issue.code === 'INVALID_PLACEMENT').map((issue) => issue.entityId);
      expect(invalidFeatures.includes('fence') && invalidFeatures.includes('spawn_police_1'), 'report should identify both invalid placements');
    },
  },
  {
    name: 'placements: the simulation resolves features against the running map',
    run: () => {
      const base = HARBOR_CITY;
      const source = base.sites.find((site) => site.id === base.placements.litter_waterfront.siteId)!.nodes.pickup;
      const moved = { ...source, x: source.x + 3, z: source.z - 2 };
      const city = {
        ...base,
        sites: [...base.sites, { id: 'scenario_litter_site', district: 'Scenario', tierHint: 'exterior' as const, nodes: { pickup: moved } }],
        placements: { ...base.placements, litter_waterfront: { siteId: 'scenario_litter_site', nodeId: 'pickup' } },
      };
      const sim = new GameSimulation('scenario-running-map', undefined, city);
      const bags = sim.items.filter((item) => item.kind === 'garbage_bag');
      const at = (p: { x: number; z: number }) => bags.some((bag) => Math.hypot(bag.pos.x - p.x, bag.pos.z - p.z) < 0.01);
      expect(at(moved), 'litter should spawn at the running map\'s placement');
      expect(!at(source), 'litter should not fall back to the default Site');
    },
  },
  {
    name: 'boot: fresh career, spatial OK, starter kit',
    run: (h) => {
      expect(h.sim.spatialReport.passed, 'spatial validation failed at boot');
      const o = h.observe();
      expect(o.player.mode === 'driving' && o.vehicle?.id === 'spawn_player_sedan', 'should start in the crew sedan');
      expect(o.wallet.dirty === 5000 && o.wallet.clean === 4500, `unexpected starting wallet ${JSON.stringify(o.wallet)}`);
      expect(o.player.hands[0].includes('Sidearm') && o.player.hands.slice(1).every((s) => s === 'empty'), `starter hands ${o.player.hands}`);
      expect(o.player.zone === 'outskirts' && o.heat === 0, 'should start safe in the Outskirts');
      const owned = h.sim.vehicles.filter((v) => v.isPersonalOwned && v.archetype !== 'truck').map((v) => v.archetype);
      expect(owned.length === 1 && owned[0] === 'sedan', `should start with only the sedan, got ${owned}`);
      const id = h.cheatGiveVehicle('van');
      expect(h.sim.vehicles.some((v) => v.id === id && v.archetype === 'van'), 'cheatGiveVehicle did not add a van');
      h.sim.hideoutToggleSmuggling();
      expect(!h.sim.career.aiFleetSmuggling, 'smuggling must stay disabled');
      expect(/^\d\d:\d\d$/.test(h.observe().wallet.clock), 'observe should expose the in-game clock');
    },
  },
  {
    name: 'recycling: grab bag, scoop litter, cash in for clean cash',
    run: (h) => {
      arrived(h, 'recycling');
      h.press('enter_exit');
      h.press('interact'); // free garbage bag
      let o = h.observe();
      const bagSlot = o.player.hands.findIndex((s) => s.includes('Scrap Bag'));
      expect(bagSlot >= 0, `no garbage bag in hands: ${o.player.hands}`);
      h.press(`slot_${bagSlot + 1}` as 'slot_1'); // free bag lands in an empty slot — make it the active hand
      const litter = h.sim.items.find((i) => i.kind === 'garbage_bag' && !i.consumed && !i.holderId && (i.trashCount ?? 0) > 0 && i.pos.z > 100);
      expect(litter, 'no outskirts litter bag found');
      arrived(h, litter.id, { radius: 2 });
      h.press('interact');
      o = h.observe();
      expect(o.events.some((e) => e.includes('Collected city litter')), `scoop failed: ${o.events}`);
      arrived(h, 'recycling');
      const before = h.sim.career.cleanCash;
      h.press('interact');
      expect(h.sim.career.cleanCash === before + 600, `expected +$600 clean, got ${h.sim.career.cleanCash - before}`);
    },
  },
  {
    name: 'freight: van + trunk loading, drive the pallet to the docks, get paid',
    run: (h) => checkFreightDelivery(h, 'van'),
  },
  {
    name: 'north exchange: box truck hauls a pallet from the freight depot to the docks',
    run: (h) => checkFreightDelivery(h, 'truck'),
  },
  {
    name: 'freight (#72): park short of the dock and walk over: hint when too far, unload when the van is in reach',
    run: (h) => {
      h.press('enter_exit');
      const vanId = h.cheatGiveVehicle('van');
      arrived(h, vanId, { radius: 3 });
      h.press('enter_exit');
      h.menu('accept_freight');
      arrived(h, 'job', { fast: true }); // drive to pickup
      h.press('enter_exit');
      const pallet = nearestItem(h.observe(), 'freight_pallet');
      expect(pallet, 'pallet not spawned at pickup');
      arrived(h, pallet.id, { radius: 2 });
      h.press('interact');
      arrived(h, `rear:${vanId}`, { radius: 1.2 });
      h.press('interact'); // opens the trunk
      h.press('interact'); // loads the held pallet
      arrived(h, vanId, { radius: 2.5 });
      h.press('enter_exit');
      h.wait(0.2);
      expect(h.observe().job?.pickedUp, `pallet not registered as picked up: ${h.observe().events}`);
      const job = h.sim.career.activeFreightJob!;
      const dropoff = h.sim.city.freightNodes.find((n) => n.id === job.dropoffNodeId)!;
      const van = () => h.sim.vehicles.find((v) => v.id === vanId)!;
      const before = h.sim.career.cleanCash;

      // 1. parked well away: walking into the ring explains what to do, and pays nothing
      arrived(h, 'job', { fast: true, timeoutSec: 240, radius: dropoff.radius + 25 });
      h.wait(2); // come to a stop
      h.press('enter_exit');
      arrived(h, 'job', { radius: 1 });
      const prompt = h.observe().prompt ?? '';
      expect(prompt.includes('still in your van'), `expected the left-in-van hint at the drop-off: ${prompt}`);
      expect(h.sim.career.cleanCash === before && van().trunkSlots.length === 1, 'nothing should unload with the van that far away');

      // 2. parked just short of the ring: walking in unloads the van and pays out
      arrived(h, vanId, { radius: 2.5 });
      h.press('enter_exit');
      arrived(h, 'job', { fast: true, timeoutSec: 120, radius: dropoff.radius + 5 });
      h.wait(2);
      expect(Math.hypot(van().pos.x - dropoff.x, van().pos.z - dropoff.z) > dropoff.radius + 2.5, 'the van should be parked outside the ring');
      h.press('enter_exit');
      // 3. someone else's van never unloads into your payout
      const me = h.sim.getLocalAgent().id;
      van().ownerId = 'crew_someone_else';
      arrived(h, 'job', { radius: 1 });
      h.wait(3);
      expect(h.sim.career.cleanCash === before && van().trunkSlots.length === 1, "someone else's parked van must not unload into your payout");
      van().ownerId = me; // your own van again: now it unloads
      h.wait(3);
      expect(van().trunkOpen && van().trunkSlots.length === 0, 'the parked van should open its doors and unload');
      expect(h.sim.career.cleanCash > before, 'no freight payout from the parked van');
      expect(h.sim.career.activeFreightJob === null, 'job should be complete');
    },
  },
  {
    name: 'render: static batching never merges materials that only differ after dark',
    run: () => {
      // three materials identical by day: two glow to different strengths at night, one never glows
      const look = () => new THREE.MeshStandardMaterial({ color: 0x8899aa, emissive: 0xffffff, flatShading: true });
      const windows = glowsAtNight(look(), 'emissiveIntensity', 0, 1.25);
      const brighter = glowsAtNight(look(), 'emissiveIntensity', 0, 2);
      const unlit = look();
      unlit.emissiveIntensity = 0;
      const root = new THREE.Group();
      for (const [i, mat] of [windows, windows, brighter, brighter, unlit, unlit].entries()) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
        mesh.position.set(i * 2, 0, 0); // synthetic fixture: all in one batching cell
        root.add(mesh);
      }
      const stats = batchStaticMeshes(root, []);
      const batches = root.children.filter((o) => o.name === 'static-batch') as THREE.Mesh[];
      expect(stats.batches === 3 && batches.length === 3, `expected 3 batches (one per night look), got ${stats.batches}`);
      const used = new Set(batches.map((b) => b.material));
      expect(used.has(windows) && used.has(brighter) && used.has(unlit), 'each batch should keep its own glow material');
    },
  },
  {
    name: 'hideout services: refill, repair and ram bumper only charge for real work on your own vehicle',
    run: (h) => {
      const cash = () => h.sim.career.cleanCash + h.sim.career.dirtyCash;
      const lastEvent = () => h.observe().events.at(-1) ?? '';
      const sedan = h.sim.getLocalVehicle()!;
      const pistol = h.sim.items.find((i) => i.kind === 'sidearm' && i.holderId === h.sim.getLocalAgent().id)!;

      // Pistol refill: a full magazine costs nothing; a partly empty one costs $350
      let before = cash();
      h.menu('buy_sidearm');
      expect(cash() === before && lastEvent().includes('already full'), `full magazine refill: charged $${before - cash()}, "${lastEvent()}"`);
      pistol.ammo = 5;
      h.menu('buy_sidearm');
      expect(cash() === before - 350 && pistol.ammo === 12, `refill should cost $350 and fill to 12, charged $${before - cash()}, ammo ${pistol.ammo}`);

      // Repair & Respray: free refusal at full health; otherwise the price follows the damage (min $50, $800 for a wreck)
      before = cash();
      h.menu('repair_respray');
      expect(cash() === before && lastEvent().includes('perfect shape'), `repair at full health: charged $${before - cash()}, "${lastEvent()}"`);
      sedan.health = sedan.maxHealth * 0.99; // one curb scrape
      h.menu('repair_respray');
      expect(cash() === before - 50 && sedan.health === sedan.maxHealth, `a scrape should cost the $50 minimum, charged $${before - cash()}`);
      before = cash();
      sedan.health = sedan.maxHealth * 0.4;
      h.menu('repair_respray');
      expect(cash() === before - 480 && sedan.health === sedan.maxHealth, `60% damage should cost $480, charged $${before - cash()}`);
      before = cash();
      sedan.health = 0;
      sedan.disabled = true;
      h.menu('repair_respray');
      expect(cash() === before - 800 && !sedan.disabled, `a wreck should cost the full $800, charged $${before - cash()}`);

      // Ram bumper: your fleet's box truck is parked across the Outskirts at the freight yard, so sitting in the sedan fits nothing
      const freightTruck = h.sim.vehicles.find((v) => v.archetype === 'truck')!;
      before = cash();
      h.menu('ram_bumper');
      expect(cash() === before && !freightTruck.hasRamBumper, `ram bumper went to someone else's truck (charged $${before - cash()})`);
      h.press('enter_exit');
      const vanId = h.cheatGiveVehicle('van');
      const van = h.sim.vehicles.find((v) => v.id === vanId)!;
      h.menu('ram_bumper');
      expect(van.hasRamBumper && cash() === before - 2500 && lastEvent().includes(van.label), `bumper should go on your parked ${van.label}: "${lastEvent()}"`);

      // On foot, far from every vehicle you own: nothing to repair, nothing charged
      sedan.health = 40;
      const me = h.sim.getLocalAgent();
      h.cheatTeleport(me.pos.x + 60, me.pos.z);
      before = cash();
      h.menu('repair_respray');
      expect(cash() === before && sedan.health === 40, `repaired a car ${Math.round(Math.hypot(sedan.pos.x - me.pos.x, sedan.pos.z - me.pos.z))} m away`);
    },
  },
  {
    name: 'freight: a pallet in hand cannot ride in the sedan cabin',
    run: (h) => {
      h.menu('accept_freight');
      expect(h.observe().job?.kind === 'pallet', `expected pallet job, got ${JSON.stringify(h.observe().job)}`);
      arrived(h, 'job', { fast: true }); // drive the starter sedan to the pickup
      const sedanId = h.observe().vehicle!.id;
      h.press('enter_exit');
      const pallet = nearestItem(h.observe(), 'freight_pallet');
      expect(pallet, 'pallet not spawned at pickup');
      arrived(h, pallet.id, { radius: 2 });
      h.press('interact');
      let o = h.observe();
      expect(o.player.hands.some((s) => s.includes('Freight Pallet')), 'pallet not in hands');
      expect(o.events.some((e) => e.includes('PALLET IN HAND')) && !o.events.some((e) => e.includes('PALLET LOADED')), `pickup should not claim the pallet is loaded: ${o.events}`);
      // Step back to the driver's door: the spot you land on when you get out (agentPhysics, 2.2 m to the side).
      // This scenario is about the cabin refusing the pallet, not the walk. Walking there depends on where the
      // knocked-over street debris came to rest, which can box the autopilot in on some machines (#116 review).
      const sedan = h.sim.vehicles.find((v) => v.id === sedanId)!;
      h.cheatTeleport(sedan.pos.x - Math.cos(sedan.yaw) * 2.2, sedan.pos.z + Math.sin(sedan.yaw) * 2.2, sedan.pos.y);
      expect(Math.hypot(h.observe().player.pos.x - sedan.pos.x, h.observe().player.pos.z - sedan.pos.z) < 2.5, 'player should stand at the sedan door');
      h.press('enter_exit');
      o = h.observe();
      expect(o.player.mode === 'on_foot', 'should stay on foot while holding the pallet');
      expect(o.events.some((e) => e.includes('Load it in the trunk first')), `refusal message missing: ${o.events}`);
      expect(o.player.hands.some((s) => s.includes('Freight Pallet')), 'pallet should stay in hand');
      // Walking it all the way still delivers, but for less than a trunk run would pay
      const contract = h.sim.career.activeFreightJob!.payoutClean;
      const before = h.sim.career.cleanCash;
      arrived(h, 'job', { timeoutSec: 240 });
      h.wait(0.2);
      const paid = h.sim.career.cleanCash - before;
      expect(paid > 0 && paid < contract * 0.8, `hand delivery should pay under 80% of $${contract}, paid $${paid}`);
    },
  },
  {
    name: 'ram: a hard crash never knocks the pistol out of the player\'s hands',
    // issue #50: a gang car rams the crew sedan. Staged head-on, so it doesn't depend on traffic finding you.
    run: (h) => {
      expect(h.observe().player.hands.some((s) => s.includes('Sidearm')), 'should start holding the pistol');
      const sedan = h.sim.getLocalVehicle()!;
      const ram = h.sim.vehicles.find((v) => v.driverId && v.driverId !== h.sim.getLocalAgent().id)!;
      expect(ram, 'need a bot car to ram the sedan');
      const fwd = { x: Math.sin(sedan.yaw), z: Math.cos(sedan.yaw) };
      sedan.vel = { x: 0, y: 0, z: 0 };
      ram.pos = { x: sedan.pos.x + fwd.x * 7, y: sedan.pos.y, z: sedan.pos.z + fwd.z * 7 };
      ram.yaw = sedan.yaw + Math.PI;
      ram.vel = { x: -fwd.x * 30, y: 0, z: -fwd.z * 30 };
      for (let i = 0; i < 40 && sedan.health >= 80; i++) h.wait(1 / 60);
      const o = h.observe();
      expect((o.vehicle?.health ?? 100) < 80, `repro needs a hard crash on the way (sedan health ${o.vehicle?.health})`);
      expect(o.player.hands.some((s) => s.includes('Sidearm')), `pistol should stay in hand: ${o.player.hands} ${o.events}`);
      expect(!o.events.some((e) => e.includes('RAM IMPACT') && e.includes('Runner')), `player should not drop anything: ${o.events}`);
    },
  },
  {
    name: 'chop shop: steal a burner, deliver it, cooldown blocks repeat',
    run: (h) => {
      h.press('enter_exit');
      arrived(h, 'spawn_burner_2', { radius: 3 });
      h.press('enter_exit');
      expect(h.observe().vehicle?.stolen, 'should be driving the stolen burner');
      arrived(h, 'chop_shop', { fast: true, timeoutSec: 200 });
      const before = h.sim.career.cleanCash;
      h.press('interact');
      expect(h.sim.career.cleanCash === before + 150, `chop payout ${h.sim.career.cleanCash - before}`);
      // Second delivery right away must be refused
      const burner = h.sim.vehicles.find((v) => v.id === 'spawn_burner_2')!;
      const chop = h.sim.city.freightNodes.find((n) => n.kind === 'chop_shop')!;
      burner.pos = { x: chop.x, y: 0, z: chop.z };
      h.press('enter_exit');
      h.press('interact');
      expect(h.sim.career.cleanCash === before + 150, 'chop cooldown did not block a repeat delivery');
    },
  },
  {
    name: 'mask (#46): the same heist masked gives half the heat and no Exposure',
    run: (h) => {
      const c = h.sim.career;
      const me = () => h.sim.getLocalAgent();
      h.cheatGiveTool('keycard');
      const lab = (masked: boolean) => {
        (h.sim as unknown as { heistCooldowns: Map<string, number> }).heistCooldowns.clear();
        arrived(h, 'heist_synchem_lab', { fast: true, timeoutSec: 200 });
        if (me().masked !== masked) h.press('toggle_mask');
        expect(me().masked === masked, `mask should be ${masked ? 'on' : 'off'}`);
        c.heat = 1; // already wanted, so being seen masked doesn't add its own +1 on top
        const exposure = c.exposure;
        h.press('interact');
        expect(h.observe().heist, 'lab heist did not start');
        h.wait(7.5);
        return { heat: c.heat - 1, exposure: c.exposure - exposure, msg: h.observe().events.find((e) => e.includes('alarm')) ?? '' };
      };
      const plain = lab(false);
      const masked = lab(true);
      expect(plain.heat === 2 && plain.exposure === 2, `unmasked: full heat and Exposure (heat +${plain.heat}, exposure +${plain.exposure})`);
      expect(masked.heat === 1 && masked.exposure === 0, `masked: half heat, no Exposure (heat +${masked.heat}, exposure +${masked.exposure})`);
      expect(masked.msg.includes('Masked: half heat') && !plain.msg.includes('Masked'), `the heat message should say when the mask halved it: "${masked.msg}"`);

      // a 1-heat crime rounds down to nothing while masked
      const before = c.heat;
      h.sim.addCrimeHeat(1, 'Rammed a police cruiser!');
      expect(c.heat === before && c.exposure === 2, `a masked 1-heat crime should add nothing: heat ${before}->${c.heat}, exposure ${c.exposure}`);
      expect(h.observe().events.at(-1)?.includes('no heat'), `and say so: ${h.observe().events.at(-1)}`);
    },
  },
  {
    name: 'exposure (#45): unmasked crimes raise it up to a cap; it only drops after a day with none',
    run: (h) => {
      const exp = () => h.sim.career.exposure; // a getter, so TypeScript doesn't narrow it between steps
      h.sim.hideoutRaidRoll = () => 1; // this test is about Exposure itself: no raid (#45 part 3) in the way
      expect(exp() === 0 && !h.sim.getLocalAgent().masked, 'a new career starts unexposed and unmasked');
      h.sim.addCrimeHeat(3, 'Test alarm!');
      expect(exp() === 3, `an unmasked 3-heat crime should give 3 Exposure: ${exp()}`);
      for (let i = 0; i < 5; i++) h.sim.addCrimeHeat(3, 'Test alarm!');
      expect(exp() === EXPOSURE_MAX, `Exposure is capped at ${EXPOSURE_MAX}: ${exp()}`);

      // the day you committed a crime doesn't count as quiet
      h.menu('end_day');
      expect(exp() === EXPOSURE_MAX, `no drop after a day with an unmasked crime: ${exp()}`);
      // a quiet day: down by 1, and the player is told
      h.menu('end_day');
      expect(exp() === EXPOSURE_MAX - 1, `a quiet day should lower Exposure by 1: ${exp()}`);
      expect(h.observe().events.some((e) => e.includes('Exposure down to 9/10')), 'the quiet-day drop should be announced');
      // masked crimes don't spoil a quiet day
      h.press('toggle_mask');
      h.sim.addCrimeHeat(2, 'Test alarm!');
      h.menu('end_day');
      expect(exp() === EXPOSURE_MAX - 2, `a masked crime shouldn't stop the daily drop: ${exp()}`);
    },
  },
  {
    name: 'heist -> fence: lab vault yields a crate that sells for dirty cash',
    run: (h) => {
      h.cheatGiveTool('keycard');
      h.cheatGiveTool('jammer');
      arrived(h, 'heist_synchem_lab', { fast: true, timeoutSec: 200 });
      h.press('interact');
      expect(h.observe().heist, 'lab heist did not start');
      h.wait(7.5);
      let o = h.observe();
      expect(o.player.hands.some((s) => s.includes('Cyber-Tech Stash')), `no stash crate: ${o.events}`);
      expect(o.heat >= 1, 'heist should raise heat');
      const before = h.sim.career.dirtyCash;
      const r = h.goto('fence', { fast: true, timeoutSec: 200 });
      expect(r.status === 'arrived' || r.status === 'busted', `goto fence -> ${r.status}`);
      if (r.status === 'busted') return; // getting caught is a legitimate outcome
      h.press('interact');
      o = h.observe();
      expect(h.sim.career.dirtyCash === before + 16000, `fence paid ${h.sim.career.dirtyCash - before}: ${o.events}`);
    },
  },
  {
    name: 'heat: roadblocks route around, outskirts cools heat to 0',
    run: (h) => {
      arrived(h, '0,40', { fast: true, timeoutSec: 120 }); // drive into the city (Waterfront Blvd)
      h.cheatHeat(3);
      let o = h.observe();
      expect(o.blockedBridges.length === 2, `expected 2 blocked bridges, got ${o.blockedBridges}`);
      arrived(h, 'bay_1', { fast: true, timeoutSec: 240 });
      o = h.observe();
      expect(o.player.zone === 'outskirts', 'did not reach the outskirts');
      h.wait(20);
      expect(h.sim.career.heat === 0, `heat should cool to 0 in outskirts, is ${h.sim.career.heat}`);
    },
  },
  {
    name: 'cash: deposit the Wallet at the bank, withdraw $1,000, and pay from the Bank first',
    run: (h) => {
      const c = h.sim.career;
      // read through functions: expect() narrows plain property reads to the value it just checked
      const W = () => c.cleanCash;
      const B = () => c.bankCash;
      const wallet = W();
      expect(wallet > 1000 && B() === 0, `new career should carry its cash: wallet ${wallet}, bank ${B()}`);
      const door = resolveCityPlacementVec3(h.sim.city, 'bank_counter');
      h.press('enter_exit');
      h.cheatTeleport(door.x, door.z + 1.5);
      expect(h.observe().prompt?.includes('Deposit'), `bank door should offer a deposit: ${h.observe().prompt}`);
      h.press('interact');
      expect(W() === 0 && B() === wallet, `deposit: wallet ${W()}, bank ${B()}`);
      h.press('interact');
      expect(W() === 1000 && B() === wallet - 1000, `withdraw: wallet ${W()}, bank ${B()}`);
      // clean payments come out of the Bank first, then the Wallet, and say so
      const bank = B();
      expect(payClean(c, 500) === 'Bank' && B() === bank - 500 && W() === 1000, 'a small payment should come from the Bank');
      expect(payClean(c, B() + 400) === 'Bank + Wallet' && B() === 0 && W() === 600, 'the rest should come from the Wallet');
      expect(payClean(c, 5000) === null && W() === 600, 'a payment you cannot cover changes nothing');
    },
  },
  {
    name: 'hidden storage (#45): [E] hides crates up to the tier limit, they survive a reload, the terminal gives them back',
    run: (h) => {
      const g = globalThis as { localStorage?: unknown };
      const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      const store = new Map<string, string>();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      });
      try {
        const c = () => h.sim.career;
        const hands = () => h.observe().player.hands.join(' | ');
        h.press('enter_exit');
        arrived(h, 'hideout');
        h.cheatCash(undefined, 0);
        const crates = [h.cheatGiveItem('cyber_stash'), h.cheatGiveItem('cyber_stash')];
        const crateValue = h.sim.items.find((i) => i.id === crates[0])!.value;
        expect(h.observe().prompt?.includes('Hide the Tech Crate'), `the hideout should offer to hide a held crate: ${h.observe().prompt}`);
        h.press('interact');
        h.press('interact');
        expect(c().hiddenItems.length === 2 && !hands().includes('Cyber-Tech'), `both crates should be hidden: ${c().hiddenItems.length} hidden, hands ${hands()}`);
        expect(hands().includes('Sidearm'), `the pistol stays on you: ${hands()}`);

        // tier 1 holds 2: a third stays in your hands, and dirty cash still stashes past it
        h.cheatGiveItem('cyber_stash');
        expect(h.observe().prompt?.includes('full'), `a full store should say so: ${h.observe().prompt}`);
        h.cheatCash(undefined, 12000);
        h.press('interact');
        const msg = h.observe().events.at(-1) ?? '';
        expect(c().hiddenItems.length === 2 && c().hideoutDirtyCash === 12000 && c().dirtyCash === 0, `with storage full, [E] should still stash the cash: stash ${c().hideoutDirtyCash}`);
        expect(msg.includes('$10,000 hidden') && msg.includes('$2,000 in the open'), `the stash message should split hidden and open cash: ${msg}`);
        h.press('interact');
        expect(h.observe().events.at(-1)?.includes('Hidden storage is full'), `then [E] says it's full: ${h.observe().events.at(-1)}`);

        // saved: a reload keeps what's hidden
        h.sim.resetWorld();
        expect(c().hiddenItems.length === 2 && c().hiddenItems.every((i) => i.kind === 'cyber_stash'), `hidden items should survive a reload: ${JSON.stringify(c().hiddenItems)}`);

        // the terminal hands one back, with its value
        h.press('enter_exit');
        arrived(h, 'hideout');
        h.menu('take_hidden');
        const back = h.sim.items.find((i) => i.kind === 'cyber_stash' && i.holderId === h.sim.getLocalAgent().id && !i.consumed);
        expect(back && back.value === crateValue && c().hiddenItems.length === 1, `take_hidden should give back a crate worth ${crateValue}: ${back?.value}, ${c().hiddenItems.length} left`);
      } finally {
        if (real) Object.defineProperty(globalThis, 'localStorage', real);
        else delete g.localStorage;
      }
    },
  },
  {
    name: 'hideout raid (#45): Exposure brings a tip-off, then police take what is not hidden',
    run: (h) => {
      const sim = h.sim;
      const c = () => sim.career;
      const me = () => sim.getLocalAgent();
      const events = () => h.observe().events.join(' | ');

      // no Exposure, no raid; with Exposure the dice decide (6% a point, counted after the quiet-day drop: 5 -> 4 = 24%)
      sim.hideoutRaidRoll = () => 0.2;
      h.menu('end_day');
      expect(c().hideoutRaidAtSec === null, 'no Exposure should mean no raid');
      c().exposure = 5;
      h.menu('end_day');
      expect(c().hideoutRaidAtSec !== null && events().includes('TIP-OFF'), `4 Exposure (24%) and a 20% roll should bring a tip-off: ${events()}`);

      // at home: one crate hidden, one left on the floor, one in the sedan's trunk, $12,000 stashed
      h.press('enter_exit');
      arrived(h, 'hideout');
      h.cheatCash(undefined, 0);
      h.cheatGiveItem('cyber_stash');
      h.press('interact');
      expect(c().hiddenItems.length === 1, 'one crate hidden');
      const floorId = h.cheatGiveItem('cyber_stash');
      const floor = sim.items.find((i) => i.id === floorId)!;
      me().activeSlot = me().slots.indexOf(floorId);
      h.press('drop');
      expect(!floor.holderId, 'one crate left on the floor');
      const sedan = sim.vehicles.find((v) => v.isPersonalOwned && v.archetype === 'sedan' && v.ownerId === me().id)!;
      const bootId = h.cheatGiveItem('vault_duffel');
      const boot = sim.items.find((i) => i.id === bootId)!;
      me().slots[me().slots.indexOf(boot.id)] = null; // synthetic fixture: a duffel left in the parked sedan's trunk
      boot.holderId = null;
      boot.inVehicleTrunkId = sedan.id;
      sedan.trunkSlots.push(boot.id);
      const [homeBay, nextBay] = sim.city.garageBays;
      const neighborId = h.cheatGiveItem('cyber_stash');
      const neighbor = sim.items.find((i) => i.id === neighborId)!;
      me().slots[me().slots.indexOf(neighbor.id)] = null;
      neighbor.holderId = null;
      // Just across the bay boundary while still within the raid radius.
      neighbor.pos = {
        ...floor.pos,
        x: homeBay.x + (nextBay.x - homeBay.x) * 0.55,
        z: homeBay.z + (nextBay.z - homeBay.z) * 0.55,
      };
      c().hideoutDirtyCash = 12000;

      // the raid lands when the day clock gets there
      c().dayTimeSec = c().hideoutRaidAtSec!;
      h.wait(0.1);
      const msg = events();
      expect(c().hideoutRaidAtSec === null && msg.includes('HIDEOUT RAIDED'), `the raid should land: ${msg}`);
      expect(floor.consumed && boot.consumed && !sedan.trunkSlots.includes(boot.id), 'the floor crate and the duffel in the parked car should be seized');
      expect(!neighbor.consumed, 'the neighboring bay floor crate should survive the raid');
      expect(c().hiddenItems.length === 1 && c().hideoutDirtyCash === 10000, `hidden storage is untouched: ${c().hiddenItems.length} items, stash $${c().hideoutDirtyCash}`);
      expect(me().slots.some((id) => sim.items.find((i) => i.id === id)?.kind === 'sidearm'), 'what you carry is not part of a hideout raid');
      expect(msg.includes('$2,000 dirty') && msg.includes('Gold Duffel') && msg.includes('Hidden storage untouched'), `the raid message lists the losses: ${msg}`);
      expect(c().exposure === 1, `a raid eases Exposure by 3 (4 -> 1): ${c().exposure}`);

      // sleeping through a tipped-off day: the raid comes in the night, before the new day
      sim.hideoutRaidRoll = () => 0;
      c().exposure = 5;
      h.menu('end_day');
      expect(c().hideoutRaidAtSec !== null, 'tipped off again');
      c().hideoutDirtyCash = 11000;
      h.menu('end_day');
      expect(c().hideoutDirtyCash === 10000 && events().includes('HIDEOUT RAIDED'), `a pending raid should land overnight: stash ${c().hideoutDirtyCash}`);
    },
  },
  {
    name: 'cash: dirty cash stashed at the hideout survives a bust; dirty cash on you does not',
    run: (h) => {
      const c = h.sim.career;
      h.press('enter_exit');
      arrived(h, 'hideout');
      const carried = c.dirtyCash;
      expect(h.observe().prompt?.includes('Stash'), `hideout should offer to stash: ${h.observe().prompt}`);
      h.press('interact');
      expect(c.dirtyCash === 0 && c.hideoutDirtyCash === carried, `stash: on you ${c.dirtyCash}, stashed ${c.hideoutDirtyCash}`);
      // a second [E] must not undo it: taking cash out is a hideout terminal button
      h.press('interact');
      expect(c.dirtyCash === 0 && c.hideoutDirtyCash === carried, `a second [E] should leave the stash alone: on you ${c.dirtyCash}, stashed ${c.hideoutDirtyCash}`);
      h.menu('take_stash');
      expect(c.dirtyCash === carried && c.hideoutDirtyCash === 0, `terminal take-out: on you ${c.dirtyCash}, stashed ${c.hideoutDirtyCash}`);
      h.press('interact');
      expect(c.hideoutDirtyCash === carried, 'restash before the bust');
      h.cheatCash(undefined, 700); // fresh dirty cash on you, e.g. from a heist
      const cop = h.sim.agents.find((a) => a.isPolice && a.alive);
      expect(cop, 'no police on patrol');
      h.cheatHeat(1);
      for (let i = 0; i < 12 && c.dirtyCash > 0; i++) {
        h.cheatTeleport(cop.pos.x + 2, cop.pos.z); // stand beside the cop until the box-in completes
        h.wait(0.5);
      }
      expect(h.observe().events.some((e) => e.includes('BUSTED')), `expected a bust: ${h.observe().events}`);
      expect(c.dirtyCash === 0, `dirty cash on you should be seized, ${c.dirtyCash} left`);
      expect(c.hideoutDirtyCash === carried, `the stash should survive the bust: ${c.hideoutDirtyCash} of ${carried}`);
    },
  },
  {
    name: 'bust (#44): police seize illicit goods only; legit freight stays and the fine comes out of the Bank, then debt',
    run: (h) => {
      const c = h.sim.career;
      const item = (id: string) => h.sim.items.find((i) => i.id === id)!;
      h.press('enter_exit');
      const bag = h.cheatGiveItem('garbage_bag');
      const gun = h.sim.getLocalAgent().slots.find((id) => id && item(id).kind === 'sidearm');
      expect(bag && gun, 'should hold an e-waste bag and the starter sidearm');

      // a freight job underway: pallet in the van's hold, plus a heist crate riding along
      h.menu('accept_freight');
      const job = c.activeFreightJob!;
      const vanId = h.cheatGiveVehicle('van');
      const van = h.sim.vehicles.find((v) => v.id === vanId)!;
      for (const it of h.sim.items) if (it.kind === 'freight_pallet') it.consumed = true; // the one at the pickup
      const load = (kind: 'freight_pallet' | 'cyber_stash') => {
        const it = createItem(kind, van.pos);
        it.inVehicleTrunkId = van.id;
        if (kind === 'freight_pallet') it.freightTargetNodeId = job.dropoffNodeId;
        h.sim.items.push(it);
        van.trunkSlots.push(it.id);
        return it.id;
      };
      const pallet = load('freight_pallet');
      const crate = load('cyber_stash');
      job.pickedUp = true;
      arrived(h, vanId, { radius: 2.5 });
      h.press('enter_exit');
      expect(h.sim.getLocalVehicle()?.id === vanId, 'should be driving the van');

      h.cheatCash(0, 900);
      c.bankCash = 1000;
      const debtBefore = c.loanSharkDebt;
      h.cheatHeat(2);
      const fine = 2 * BUST_FINE_PER_HEAT + (ITEM_TEMPLATES.cyber_stash.bustFine ?? 0) + (ITEM_TEMPLATES.sidearm.bustFine ?? 0);
      // the box-in itself is covered by the stash scenario; patrol cars ramming the van would add heat here
      (h.sim as unknown as { triggerBusted(a: unknown): void }).triggerBusted(h.sim.getLocalAgent());
      const bust = h.observe().events.find((e) => e.includes('BUSTED'));
      expect(bust, `expected a bust: ${h.observe().events}`);

      expect(item(crate).consumed && !van.trunkSlots.includes(crate), 'the heist crate should be seized');
      expect(item(gun!).consumed, 'the street sidearm should be seized');
      expect(c.dirtyCash === 0, 'dirty cash on you should be seized');
      expect(!item(pallet).consumed && van.trunkSlots.includes(pallet), 'the freight pallet should stay in the van');
      expect(!item(bag!).consumed && h.sim.getLocalAgent().slots.includes(bag!), 'the e-waste bag should stay in hand');
      expect(c.activeFreightJob === job, 'the freight job should carry on');
      expect(van.impounded === true, 'the van should be at the impound lot (#44 acceptance)');
      expect(c.bankCash === 0 && c.loanSharkDebt === debtBefore + fine - 1000, `fine $${fine}: bank ${c.bankCash}, debt +${c.loanSharkDebt - debtBefore}`);
      expect(bust.includes(`Fine $${fine.toLocaleString()}`) && bust.includes('to debt') && bust.includes('Kept: E-Waste Bag, Freight Pallet'), `the bust message should state the fine and what was kept: ${bust}`);
    },
  },
  {
    name: 'impound (#44): busted in your car, it waits in the precinct lot as it was until you pay the fee',
    run: checkImpound,
  },
  {
    name: 'north exchange: impound (#44) uses the precinct desk and free lot bays on the preview',
    run: checkImpound,
  },
  {
    name: 'impound (#82): a car in the impound lot is still there after a reload, until you pay the fee',
    run: (h) => {
      const g = globalThis as { localStorage?: unknown };
      const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      const store = new Map<string, string>();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      });
      try {
        const sim = h.sim;
        const sedanId = sim.getLocalVehicle()!.id;
        const sedan = () => sim.vehicles.find((v) => v.id === sedanId)!;
        const lot = resolveCityPlacementVec3(sim.city, 'impound_lot');
        const inLot = () => Math.hypot(sedan().pos.x - lot.x, sedan().pos.z - lot.z) < 24;
        sim.career.heat = 1;
        (sim as unknown as { triggerBusted(a: unknown): void }).triggerBusted(sim.getLocalAgent());
        expect(sedan().impounded && sim.career.impoundedVehicleIds.includes(sedanId), 'busted in the sedan: it should be impounded and saved as impounded');

        sim.resetWorld(); // reload from the save
        expect(sedan().impounded && inLot(), `after a reload the sedan should still be in the lot, at ${sedan().pos.x.toFixed(1)},${sedan().pos.z.toFixed(1)}`);
        expect(!sim.getLocalAgent().vehicleId && sedan().driverId === null, 'you should start on foot, not inside the impounded car');

        // pay at the desk, reload: it stays released
        const desk = resolveCityPlacementVec3(sim.city, 'impound_counter');
        sim.career.bankCash = IMPOUND_FEE;
        h.cheatTeleport(desk.x, desk.z);
        h.press('interact');
        expect(!sedan().impounded && sim.career.impoundedVehicleIds.length === 0, `paying the fee should clear the saved impound: ${JSON.stringify(sim.career.impoundedVehicleIds)}`);
        sim.resetWorld();
        expect(!sedan().impounded && sim.getLocalVehicle()?.id === sedanId, 'after paying and reloading, the sedan is yours again at the hideout');

        // an old save without the field loads with nothing impounded
        store.set([...store.keys()][0], JSON.stringify({ cleanCash: 100 }));
        sim.resetWorld();
        expect(Array.isArray(sim.career.impoundedVehicleIds) && sim.career.impoundedVehicleIds.length === 0 && !sedan().impounded, 'an old save should load with no impounded cars');
      } finally {
        if (real) Object.defineProperty(globalThis, 'localStorage', real);
        else delete g.localStorage;
      }
    },
  },
  {
    name: 'cash: an old save loads with its cash on you and an empty Bank and stash',
    run: () => {
      const g = globalThis as { localStorage?: unknown };
      const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: (k: string) => (k.includes('legacy') ? null : JSON.stringify({ cleanCash: 9000, dirtyCash: 1200, week: 2 })), setItem: () => {} },
      });
      try {
        const loaded = loadCareerFromStorage(1);
        expect(loaded.cleanCash === 9000 && loaded.dirtyCash === 1200 && loaded.week === 2, `old balances should carry over: ${JSON.stringify(loaded).slice(0, 120)}`);
        expect(loaded.bankCash === 0 && loaded.hideoutDirtyCash === 0, `new pockets should start empty: bank ${loaded.bankCash}, stash ${loaded.hideoutDirtyCash}`);
      } finally {
        if (real) Object.defineProperty(globalThis, 'localStorage', real);
        else delete g.localStorage;
      }
    },
  },
  {
    name: 'north exchange: preview progress uses a separate career save',
    run: () => {
      const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      const saved = new Map<string, string>();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) },
      });
      try {
        const regular = loadCareerFromStorage();
        regular.cleanCash = 9000;
        saveCareerToStorage(regular);
        const preview = loadCareerFromStorage(1, 'north-exchange');
        expect(preview.cleanCash !== regular.cleanCash, 'the preview should start with a fresh career');
        preview.cleanCash = 1000;
        preview.ownedFrontIds = ['front_laundromat'];
        preview.hideoutDirtyCash = 2345;
        preview.pinnedWaypoint = { ...resolveCityPlacementVec3(HARBOR_CITY, 'hideout'), label: 'Your Hideout' };
        saveCareerToStorage(preview);
        const bayEight = new GameSimulation('scenario-old-preview-save', undefined, createNorthExchange(), 'north-exchange', 8);
        try {
          expect(bayEight.career.bayIndex === 8, 'the current bay selection should take precedence over the old save bay');
          expect(bayEight.career.cleanCash === 1000 && bayEight.career.hideoutDirtyCash === 2345, 'the existing save should keep both balances');
          expect(bayEight.career.ownedFrontIds.includes('front_laundromat'), 'the existing save should keep front ownership');
          const hideout = resolveCityPlacementVec3(bayEight.city, 'hideout');
          expect(bayEight.career.pinnedWaypoint?.x === hideout.x && bayEight.career.pinnedWaypoint.z === hideout.z, 'a saved hideout pin should follow the selected bay');
        } finally {
          bayEight.dispose();
        }
        expect(loadCareerFromStorage(1, 'north-exchange').cleanCash === 1000, 'preview progress should reload');
        expect(loadCareerFromStorage().cleanCash === 9000, 'preview progress should leave the regular career intact');
      } finally {
        if (real) Object.defineProperty(globalThis, 'localStorage', real);
        else delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    },
  },
  {
    name: 'launder: first front bought dirty at 3x, then drops at its counter pay the Bank, capped per day',
    run: (h) => {
      const c = h.sim.career;
      const dirty = () => c.dirtyCash;
      const bank = () => c.bankCash;
      const front = h.sim.city.frontBusinesses.find((f) => f.id === 'front_laundromat')!;
      h.cheatCash(0, front.costClean * 3 + 7500);
      h.menu(`buy_front:${front.id}`);
      expect(c.ownedFrontIds.includes(front.id) && dirty() === 7500, `first front should cost $${front.costClean * 3} dirty, dirty left ${dirty()}`);
      // a second front can't be bought dirty
      const pawn = h.sim.city.frontBusinesses.find((f) => f.id === 'front_pawn')!;
      expect(!buyFrontBusiness({ ...c, dirtyCash: 10 ** 6, cleanCash: 0, bankCash: 0 }, h.sim.city, pawn.id).ok, 'only the first front can be bought with dirty cash');

      h.press('enter_exit');
      h.cheatTeleport(front.x, front.z + 1);
      expect(h.observe().prompt?.includes('Launder $7,500'), `counter should offer to launder: ${h.observe().prompt}`);
      h.press('interact');
      expect(dirty() === 0 && bank() === Math.round(7500 * front.launderRate), `7,500 at ${front.launderRate}: bank ${bank()}`);
      // the daily cap: only what's left of $10,000 goes through, then the counter refuses
      h.cheatCash(undefined, 5000);
      h.press('interact');
      expect(dirty() === 5000 - (FRONT_DAILY_LAUNDER_CAP - 7500), `only $${FRONT_DAILY_LAUNDER_CAP - 7500} more should wash today, dirty left ${dirty()}`);
      const before = bank();
      h.press('interact');
      expect(bank() === before && h.observe().events.at(-1)?.includes('Come back tomorrow'), `cap reached: ${h.observe().events.at(-1)}`);
      // a new day resets the cap
      h.menu('end_day');
      expect((c.launderedTodayByFront[front.id] ?? 0) === 0, 'the cap should reset each day');
    },
  },
  {
    name: 'launder: fronts refuse drops at heat 3+, and a drop at heat 1-2 can bring a raid',
    run: (h) => {
      const c: typeof h.sim.career = { ...h.sim.career, ownedFrontIds: ['front_laundromat'], launderedTodayByFront: {}, activeRaid: null, dirtyCash: 4000, bankCash: 0 };
      const city = h.sim.city;
      expect(!launderAtFront({ ...c, heat: 3 }, city, 'front_laundromat').ok, 'heat 3 should be refused');
      expect(!launderAtFront({ ...c, heat: 0 }, city, 'front_pawn').ok, 'a front you do not own should refuse');
      const cool: typeof c = { ...c, heat: 0 };
      expect(launderAtFront(cool, city, 'front_laundromat', () => 0).raided === false && cool.activeRaid === null, 'no heat, no raid');
      const warm: typeof c = { ...c, heat: 2 };
      expect(launderAtFront(warm, city, 'front_laundromat', () => 0.2).raided === true && warm.activeRaid?.frontId === 'front_laundromat', 'heat 2 at 12% per level: a 0.2 roll should bring a raid');
      const lucky = { ...c, heat: 1 };
      expect(launderAtFront(lucky, city, 'front_laundromat', () => 0.2).raided === false, 'heat 1 at 12%: a 0.2 roll should pass');
      // a raid nobody holds goes through the books: the drop's clean cash leaves the Bank and the counter shuts
      const live = h.sim.career;
      Object.assign(live, { ownedFrontIds: ['front_laundromat'], launderedTodayByFront: {}, activeRaid: null, dirtyCash: 4000, bankCash: 0, heat: 2 });
      const drop = launderAtFront(live, city, 'front_laundromat', () => 0);
      const stake = Math.round(4000 * city.frontBusinesses.find((f) => f.id === 'front_laundromat')!.launderRate);
      expect(drop.raided === true && live.bankCash === stake, `forced raid on a $4,000 drop: bank ${live.bankCash}`);
      h.wait(60); // far from the front (at the hideout), so nobody holds it
      const bankAfter = () => live.bankCash;
      expect(live.activeRaid === null && bankAfter() === 0, `an unheld raid should seize the drop's $${stake} from the Bank, bank ${bankAfter()}`);
      expect(live.launderedTodayByFront.front_laundromat === FRONT_DAILY_LAUNDER_CAP, 'the counter should be shut for the day');
    },
  },
  {
    name: 'hideout: dirty cash stacks carried into Bay 1 go into the stash',
    run: (h) => {
      h.press('enter_exit');
      h.cheatGiveItem('cash_dirty');
      arrived(h, 'hideout');
      const onYou = h.sim.career.dirtyCash;
      const stash = h.sim.career.hideoutDirtyCash;
      h.press('interact');
      expect(h.sim.career.hideoutDirtyCash === stash + 5000 && h.sim.career.dirtyCash === onYou, `stash +${h.sim.career.hideoutDirtyCash - stash}, on you +${h.sim.career.dirtyCash - onYou}`);
    },
  },
  {
    name: 'contracts: replacing an active job needs a second press',
    run: (h) => {
      h.menu('accept_freight');
      const first = h.sim.career.activeFreightJob!;
      h.menu('accept_freight');
      expect(h.sim.career.activeFreightJob === first, 'one press should not replace the active job');
      expect(h.observe().events.some((e) => e.includes('Press Accept again')), `should ask to confirm: ${h.observe().events}`);
      h.menu('accept_freight');
      const second = h.sim.career.activeFreightJob!;
      expect(second !== first, 'the confirming press should replace the job');
      // The confirmation expires: a later single press asks again
      h.wait(10);
      h.menu('accept_freight');
      expect(h.sim.career.activeFreightJob === second, 'an expired confirmation should not replace the job');
    },
  },
  {
    name: 'hand-off: never offered to a hostile driver',
    run: (h) => {
      h.press('enter_exit');
      const gangCar = h.sim.vehicles.find((v) => v.driverId && h.sim.agents.find((a) => a.id === v.driverId && a.isBot && !a.isPolice))!;
      const driver = h.sim.agents.find((a) => a.id === gangCar.driverId)!;
      const handOffPrompt = () => {
        h.cheatTeleport(gangCar.pos.x + 3, gangCar.pos.z);
        return h.observe().prompt ?? '';
      };
      expect(handOffPrompt().includes(`Hand off`), `a friendly driver should be offered the hand-off, prompt "${handOffPrompt()}"`);
      driver.botHostileToLocal = true;
      expect(!handOffPrompt().includes('Hand off'), `hostile driver still offered a hand-off: "${handOffPrompt()}"`);
      h.press('hand_off');
      expect(h.observe().player.hands.some((s) => s.includes('Sidearm')), 'the pistol should not go to a hostile driver');
    },
  },
  {
    name: 'racks: printers stop with the day clock in the Outskirts',
    run: (h) => {
      h.cheatCash(undefined, 20000);
      h.menu('buy_rack:money_printer');
      const printer = h.sim.career.racks.find((r) => r.kind === 'money_printer');
      expect(printer, `printer not bought: ${h.observe().events}`);
      const clockBefore = h.sim.career.dayTimeSec;
      h.wait(145); // the issue's repro: parked at the hideout with the clock frozen
      expect(h.sim.career.dayTimeSec === clockBefore, 'the day clock should stay paused in the Outskirts');
      expect(printer!.outputReady === 0 && printer!.progress === 0, `printer produced while the clock was paused (ready ${printer!.outputReady}, progress ${printer!.progress.toFixed(2)})`);
    },
  },
  {
    name: 'racks: one printer over one in-game day returns roughly its price',
    run: (h) => {
      h.cheatCash(undefined, 20000);
      h.menu('buy_rack:money_printer');
      const printer = h.sim.career.racks.find((r) => r.kind === 'money_printer')!;
      h.press('enter_exit');
      const cityNode = h.sim.city.roadGraph.find((n) => n.zone === 'city')!;
      h.cheatTeleport(cityNode.x, cityNode.z);
      h.wait(h.sim.career.dayLengthSec + 1);
      const earned = printer.outputReady * RACK_CATALOG.money_printer.yieldDirty;
      const price = RACK_CATALOG.money_printer.costDirty;
      expect(earned >= price * 0.8 && earned <= price * 1.2, `one day of printing made $${earned} on a $${price} printer`);
    },
  },
  {
    name: 'on foot: D strafes right, movement eases in, Space jumps and lands',
    run: (h) => {
      h.press('enter_exit');
      h.hold({ throttle: 1 }, 1.5); // step clear of the sedan
      h.wait(0.5);
      const me = h.sim.getLocalAgent();
      // Easing: one tick of W is well short of full walking speed.
      h.hold({ throttle: 1 }, 1 / 60);
      const v1 = Math.hypot(me.vel.x, me.vel.z);
      expect(v1 > 0.1 && v1 < 2, `first-tick speed should ease in, got ${v1.toFixed(2)} m/s`);
      h.wait(0.5);
      // D = +strafe = the player's right-hand side, (-cos yaw, sin yaw) for forward (sin yaw, cos yaw).
      const start = { ...me.pos };
      h.hold({ strafe: 1 }, 0.6);
      const moved = (me.pos.x - start.x) * -Math.cos(me.yaw) + (me.pos.z - start.z) * Math.sin(me.yaw);
      expect(moved > 1.5, `D should strafe right, moved ${moved.toFixed(2)} m along the right-hand side`);
      h.wait(0.5);
      const ground = me.pos.y;
      const grounded = () => me.grounded; // read fresh: the sim changes it between checks
      h.press('jump'); // 1 tick + 0.1 s
      expect(me.pos.y > ground + 0.4 && grounded() === false, `Space should jump (y ${me.pos.y.toFixed(2)} vs ground ${ground.toFixed(2)})`);
      h.wait(1.2);
      expect(Math.abs(me.pos.y - ground) < 0.06 && grounded() === true, `should land again (y ${me.pos.y.toFixed(2)})`);
    },
  },
  {
    name: 'pistol: hits the target under the crosshair, walls stop bullets, click draws the gun',
    run: (h) => {
      const s = h.sim;
      h.press('enter_exit');
      h.hold({ throttle: 1 }, 1.5);
      h.wait(0.5);
      const me = s.getLocalAgent();
      const fwd = { x: Math.sin(me.yaw), z: Math.cos(me.yaw) };
      // Setup: pull a bot out of traffic and stand it 10 m in front of the player.
      const bot = s.agents.find((a) => a.isBot && !a.isPolice && a.alive);
      expect(bot, 'no bot to use as a target');
      const car = s.vehicles.find((v) => v.driverId === bot.id);
      if (car) car.driverId = null;
      bot.vehicleId = null;
      bot.pos = { x: me.pos.x + fwd.x * 10, y: me.pos.y, z: me.pos.z + fwd.z * 10 };
      bot.health = 100;
      const gun = s.items.find((i) => i.kind === 'sidearm' && i.holderId === me.id);
      expect(gun, 'player should hold the starter sidearm');
      const lastShot = () => s.shotEvents[s.shotEvents.length - 1];

      // 1. Crosshair aim: a camera ray from behind/above the player's shoulder onto the bot's chest.
      // Right-hand side of forward (fx, fz) is (-fz, fx), like the aim camera's right shoulder.
      const cam = { x: me.pos.x - fwd.x * 2.5 - fwd.z * 0.85, y: me.pos.y + 1.8, z: me.pos.z - fwd.z * 2.5 + fwd.x * 0.85 };
      const chest = { x: bot.pos.x, y: bot.pos.y + 1.2, z: bot.pos.z };
      const d = { x: chest.x - cam.x, y: chest.y - cam.y, z: chest.z - cam.z };
      const n = Math.hypot(d.x, d.y, d.z);
      const ammo = gun.ammo ?? 0;
      s.step({ ...createEmptyPlayerInput(), fireSidearm: true, aimOrigin: cam, aimDir: { x: d.x / n, y: d.y / n, z: d.z / n } }, 1 / 60);
      h.wait(0.1);
      expect(lastShot()?.kind === 'shot' && lastShot().hit === 'agent' && lastShot().targetId === bot.id, `aimed shot should hit the bot: ${JSON.stringify(lastShot())}`);
      expect(bot.health === 62 && gun.ammo === ammo - 1, `bot health ${bot.health}, ammo ${gun.ammo}`);

      // 2. A miss: aiming 90 degrees away hits nothing near the bot.
      h.wait(0.4);
      h.hold({ turnDeg: 90 }, 0.3);
      h.press('fire');
      expect(lastShot().hit !== 'agent' && bot.health === 62, `shot to the side must not hit the bot (${lastShot().hit})`);

      // 3. Walls stop bullets: player and bot on opposite sides of a building.
      const wall = s.staticColliders
        .filter((b) => !b.isBarricade && b.maxY > 4 && b.maxX - b.minX > 6 && b.maxZ - b.minZ > 6)
        .sort((a, b) => Math.hypot((a.minX + a.maxX) / 2 - me.pos.x, (a.minZ + a.maxZ) / 2 - me.pos.z) - Math.hypot((b.minX + b.maxX) / 2 - me.pos.x, (b.minZ + b.maxZ) / 2 - me.pos.z))[0];
      expect(wall, 'no building to test against');
      const cx = (wall.minX + wall.maxX) / 2;
      me.pos = { x: cx, y: 0, z: wall.minZ - 3 };
      me.vel = { x: 0, y: 0, z: 0 };
      me.yaw = 0; // facing +Z, into the building
      me.pitch = 0;
      bot.pos = { x: cx, y: 0, z: wall.maxZ + 3 };
      h.wait(0.4);
      h.press('fire');
      expect(lastShot().hit === 'world' && bot.health === 62, `the wall should stop the bullet (hit ${lastShot().hit}, bot ${bot.health} HP)`);

      // 3b. Pressed flat against that wall (the muzzle is inside it): still blocked, no shooting around it.
      me.pos = { x: cx, y: 0, z: wall.minZ - 0.5 };
      me.vel = { x: 0, y: 0, z: 0 };
      h.wait(0.4);
      h.press('fire');
      expect(lastShot().hit === 'world' && bot.health === 62, `a wall the player is pressed against should stop the bullet (hit ${lastShot().hit}, bot ${bot.health} HP)`);

      // 3c. Point-blank: a target 0.9 m and 0.3 m in front (inside the muzzle reach) still takes the hit.
      me.pos = { x: cx, y: 0, z: wall.minZ - 12 };
      for (const gap of [0.9, 0.3]) {
        bot.pos = { x: cx, y: 0, z: me.pos.z + gap };
        const hp: number = bot.health;
        h.wait(0.4);
        h.press('fire');
        expect(lastShot().hit === 'agent' && bot.health === Math.max(0, hp - 38), `point-blank shot at ${gap} m should hit (hit ${lastShot().hit}, bot ${bot.health} HP)`);
      }

      // 4. Clicking with empty hands draws the pistol instead of firing.
      h.wait(0.4);
      h.press('slot_2');
      const shots = s.shotEvents.length;
      const ammoBefore = gun.ammo;
      h.press('fire');
      expect(me.activeSlot === 0 && gun.ammo === ammoBefore && s.shotEvents.length === shots, 'fire with an empty hand should draw the pistol, not shoot');

      // 5. Empty magazine: a dry click, no shot.
      gun.ammo = 0;
      h.wait(0.4);
      h.press('fire');
      expect(lastShot().kind === 'dry', 'empty pistol should dry-fire');
    },
  },
  {
    name: 'pistol: raised decks and bridges stop bullets fired down through them',
    run: (h) => {
      const s = h.sim;
      h.press('enter_exit');
      const me = s.getLocalAgent();
      const bot = s.agents.find((a) => a.isBot && a.alive);
      expect(bot, 'no bot to use as a target');
      const car = s.vehicles.find((v) => v.driverId === bot.id);
      if (car) car.driverId = null;
      bot.vehicleId = null;
      // Player on the deck, the target on the street below it. Control: pick a spot where, without floor
      // slabs, the line of fire reaches the bot (no wall, pillar or parked car in the way), so the deck
      // floor is the only thing left to stop the real shot.
      me.vel = { x: 0, y: 0, z: 0 };
      bot.health = 100;
      let eye = { x: 0, y: 0, z: 0 };
      let dir = { x: 0, y: -1, z: 0 };
      let deck: (typeof s.city.decks)[number] | null = null;
      search: for (const dk of s.city.decks.filter((d) => d.topY > 2)) {
        for (const [ox, oz] of [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [-2, -2], [2, -2], [-2, 2]]) {
          if (Math.abs(ox) > dk.width / 2 - 0.5 || Math.abs(oz) > dk.depth / 2 - 0.5) continue;
          me.pos = { x: dk.x, y: dk.topY, z: dk.z };
          bot.pos = { x: dk.x + ox, y: 0, z: dk.z + oz };
          eye = { x: me.pos.x, y: me.pos.y + 1.55, z: me.pos.z };
          const d = { x: bot.pos.x - eye.x, y: 1.2 - eye.y, z: bot.pos.z - eye.z };
          const n = Math.hypot(d.x, d.y, d.z);
          dir = { x: d.x / n, y: d.y / n, z: d.z / n };
          const open = castRay({ colliders: s.staticColliders, vehicles: s.vehicles, agents: s.agents, ignoreAgentId: me.id }, eye, dir, 90);
          if (open.kind === 'agent' && open.agent?.id === bot.id) {
            deck = dk;
            break search;
          }
        }
      }
      expect(deck, 'no raised deck with a clear line of fire to the street for the control ray');
      expect(buildShotFloorBoxes(s.city).length >= s.city.decks.length, 'every deck needs a floor slab');
      s.step({ ...createEmptyPlayerInput(), fireSidearm: true, aimOrigin: eye, aimDir: dir }, 1 / 60);
      h.wait(0.1);
      const shot = s.shotEvents[s.shotEvents.length - 1];
      expect(shot.hit === 'world' && bot.health === 100, `the deck floor should stop the bullet (hit ${shot.hit}, bot ${bot.health} HP)`);
      expect(Math.abs(shot.to.y - deck.topY) < 0.05, `impact should be on the deck surface (y ${shot.to.y.toFixed(2)} vs ${deck.topY})`);
    },
  },
  {
    name: 'on foot: a running jump cannot clear a bridge lockdown barricade',
    run: (h) => {
      const s = h.sim;
      h.press('enter_exit');
      const me = s.getLocalAgent();
      const br = s.city.bridges.find((b) => b.id === 'bridge_exit_central');
      expect(br, 'central exit bridge missing');
      s.career.blockedBridgeIds = [br.id];
      const front = (br.gantryZ ?? br.z) - 0.8; // barricade face toward the player
      me.pos = { x: br.x, y: br.topY, z: front - 3.2 };
      me.vel = { x: 0, y: 0, z: 0 };
      me.yaw = 0; // facing +Z, at the barricade
      h.wait(0.3);
      h.hold({ throttle: 1, sprint: true }, 0.25);
      h.press('jump');
      h.hold({ throttle: 1, sprint: true }, 1.5);
      expect(me.pos.z < front, `jumped through the roadblock: z ${me.pos.z.toFixed(2)} past ${front.toFixed(2)}`);
      expect(s.career.blockedBridgeIds.includes(br.id), 'bridge should still be blocked');
    },
  },
  {
    name: 'camera: walking stays near center and aiming rides the right shoulder',
    run: (h) => {
      const rig = new CameraRig(16 / 9);
      const me = { ...h.sim.getLocalAgent(), pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, vehicleId: null, insideBuildingId: null, pitch: 0 };
      for (const yaw of [0, Math.PI, 1.1]) {
        for (const aiming of [false, true]) {
          const agent = { ...me, yaw, aiming };
          for (let i = 0; i < 120; i++) rig.update(agent, null, h.sim.vehicles[0], 1 / 60);
          const c = rig.camera.position;
          const right = -c.x * Math.cos(yaw) + c.z * Math.sin(yaw); // lens offset along the player's right-hand side
          expect(aiming ? right > 0.5 : right > 0 && right < 0.5, `yaw ${yaw.toFixed(1)} aiming=${aiming}: unexpected lens offset ${right.toFixed(2)} m`);
        }
      }
    },
  },
  {
    name: 'pistol: steep shots from above hit through the top of the head; straight-down shots too',
    run: (h) => {
      const bot = { ...h.sim.agents.find((a) => a.isBot)!, id: 'cap_test_bot', alive: true, vehicleId: null, pos: { x: 2.5, y: 0, z: 0 } }; // synthetic fixture
      const world = { colliders: [], vehicles: [], agents: [bot], ignoreAgentId: null };
      // From a deck 10 m up, 2.5 m out: the ray meets the body's side only above head height, so it must
      // enter through the top cap.
      const from = { x: 0, y: 10, z: 0 };
      const d = { x: 2.5, y: 1.6 - 10, z: 0 }; // synthetic fixture
      const n = Math.hypot(d.x, d.y, d.z);
      const hit = castRay(world, from, { x: d.x / n, y: d.y / n, z: d.z / n }, 50);
      expect(hit.kind === 'agent' && Math.abs(hit.point.y - 1.8) < 0.01, `steep shot should enter the top of the head (hit ${hit.kind} at y ${hit.point.y.toFixed(2)})`);
      const down = castRay(world, { x: 2.5, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 50); // synthetic fixture
      expect(down.kind === 'agent', `straight-down shot onto the head should hit (hit ${down.kind})`);
    },
  },
  {
    name: 'pistol: a bystander touching the shooter never takes the shot meant for the target',
    run: (h) => {
      const s = h.sim;
      h.press('enter_exit');
      h.hold({ throttle: 1 }, 1.5);
      h.wait(0.5);
      const me = s.getLocalAgent();
      const fwd = { x: Math.sin(me.yaw), z: Math.cos(me.yaw) };
      const right = { x: -Math.cos(me.yaw), z: Math.sin(me.yaw) };
      const bots = s.agents.filter((a) => a.isBot && a.alive).slice(0, 3);
      expect(bots.length === 3, 'need three bots');
      for (const b of bots) {
        const car = s.vehicles.find((v) => v.driverId === b.id);
        if (car) car.driverId = null;
        b.vehicleId = null;
        b.health = 100;
      }
      const [target, behind, beside] = bots;
      target.pos = { x: me.pos.x + fwd.x * 15, y: me.pos.y, z: me.pos.z + fwd.z * 15 };
      behind.pos = { x: me.pos.x - fwd.x * 0.3, y: me.pos.y, z: me.pos.z - fwd.z * 0.3 };
      beside.pos = { x: me.pos.x + right.x * 0.3, y: me.pos.y, z: me.pos.z + right.z * 0.3 };
      h.press('fire');
      const shot = s.shotEvents[s.shotEvents.length - 1];
      expect(shot.hit === 'agent' && shot.targetId === target.id, `the target ahead should take the shot (hit ${shot.hit} ${shot.targetId})`);
      expect(behind.health === 100 && beside.health === 100, `bystanders touching the shooter must be unhurt (behind ${behind.health}, beside ${beside.health})`);
    },
  },
  {
    name: 'pistol: a level shot into the tall back of a ramp stops at the ramp',
    run: (h) => {
      const ramp = h.sim.city.ramps.find((r) => r.id === 'ramp_plaza');
      expect(ramp, 'ramp_plaza missing');
      const half = ramp.length / 2;
      // The tall end is at +dir; shoot level at chest height from 6 m behind it toward a bot past the low end.
      const from = { x: ramp.x + ramp.dirX * (half + 6), y: 1.4, z: ramp.z + ramp.dirZ * (half + 6) };
      const bot = { ...h.sim.agents.find((a) => a.isBot)!, id: 'ramp_test_bot', alive: true, vehicleId: null, pos: { x: ramp.x - ramp.dirX * (half + 2), y: 0, z: ramp.z - ramp.dirZ * (half + 2) } };
      const dir = { x: -ramp.dirX, y: 0, z: -ramp.dirZ };
      // Control: with no ramp in the world, the line reaches the bot.
      const open = castRay({ colliders: [], vehicles: [], agents: [bot], ignoreAgentId: null }, from, dir, 60);
      expect(open.kind === 'agent', `control ray should reach the bot (hit ${open.kind})`);
      const hit = castRay({ colliders: [], ramps: [ramp], vehicles: [], agents: [bot], ignoreAgentId: null }, from, dir, 60);
      expect(hit.kind === 'world' && Math.abs(hit.t - 6) < 0.2, `the ramp's back face should stop the bullet about 6 m out (hit ${hit.kind} at ${hit.t.toFixed(2)} m)`);
    },
  },
  {
    name: 'camera: approaching a parked car stays behind the player and aiming returns to the right shoulder',
    run: (h) => {
      const base = h.sim.vehicles[0];
      const vehicles: typeof h.sim.vehicles = [];
      const world = { getColliders: () => [], getVehicles: () => vehicles, groundAt: () => 0 };
      const me = { ...h.sim.getLocalAgent(), pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, vehicleId: null, insideBuildingId: null, pitch: 0, yaw: Math.PI };
      // Facing -Z, the right-hand side is +X. A sedan parks 1.9 m to the right, alongside.
      const car = { ...base, id: 'cam_test_car', driverId: null, pos: { x: 1.9, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, speed: 0 }; // synthetic fixture
      const settle = (rig: CameraRig, agent: typeof me, frames: number) => {
        for (let i = 0; i < frames; i++) rig.update(agent, null, base, 1 / 60);
      };
      const lensRight = (rig: CameraRig) => rig.camera.position.x; // +X is the player's right here

      const free = new CameraRig(16 / 9);
      free.setCollisionWorld(world);
      settle(free, { ...me, aiming: false }, 60);
      const normalPosition = free.camera.position.clone();
      const normalRotation = free.camera.quaternion.clone();
      const truck = { ...car, archetype: 'truck' as const, ownerId: me.id, yaw: Math.PI };
      vehicles.push({ ...truck, trunkOpen: true, pos: { x: 0, y: 0, z: -7 } }); // synthetic fixture
      settle(free, { ...me, aiming: false }, 120);
      expect(free.camera.position.distanceTo(normalPosition) < 0.2 && free.camera.quaternion.angleTo(normalRotation) < 0.03, 'an open truck ahead should preserve the walking view until the player reaches it');
      vehicles[0] = { ...truck, trunkOpen: false, pos: { x: 0, y: 0, z: -4.45 } }; // synthetic fixture
      settle(free, { ...me, aiming: false }, 120);
      expect(free.camera.position.distanceTo(normalPosition) < 0.2, 'a closed truck should preserve the walking view up close');
      expect(!free.occludingVehicleIds.has(car.id), 'the truck ahead should stay visible');

      vehicles[0] = car;
      settle(free, { ...me, aiming: false }, 120);
      expect(lensRight(free) >= 0 && lensRight(free) < 0.5, `walking beside a car should stay near center (x ${lensRight(free).toFixed(2)})`);
      settle(free, { ...me, aiming: true }, 120);
      expect(lensRight(free) > 0.5, `aiming should move the lens back over the right shoulder (x ${lensRight(free).toFixed(2)})`);

      // Aiming: start aiming in the open over the right shoulder, then the car is there; the lens stays right.
      vehicles.length = 0;
      const aim = new CameraRig(16 / 9);
      aim.setCollisionWorld(world);
      settle(aim, { ...me, aiming: true }, 60);
      expect(lensRight(aim) > 0.5, `aim lens should start on the right shoulder (x ${lensRight(aim).toFixed(2)})`);
      vehicles.push(car);
      settle(aim, { ...me, aiming: true }, 120);
      expect(lensRight(aim) > 0.5, `aim lens jumped shoulders beside a car (x ${lensRight(aim).toFixed(2)})`);
    },
  },
  {
    name: 'camera (#30): driving under a garage deck keeps the chase lens below the slab with the car in view',
    run: (h) => {
      const sim = h.sim;
      const world = createCameraCollisionWorld(sim.city, sim.staticColliders, () => [], () => []);
      const base = sim.vehicles[0];
      const me = { ...sim.getLocalAgent(), vehicleId: base.id, insideBuildingId: null };
      const deck = (id: string) => sim.city.decks.find((d) => d.id === id)!;
      // ground floor under Deck 1, and Deck 1 under Deck 2, at the same spot
      const cases = [
        { label: 'ground floor', y: 0, ceiling: deck('garage_d1_east').topY - deck('garage_d1_east').thickness },
        { label: 'deck 1', y: deck('garage_d1_east').topY, ceiling: deck('garage_d2_west').topY - deck('garage_d2_west').thickness },
      ];
      for (const archetype of ['sedan', 'van'] as const) {
        for (const c of cases) {
          const car = { ...base, archetype, id: 'cam_garage_car', pos: { x: 31.5, y: c.y, z: -84 }, vel: { x: 0, y: 0, z: 0 }, yaw: Math.PI, speed: 0 }; // synthetic fixture: facing -Z, deeper into the garage
          const rig = new CameraRig(16 / 9);
          rig.setCollisionWorld(world);
          for (let i = 0; i < 120; i++) rig.update(me, car, base, 1 / 60);
          const lens = rig.camera.position;
          const at = `${archetype} on the ${c.label}: lens y ${lens.y.toFixed(2)} under a ceiling at ${c.ceiling.toFixed(2)}`;
          expect(lens.y < c.ceiling - 0.2 && lens.y > c.y + 0.5, `the lens should stay under the deck above (${at})`);
          expect(!sightBlockedByCity(world, lens, { x: car.pos.x, y: car.pos.y + 1, z: car.pos.z }), `the car should be in view (${at})`);
        }
      }
    },
  },
  {
    name: 'terrain: support follows both mesh triangles and treats water separately',
    run: (h) => {
      const terrain = { minX: 0, minZ: 0, cellSize: 4, columns: 2, rows: 2, heights: [0, 4, 4, 0] };
      const city = { ...HARBOR_CITY, terrain, waterY: 0.5, bridges: [], decks: [], ramps: [], buildings: [] };
      const lower = querySupportSurface(city, 1, 1, 5);
      const upper = querySupportSurface(city, 3, 3, 5);
      expect(lower.y === 2 && lower.normal.x < 0 && lower.normal.z < 0, 'first triangle supports at its own slope');
      expect(upper.y === 2 && upper.normal.x > 0 && upper.normal.z > 0, 'second triangle supports at its own slope');
      expect(querySupportSurface(city, 0, 0, 5).isWater, 'submerged terrain should return water');
      expect(querySupportSurface(city, 5, 5, 5).isWater, 'outside the heightfield should return water');
      const invalid = validateCitySpatialInvariants({ ...city, terrain: { ...terrain, heights: [0] } });
      expect(invalid.issues.some((issue) => issue.code === 'INVALID_HEIGHTFIELD'), 'incomplete heightfield should fail spatial verification');

      const car = h.sim.getLocalVehicle()!;
      const dry = { x: 1, y: lower.y, z: 1 };
      car.lastSafePos = dry;
      car.lastSafeYaw = Math.PI / 2;
      car.pos = { x: 0, y: city.waterY, z: 0 };
      stepVehiclePhysics(car, createEmptyPlayerInput(), city, [], 1 / 60);
      expect(car.pos.x === dry.x && car.pos.z === dry.z && car.yaw === car.lastSafeYaw, 'a splash should return to the last dry support');

      const foot = h.sim.getLocalAgent();
      foot.vehicleId = null;
      foot.pos = { x: 1, y: 1, z: 0 };
      foot.yaw = -Math.PI / 2;
      for (let tick = 0; tick < 120; tick++) {
        stepAgentOnFoot(foot, { ...createEmptyPlayerInput(), throttle: 1 }, city, [], 1 / 60);
      }
      expect(foot.pos.x < 1 && !querySupportSurface(city, foot.pos.x, foot.pos.z, foot.pos.y).isWater,
        'a pedestrian reaching water should stop on the shore they approached');

    },
  },
  {
    name: 'prop library (#121, #128): no street prop stands on a validated route, no lamp blocks a door or leaves its kerb',
    run: (h) => {
      for (const city of [h.sim.city]) {
        const layout = streetLayout(city);
        const boxes = layout.props.map(propColliderBox).filter((box) => box !== null);
        for (const site of city.sites) {
          for (const [nodeId, node] of Object.entries(site.nodes)) {
            if (!node.approach) continue;
            const road = city.roadGraph.find(({ id }) => id === node.approach!.roadNodeId);
            if (!road) continue;
            const pts = [{ x: road.x, y: 0, z: road.z }, ...node.approach.via, { x: node.x, y: node.baseY, z: node.z }];
            for (let i = 1; i < pts.length; i++) {
              const a = pts[i - 1];
              const b = pts[i];
              const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.25));
              for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                const x = a.x + (b.x - a.x) * t;
                const y = a.y + (b.y - a.y) * t;
                const z = a.z + (b.z - a.z) * t;
                const hit = boxes.find((bx) => y + 1.8 > bx.minY && y + 0.05 < bx.maxY &&
                  x >= bx.minX - 0.3 && x <= bx.maxX + 0.3 && z >= bx.minZ - 0.3 && z <= bx.maxZ + 0.3);
                expect(!hit, `${city.name}: ${hit?.id} stands on the validated route to ${site.id}.${nodeId}`);
              }
            }
          }
        }
        const lampAtDoor = layout.props.find((p) => p.asset === 'street_lamp' && layout.doorways.some((d) => Math.hypot(p.x - d.x, p.z - d.z) < d.r));
        expect(!lampAtDoor, `${city.name}: ${lampAtDoor?.id} stands in front of a door`);
        // every lamp stays on a kerb line (0.7 m off a road edge, or 1.25 m where lamps come from streetLamps.ts) and along
        // that road's run, which the lamp rows overhang by up to half their 26 m spacing; ring lamps stay on their ring (#128)
        const onLine = (d: number, half: number) => [0.7, 1.25].some((o) => Math.abs(d - (half + o)) < 0.01);
        const offKerb = layout.props.find((p) => p.asset === 'street_lamp' && !city.roads.some((r) => r.shape === 'circle'
          ? Math.abs(Math.hypot(p.x - r.x, p.z - r.z) - (r.width / 2 + 1.25)) < 0.01
          : r.orientation === 'ns'
            ? onLine(Math.abs(p.x - r.x), r.width / 2) && Math.abs(p.z - r.z) <= r.depth / 2 + 13
            : onLine(Math.abs(p.z - r.z), r.depth / 2) && Math.abs(p.x - r.x) <= r.width / 2 + 13));
        expect(!offKerb, `${city.name}: ${offKerb?.id} at ${offKerb?.x},${offKerb?.z} has left its kerb`);
      }
    },
  },
  {
    name: 'prop library: the street layout is deterministic, every solid prop can be drawn, none stands in a road or building',
    run: (h) => {
      const city = h.sim.city;
      const props = streetLayout(city).props;
      expect(props.length > 100, `expected a dressed town, got ${props.length} props`);
      // a fresh copy of the city lays out the same props (same ids, same spots) for every player
      const again = streetLayout({ ...city });
      expect(again.props.length === props.length && again.props.every((p, i) => p.id === props[i].id && p.x === props[i].x && p.z === props[i].z), 'the street layout should be identical on every build');
      for (const p of props) {
        const asset = PROP_ASSETS[p.asset];
        const drawn = p.asset === 'street_lamp' || p.asset === 'litter' || Boolean(PROP_PARTS[p.asset]?.length);
        expect(drawn, `${p.id}: asset ${p.asset} has no parts to draw it`);
        const box = propColliderBox(p);
        expect(Boolean(box) === Boolean(asset.collider), `${p.id}: collider box should exist exactly when the asset has a collider`);
        if (!box || p.asset === 'street_lamp') continue; // lamps stand at the kerb edge by design
        const cx = (box.minX + box.maxX) / 2;
        const cz = (box.minZ + box.maxZ) / 2;
        const inRoad = city.roads.some((r) => Math.abs(cx - r.x) < r.width / 2 && Math.abs(cz - r.z) < r.depth / 2);
        const inBuilding = city.buildings.some((b) => Math.abs(cx - b.x) < b.width / 2 && Math.abs(cz - b.z) < b.depth / 2);
        expect(!inRoad && !inBuilding, `${p.id} (${p.asset}) stands in a ${inRoad ? 'road' : 'building'} at ${cx.toFixed(1)},${cz.toFixed(1)}`);
      }
      // no solid prop in front of a door: once props collide, that would block the entrance
      const doorways = streetLayout(city).doorways;
      expect(doorways.some((d) => city.buildings.find((b) => b.id === d.buildingId)?.interior), 'walk-in buildings should have doorways too');
      for (const d of doorways) {
        const blocking = props.find((p) => p.asset !== 'street_lamp' && PROP_ASSETS[p.asset].collider && Math.hypot(p.x - d.x, p.z - d.z) < d.r);
        expect(!blocking, `${blocking?.id} (${blocking?.asset}) stands in front of the door of ${d.buildingId}`);
      }
    },
  },
  {
    name: 'prop physics: a car breaks a street lamp loose, it topples and comes to rest lying on the ground, and stands back up later',
    run: (h) => {
      const { prop, dir } = kerbProp(h, 'street_lamp');
      const body = h.sim.props.bodies.find((b) => b.id === prop.id)!;
      const v = h.sim.getLocalVehicle()!;
      v.pos = { x: prop.x + dir * 7, y: 0, z: prop.z };
      v.yaw = Math.atan2(-dir, 0);
      v.vel = { x: -dir * 12, y: 0, z: 0 };
      let before = 12;
      let after = 0;
      for (let t = 0; t < 60 && !body.knockedUntil; t++) {
        before = Math.hypot(v.vel.x, v.vel.z);
        h.wait(1 / 60);
        after = Math.hypot(v.vel.x, v.vel.z);
      }
      expect(body.knockedUntil > 0, `the car should knock ${prop.id} over`);
      expect(after >= before * 0.88, `knocking a lamp should cost little speed (${before.toFixed(1)} -> ${after.toFixed(1)} m/s)`);
      expect(!h.sim.props.solid().includes(body.box), 'a knocked-over lamp should not block anything');
      // it flies as a rigid body: topples, lands and settles lying down, never through the ground
      let deepest = 0;
      for (let t = 0; t < 8 * 60 && !body.rigid!.asleep; t++) {
        h.wait(1 / 60);
        for (const c of corners(body.rigid!)) deepest = Math.max(deepest, querySupportSurface(h.sim.city, c.x, c.z, c.y).y - c.y);
      }
      const lamp = body.rigid!;
      expect(lamp.asleep, 'the lamp should come to rest within 8 s');
      expect(lamp.pos.y < 1, `the lamp should end up lying down (its middle is ${lamp.pos.y.toFixed(2)} m up)`);
      expect(deepest < 0.05, `the lamp sank ${deepest.toFixed(2)} m into the ground`);
      const away = h.sim.city.spawns[0];
      h.cheatTeleport(away.x, away.z, away.baseY);
      h.wait(RESPAWN_SEC + 1);
      expect(body.knockedUntil === 0 && h.sim.props.solid().includes(body.box), 'the lamp should stand back up once its time is up');
    },
  },
  {
    name: 'prop collision: a phone booth stops a car (rigid props are never knocked over)',
    run: (h) => {
      const { prop, dir } = kerbProp(h, 'phone_booth');
      const body = h.sim.props.bodies.find((b) => b.id === prop.id)!;
      const v = h.sim.getLocalVehicle()!;
      const spec = VEHICLE_ARCHETYPES[v.archetype];
      v.pos = { x: prop.x + dir * 6, y: 0, z: prop.z };
      v.yaw = Math.atan2(-dir, 0);
      v.vel = { x: -dir * 5, y: 0, z: 0 };
      h.hold({ throttle: 0.4 }, 3);
      const gap = Math.abs(v.pos.x - prop.x) - (spec.length / 2 + (body.box.maxX - body.box.minX) / 2);
      expect(body.knockedUntil === 0, 'a phone booth should never be knocked over');
      expect(gap > -0.1, `the car should stop at the booth, not drive into it (overlap ${(-gap).toFixed(2)} m)`);
    },
  },
  {
    name: 'prop collision: a bench blocks the player on foot',
    run: (h) => {
      h.press('enter_exit');
      const { prop, dir } = kerbProp(h, 'bench');
      const body = h.sim.props.bodies.find((b) => b.id === prop.id)!;
      // walk along the sidewalk (out of the traffic) into the end of the bench
      h.cheatTeleport(prop.x, body.box.minZ - 3, prop.y);
      const me = h.sim.getLocalAgent();
      me.yaw = 0;
      h.hold({ throttle: 1 }, 2);
      const into = me.pos.z - body.box.minZ;
      expect(into < 0, `the player should stop at the bench, not walk through it (${into.toFixed(2)} m in)`);
    },
  },
];

function checkFreightDelivery(h: AgentHarness, archetype: 'van' | 'truck'): void {
  // Sedans can't carry bulk freight; a new career has to get a freight vehicle (cheat = stand-in for buying/borrowing one)
  h.press('enter_exit');
  const vehicleId = h.cheatGiveVehicle(archetype);
  arrived(h, vehicleId, { radius: 3 });
  h.press('enter_exit');
  expect(h.observe().vehicle?.id === vehicleId, 'did not get into the freight vehicle');
  h.sim.career.exposure = 3;
  // Exposure any crime on the way adds (the autopilot can clip a police cruiser in traffic), so the check below
  // isolates what the delivery itself does
  let crimeExposure = 0;
  const addCrimeHeat = h.sim.addCrimeHeat.bind(h.sim);
  h.sim.addCrimeHeat = (amount: number, reason: string) => {
    if (!h.sim.getLocalAgent().masked) crimeExposure += amount;
    addCrimeHeat(amount, reason);
  };
  h.menu('accept_freight');
  let o = h.observe();
  expect(o.job?.kind === 'pallet', `expected pallet job, got ${JSON.stringify(o.job)}`);
  arrived(h, 'job', { fast: true }); // drive to pickup
  h.press('enter_exit');
  o = h.observe();
  const pallet = nearestItem(o, 'freight_pallet');
  expect(pallet, 'pallet not spawned at pickup');
  arrived(h, pallet.id, { radius: 2 });
  h.press('interact');
  expect(h.observe().player.hands.some((s) => s.includes('Freight Pallet')), 'pallet not in hands');
  arrived(h, `rear:${vehicleId}`, { radius: 1.2 });
  h.press('interact'); // opens the trunk
  h.press('interact'); // loads the held pallet
  expect(h.sim.vehicles.find((v) => v.id === vehicleId)!.trunkSlots.length === 1, `pallet not loaded in trunk: ${h.observe().events}`);
  arrived(h, vehicleId, { radius: 2.5 });
  h.press('enter_exit');
  h.wait(0.2);
  expect(h.observe().job?.pickedUp, `pallet not registered as picked up: ${h.observe().events}`);
  const before = h.sim.career.cleanCash;
  if (archetype === 'truck') {
    const apron = resolveCityPlacementVec3(h.sim.city, 'freight_dock_bay');
    arrived(h, `${apron.x}, ${apron.z - 18}`, { radius: 3, timeoutSec: 240 });
  }
  arrived(h, 'job', { radius: 3, timeoutSec: 240 });
  // Stop polling at delivery so subsequent traffic does not hide the unload state.
  for (let i = 0; i < 30 && h.sim.career.activeFreightJob; i++) {
    h.hold({ handbrake: true }, 0.1);
  }
  expect(h.sim.vehicles.find((v) => v.id === vehicleId)!.trunkOpen, 'rear doors should open to unload');
  expect(h.sim.career.cleanCash > before, 'no freight payout');
  expect(h.sim.career.bankCash === 0, 'a job pays into the Wallet, not the Bank');
  expect(h.sim.career.activeFreightJob === null, 'job should be complete');
  const expected = Math.min(EXPOSURE_MAX, 3 + crimeExposure) - 1;
  expect(h.sim.career.exposure === expected, `legit work should lower Exposure by 1: ${h.sim.career.exposure} (expected ${expected})`);
}

function checkImpound(h: AgentHarness): void {
  const c = h.sim.career;
  const me = () => h.sim.getLocalAgent();
  const car = h.sim.getLocalVehicle()!;
  expect(car?.isPersonalOwned, 'should start in the crew sedan');
  car.health = Math.round(car.maxHealth * 0.6);
  const dented = car.health;
  h.cheatCash(0, 0);
  c.bankCash = 0;
  c.heat = 1;
  (h.sim as unknown as { triggerBusted(a: unknown): void }).triggerBusted(me());

  const lot = resolveCityPlacementVec3(h.sim.city, 'impound_lot');
  const desk = resolveCityPlacementVec3(h.sim.city, 'impound_counter');
  expect(car.impounded && Math.hypot(car.pos.x - lot.x, car.pos.z - lot.z) < 0.5, `the car should be in the impound lot, at ${car.pos.x},${car.pos.z}`);
  expect(car.health === dented, `no free repair: ${car.health} of ${car.maxHealth}`);
  expect(!me().vehicleId && car.driverId === null && Math.hypot(me().pos.x - desk.x, me().pos.z - desk.z) < 1, 'you should be walked out at the front desk');
  expect(h.observe().events.at(-1)?.includes('impounded'), `the bust message should mention the impound: ${h.observe().events.at(-1)}`);

  // the car won't open while it's impounded
  arrived(h, car.id, { radius: 2.5 });
  h.press('enter_exit');
  expect(!me().vehicleId && h.observe().events.at(-1)?.includes('impounded'), 'an impounded car should not open');

  // the fee is clean cash at the desk; with none, nothing happens
  h.cheatTeleport(desk.x, desk.z);
  expect(h.observe().prompt?.includes('impound fee'), `desk prompt: ${h.observe().prompt}`);
  h.press('interact');
  expect(car.impounded, 'no money, no release');
  c.bankCash = IMPOUND_FEE + 100;
  h.press('interact');
  expect(!car.impounded && c.bankCash === 100, `fee paid from the Bank: bank ${c.bankCash}`);

  arrived(h, car.id, { radius: 2.5 });
  h.press('enter_exit');
  expect(h.sim.getLocalVehicle()?.id === car.id, 'a released car can be driven away');

  // #78 review: a second impounded car never lands on a car already standing in the lot
  const gap = (a: { pos: { x: number; z: number } }, b: { pos: { x: number; z: number } }) => Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
  const bust = () => (h.sim as unknown as { triggerBusted(a: unknown): void }).triggerBusted(me());
  h.press('enter_exit'); // the released sedan stays in its bay, uncollected
  const vanId = h.cheatGiveVehicle('van');
  const van = h.sim.vehicles.find((v) => v.id === vanId)!;
  arrived(h, van.id, { radius: 2.5 });
  h.press('enter_exit');
  c.heat = 1;
  bust();
  expect(van.impounded && gap(van, car) > 5, `the van should take a free bay, ${gap(van, car).toFixed(1)} m from the sedan`);
  // drive the sedan off, get busted in it again: it must not land on the van
  arrived(h, car.id, { radius: 2.5 });
  h.press('enter_exit');
  h.cheatTeleport(desk.x + 40, desk.z);
  c.heat = 1;
  bust();
  expect(car.impounded && van.impounded && gap(car, van) > 5, `two impounded cars should not share a bay: ${gap(car, van).toFixed(1)} m apart`);
}

const filter = process.argv.slice(2).join(' ').toLowerCase();
let failed = 0;
for (const sc of scenarios.filter((s) => !filter || s.name.toLowerCase().includes(filter))) {
  const roomId = `scenario-${sc.name.length}`;
  const sim = sc.city ? new GameSimulation(roomId, undefined, sc.city()) : undefined;
  const h = new AgentHarness({ seed: sc.seed ?? 1337, roomId, sim });
  const t0 = Date.now();
  try {
    sc.run(h);
    console.log(`PASS  ${sc.name}  (${Math.round(h.sim.elapsedSec)}s sim, ${Date.now() - t0}ms)`);
  } catch (err) {
    failed++;
    const o = h.observe();
    console.log(`FAIL  ${sc.name}\n      ${err instanceof Error ? err.message : String(err)}`);
    console.log(`      at ${JSON.stringify(o.player.pos)} ${o.player.mode} inside=${o.player.inside} heat=${o.heat}`);
    console.log(`      recent events: ${h.sim.sandbox.eventLog.slice(0, 4).map((e) => e.text).join(' | ')}`);
  } finally {
    h.dispose();
  }
}
console.log(failed ? `\n${failed} scenario(s) failed.` : '\nAll scenarios passed.');
process.exit(failed ? 1 : 0);
