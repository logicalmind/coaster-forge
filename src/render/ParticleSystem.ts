/**
 * ParticleSystem — pooled GPU particles for the Milestone 4 diorama
 * (docs/SPEC.md §2/§4, AGENTS.md §2 Lane 2, §3 "Modern Toy-Box Diorama").
 *
 * Two fixed-capacity `THREE.InstancedMesh` pools (never reallocated):
 *  - `confetti`: a burst fired ONCE per successful `CoasterOperations.open()`
 *    by watching the locked `RideParticleView.openEventId` contract (0 → +1
 *    per open; NOT on close or stalled recovery). When the id increases, one
 *    pooled burst erupts above the entrance AND exit booth of the facility
 *    whose `rideId === openedRideId` from `getFacilityPositions()`.
 *  - `steam`: gentle continuous vapor rising from park stall roofs (burger
 *    steam + coloured drinks/restroom vapour), re-seeded whenever the stall
 *    roster changes.
 *
 * Milestone 6 (T6.2) adds two more bounded pools driven by the read-only
 * `BreakdownView` contract (`pollBreakdowns(view, dt)`):
 *  - `smoke`: dark soot puffs rising steadily from every active breakdown's
 *    locked `BreakdownStatus.position` burst origin;
 *  - `sparks`: short ballistic amber bursts at the same origin (electrical
 *    `safety_cutout` breaks spark more often; `restraints_stuck` smokes more
 *    heavily — both kinds always show BOTH effects). A fresh burst fires the
 *    moment a new status is first seen, then repeats on a fixed cadence while
 *    the status lives; when the status disappears emission stops and the
 *    pools drain naturally. Emission is strictly bounded by the fixed pool
 *    capacities and by the (contract-bounded) active-status count.
 *
 * Purity & budget:
 *  - Strictly READ-ONLY over `RideParticleView` / stall emitters; the pool
 *    state lives entirely in typed arrays + instance matrices.
 *  - No `Math.random` — a seeded LCG keeps bursts reproducible frame-to-frame
 *    across identical launches (mirrors the GuestRenderer convention).
 *  - Steady-state `step()` allocates nothing (scratch `Object3D`/`Color`).
 *  - `prefers-reduced-motion`: the constructor flag suppresses all new
 *    emissions (confetti bursts, steam and breakdown smoke/sparks);
 *    in-flight particles still retire cleanly so the pools drain to
 *    `count = 0`.
 *
 * `dispose()` releases every geometry, material and InstancedMesh buffer
 * exactly once.
 */

import * as THREE from 'three';
import type {
  BreakdownView,
  RideParticleView,
  StallType,
  WorldPoint,
} from '../core/types.ts';

// --- Pool budgets (fixed at construction; never grown) ------------------------
/** Total confetti instances available (≈5 bursts of two booths). */
const CONFETTI_CAPACITY = 320;
/** Confetti pieces emitted per booth per open event (×2 booths per event). */
const CONFETTI_PER_BURST = 64;
/** Confetti ballistic constants (world units, seconds). */
const CONFETTI_GRAVITY = 3.6;
const CONFETTI_DRAG = 0.6;
const CONFETTI_LIFE = 2.4;
/** Height above a booth roof where the burst erupts. */
const CONFETTI_ERUPT_Y = 1.35;

/** Steam instances available across all stall emitters. */
const STEAM_CAPACITY = 128;
/** Steam particles emitted per second per stall emitter. */
const STEAM_RATE = 4.5;
const STEAM_LIFE = 2.0;
const STEAM_RISE_SPEED = 0.34;

// --- M6 breakdown smoke/spark budgets (T6.2) ----------------------------------
/** Dark soot instances available across all active breakdowns. */
const SMOKE_CAPACITY = 96;
/** Base soot puffs per second per active breakdown (kind-scaled). */
const SMOKE_RATE = 5.0;
const SMOKE_LIFE = 1.7;
const SMOKE_RISE_SPEED = 0.5;
/** Sparks pool shared by every active breakdown. */
const SPARK_CAPACITY = 128;
/** Sparks per burst (kind-scaled below). */
const SPARKS_PER_BURST = 12;
const SPARK_GRAVITY = 6.5;
const SPARK_LIFE = 0.5;
/** Seconds between periodic spark bursts per active breakdown. */
const SPARK_SAFETY_INTERVAL = 0.8;
const SPARK_RESTRAINTS_INTERVAL = 1.6;

// --- Palette (toy-box festive colors on top of the AGENTS.md §3 accents) ------
const CONFETTI_COLORS: readonly number[] = [
  0x38bdf8, // sky accent
  0xfbbf24, // warm amber
  0xf472b6, // pink
  0x4ade80, // leaf green
  0xf8fafc, // near-white
];

/** Steam tint per stall kind (burger = white steam, others = cool vapour). */
const STEAM_COLORS: Readonly<Record<StallType, number>> = {
  burger: 0xfdf6ec,
  drinks: 0xd6f0fd,
  restroom: 0xd3f7f1,
};

/** Dark soot palette for breakdown smoke (near-black charcoal greys). */
const SMOKE_COLORS: readonly number[] = [0x3b4252, 0x2f3644, 0x4a5262];
/** Hot spark palette (electrical amber → white-hot). */
const SPARK_COLORS: readonly number[] = [0xfbbf24, 0xfde68a, 0xfff7cc];

/** One continuous steam/vapour emitter anchored above a stall roof. */
export interface SteamEmitter {
  /** World-space emission origin (stall tile centre at roof height). */
  readonly origin: WorldPoint;
  /** Stall kind, selects the vapour tint. */
  readonly kind: StallType;
}

/** Per-active-breakdown emission bookkeeping (bounded by status count). */
interface BreakdownEmitter {
  /** Fractional soot spawn accumulator (SMOKE_RATE-scaled). */
  smokeAccumulator: number;
  /** Countdown to the next periodic spark burst (seconds). */
  sparkTimer: number;
}

export interface ParticleSystemOptions {
  /**
   * When true (e.g. `prefers-reduced-motion: reduce`), no new particles are
   * emitted; existing ones still animate out and the pools stay empty.
   */
  readonly reducedMotion?: boolean;
}

/** Deterministic tiny LCG (no Math.random; same bursts for same launches). */
class Lcg {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  /** Next uniform in [0, 1). */
  next(): number {
    // Numerical Recipes constants (32-bit LCG).
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 4294967296;
  }
}

/** Fixed-size particle pool backed by one InstancedMesh. */
class ParticlePool {
  readonly mesh: THREE.InstancedMesh;

  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly spin: Float32Array;
  /** Per-particle base scale multiplier. */
  private readonly size: Float32Array;
  private alive = 0;

  private readonly capacity: number;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
    name: string,
  ) {
    this.capacity = capacity;
    this.px = new Float32Array(capacity);
    this.py = new Float32Array(capacity);
    this.pz = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.vz = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.spin = new Float32Array(capacity);
    this.size = new Float32Array(capacity);

    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.name = name;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    // Material colours are white so per-instance tints read predictably.
    this.color.setHex(0xffffff);
    for (let i = 0; i < capacity; i++) this.mesh.setColorAt(i, this.color);
  }

  /** True while at least one particle is alive (frame-loop budget guard). */
  get hasLiveParticles(): boolean {
    return this.alive > 0;
  }

  /**
   * Spawn one particle into a free slot (oldest slot is reused when the pool
   * is saturated, which only over-visualises over-budget bursts).
   */
  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size: number, spin: number, colorHex: number,
  ): void {
    const i = this.alive < this.capacity ? this.alive : 0;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.spin[i] = spin;
    this.size[i] = size;
    this.color.setHex(colorHex);
    this.mesh.setColorAt(i, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (i === this.alive) this.alive += 1;
  }

  /**
   * Integrate every live particle with `integrate` mutating its kinematics,
   * and write its instance matrix through `place`. Dead particles are
   * swap-compacted so `mesh.count === alive`.
   */
  step(
    dt: number,
    integrate: (p: ParticleKinematics, dt: number) => boolean,
    place: (p: ParticleKinematics, dummy: THREE.Object3D) => void,
  ): void {
    let i = 0;
    while (i < this.alive) {
      const kin: ParticleKinematics = {
        x: this.px[i], y: this.py[i], z: this.pz[i],
        vx: this.vx[i], vy: this.vy[i], vz: this.vz[i],
        age: this.age[i] + dt, life: this.life[i],
        spin: this.spin[i], size: this.size[i],
      };
      const keep = integrate(kin, dt) && kin.age < kin.life;
      if (!keep) {
        // Swap the last live particle into slot i and retry it.
        const last = this.alive - 1;
        this.px[i] = this.px[last];
        this.py[i] = this.py[last];
        this.pz[i] = this.pz[last];
        this.vx[i] = this.vx[last];
        this.vy[i] = this.vy[last];
        this.vz[i] = this.vz[last];
        this.age[i] = this.age[last];
        this.life[i] = this.life[last];
        this.spin[i] = this.spin[last];
        this.size[i] = this.size[last];
        if (this.mesh.instanceColor) {
          // Carry the swapped particle's colour forward (stride 3 floats).
          const arr = this.mesh.instanceColor.array as Float32Array;
          arr[i * 3] = arr[last * 3];
          arr[i * 3 + 1] = arr[last * 3 + 1];
          arr[i * 3 + 2] = arr[last * 3 + 2];
          this.mesh.instanceColor.needsUpdate = true;
        }
        this.alive -= 1;
        continue;
      }
      this.px[i] = kin.x;
      this.py[i] = kin.y;
      this.pz[i] = kin.z;
      this.vx[i] = kin.vx;
      this.vy[i] = kin.vy;
      this.vz[i] = kin.vz;
      this.age[i] = kin.age;

      this.dummy.position.set(kin.x, kin.y, kin.z);
      this.dummy.rotation.set(kin.age * kin.spin, kin.age * kin.spin * 0.7, kin.spin);
      place(kin, this.dummy);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      i += 1;
    }

    this.mesh.count = this.alive;
    this.mesh.visible = this.alive > 0;
    if (this.alive > 0) this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.dispose();
  }
}

/** Mutable scratch state handed to a pool's integrate/place callbacks. */
interface ParticleKinematics {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number; life: number; spin: number; size: number;
}

export class ParticleSystem {
  readonly group = new THREE.Group();

  private readonly confetti: ParticlePool;
  private readonly steam: ParticlePool;
  private readonly smoke: ParticlePool;
  private readonly sparks: ParticlePool;
  private readonly confettiGeometry: THREE.BoxGeometry;
  private readonly steamGeometry: THREE.SphereGeometry;
  private readonly smokeGeometry: THREE.SphereGeometry;
  private readonly sparkGeometry: THREE.BoxGeometry;
  private readonly confettiMaterial: THREE.MeshStandardMaterial;
  private readonly steamMaterial: THREE.MeshStandardMaterial;
  private readonly smokeMaterial: THREE.MeshStandardMaterial;
  private readonly sparkMaterial: THREE.MeshStandardMaterial;

  /** Reduced motion: no new emissions; in-flight particles still retire. */
  private readonly reducedMotion: boolean;

  /** Cached `openEventId` (-1 = never seen the view yet; seed on first poll). */
  private lastOpenEventId = -1;

  /** Live steam emitters + per-emitter fractional spawn accumulators. */
  private emitters: SteamEmitter[] = [];
  private emitterAccumulators: number[] = [];

  /**
   * Active breakdown emission state keyed by `rideKind:rideId`. Seeded without
   * emission on first contact (joining a live park never replays historical
   * bursts); a NEW status key erupts once immediately, then trickles.
   */
  private readonly breakdownEmitters = new Map<string, BreakdownEmitter>();
  /** False until the first `pollBreakdowns` call (seed-on-first-contact). */
  private breakdownsSeeded = false;

  private readonly rng = new Lcg(0x5eed1a3e);

  constructor(options?: ParticleSystemOptions) {
    this.reducedMotion = options?.reducedMotion === true;
    this.group.name = 'particles';

    // --- Confetti: thin matte confetti squares (no shadows — too small) -----
    this.confettiGeometry = new THREE.BoxGeometry(0.07, 0.014, 0.07);
    this.confettiMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.6,
      metalness: 0.05,
    });
    this.confetti = new ParticlePool(
      this.confettiGeometry,
      this.confettiMaterial,
      CONFETTI_CAPACITY,
      'particles.confetti',
    );

    // --- Steam: translucent puffs that rise, swell and fade out -------------
    this.steamGeometry = new THREE.SphereGeometry(0.055, 6, 5);
    this.steamMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    this.steam = new ParticlePool(
      this.steamGeometry,
      this.steamMaterial,
      STEAM_CAPACITY,
      'particles.steam',
    );

    // --- M6 smoke: dark soot puffs rising off a broken-down ride -------------
    this.smokeGeometry = new THREE.SphereGeometry(0.1, 6, 5);
    this.smokeMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff, // per-instance charcoal tints
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.smoke = new ParticlePool(
      this.smokeGeometry,
      this.smokeMaterial,
      SMOKE_CAPACITY,
      'particles.smoke',
    );

    // --- M6 sparks: tiny hot shards flung from the fault origin --------------
    this.sparkGeometry = new THREE.BoxGeometry(0.035, 0.035, 0.035);
    this.sparkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff, // per-instance amber/white-hot tints
      roughness: 0.4,
      metalness: 0.0,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.8,
    });
    this.sparks = new ParticlePool(
      this.sparkGeometry,
      this.sparkMaterial,
      SPARK_CAPACITY,
      'particles.sparks',
    );

    this.group.add(
      this.confetti.mesh,
      this.steam.mesh,
      this.smoke.mesh,
      this.sparks.mesh,
    );
  }

  // ---------------------------------------------------------------------------
  // Confetti — RideParticleView open-event contract
  // ---------------------------------------------------------------------------

  /**
   * Poll `view.openEventId`; when it grows past the cached id, emit ONE burst
   * at the entrance and exit booths of the facility matching `openedRideId`,
   * then cache the new id (locked contract in `src/core/types.ts` T4.0).
   * Read-only; safe to call every frame.
   * @returns true when a burst was emitted.
   */
  pollOpenEvents(view: RideParticleView): boolean {
    const id = view.openEventId;
    if (this.lastOpenEventId < 0) {
      // First contact: seed the cache so joining a live park never replays a
      // historical open event.
      this.lastOpenEventId = id;
      return false;
    }
    if (!(id > this.lastOpenEventId)) return false;
    this.lastOpenEventId = id;
    if (this.reducedMotion) return false;

    const rideId = view.openedRideId;
    if (rideId === null) return false;
    let emitted = false;
    for (const facility of view.getFacilityPositions()) {
      if (facility.rideId !== rideId) continue;
      this.emitConfettiBurst(facility.entrance);
      this.emitConfettiBurst(facility.exit);
      emitted = true;
    }
    return emitted;
  }

  /** One upward confetti fountain at a booth's world position. */
  private emitConfettiBurst(booth: WorldPoint): void {
    for (let i = 0; i < CONFETTI_PER_BURST; i++) {
      const angle = this.rng.next() * Math.PI * 2;
      const spread = 0.35 + this.rng.next() * 0.75;
      const up = 2.0 + this.rng.next() * 1.6;
      this.confetti.spawn(
        booth.x + (this.rng.next() - 0.5) * 0.12,
        booth.y + CONFETTI_ERUPT_Y,
        booth.z + (this.rng.next() - 0.5) * 0.12,
        Math.cos(angle) * spread,
        up,
        Math.sin(angle) * spread,
        CONFETTI_LIFE * (0.7 + this.rng.next() * 0.5),
        0.7 + this.rng.next() * 0.7,
        2 + this.rng.next() * 7,
        CONFETTI_COLORS[(this.rng.next() * CONFETTI_COLORS.length) | 0],
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Breakdown smoke & sparks — BreakdownView contract (M6, T6.2)
  // ---------------------------------------------------------------------------

  /**
   * Poll the read-only active-breakdown statuses and emit BOUNDED dark smoke
   * + spark effects at each locked `BreakdownStatus.position` burst origin.
   * Both failure kinds show both effects: `safety_cutout` crackles sparks
   * more often with lighter smoke; `restraints_stuck` belches heavier smoke
   * with crackles at half the rate. A status first seen on a LIVE poll erupts
   * once immediately (smoke puff + spark burst), then trickles on cadence;
   * vanished statuses simply stop emitting (their pools drain naturally).
   * Read-only; safe to call every frame. Reduced motion records the roster
   * but emits nothing.
   * @returns true when any particle was emitted this poll.
   */
  pollBreakdowns(view: BreakdownView, dt: number): boolean {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const statuses = view.getBreakdownStatuses();

    // Live-key set for GC of finished breakdowns.
    const liveKeys = new Set<string>();
    let emitted = false;

    for (const status of statuses) {
      const key = `${status.rideKind}:${status.rideId}`;
      liveKeys.add(key);
      let emitter = this.breakdownEmitters.get(key);
      if (!emitter) {
        emitter = {
          smokeAccumulator: 0,
          sparkTimer:
            status.kind === 'safety_cutout'
              ? SPARK_SAFETY_INTERVAL
              : SPARK_RESTRAINTS_INTERVAL,
        };
        this.breakdownEmitters.set(key, emitter);
        if (this.breakdownsSeeded && !this.reducedMotion) {
          // Fresh breakdown: one immediate crackle + soot puff at the origin.
          this.emitSparkBurst(status.position, status.kind === 'safety_cutout' ? 16 : 8);
          this.emitSmokePuff(status.position);
          emitted = true;
        }
      }
      if (this.reducedMotion || step === 0) continue;

      const safety = status.kind === 'safety_cutout';
      // Continuous dark smoke (restraints smoke harder).
      const rate = SMOKE_RATE * (safety ? 0.6 : 1.25);
      const budget = emitter.smokeAccumulator + rate * step;
      let whole = Math.floor(budget);
      emitter.smokeAccumulator = budget - whole;
      while (whole-- > 0) {
        this.emitSmokePuff(status.position);
        emitted = true;
      }
      // Periodic spark crackle (safety cutouts crackle twice as often).
      emitter.sparkTimer -= step;
      if (emitter.sparkTimer <= 0) {
        emitter.sparkTimer = safety ? SPARK_SAFETY_INTERVAL : SPARK_RESTRAINTS_INTERVAL;
        this.emitSparkBurst(status.position, safety ? SPARKS_PER_BURST : SPARKS_PER_BURST / 2);
        emitted = true;
      }
    }

    // Drop trackers for resolved breakdowns (particles retire on their own).
    if (this.breakdownEmitters.size > liveKeys.size) {
      for (const key of this.breakdownEmitters.keys()) {
        if (!liveKeys.has(key)) this.breakdownEmitters.delete(key);
      }
    }
    this.breakdownsSeeded = true;
    return emitted;
  }

  /** One dark soot puff rising from a breakdown origin. */
  private emitSmokePuff(origin: WorldPoint): void {
    this.smoke.spawn(
      origin.x + (this.rng.next() - 0.5) * 0.16,
      origin.y + 0.04 + this.rng.next() * 0.08,
      origin.z + (this.rng.next() - 0.5) * 0.16,
      (this.rng.next() - 0.5) * 0.08,
      SMOKE_RISE_SPEED * (0.75 + this.rng.next() * 0.5),
      (this.rng.next() - 0.5) * 0.08,
      SMOKE_LIFE * (0.75 + this.rng.next() * 0.5),
      0.7 + this.rng.next() * 0.7,
      (this.rng.next() - 0.5) * 0.8,
      SMOKE_COLORS[(this.rng.next() * SMOKE_COLORS.length) | 0],
    );
  }

  /** One short amber spark crackle at a breakdown origin. */
  private emitSparkBurst(origin: WorldPoint, count: number): void {
    const shots = Math.max(1, Math.round(count));
    for (let i = 0; i < shots; i++) {
      const angle = this.rng.next() * Math.PI * 2;
      const spread = 0.6 + this.rng.next() * 1.1;
      this.sparks.spawn(
        origin.x + (this.rng.next() - 0.5) * 0.08,
        origin.y + 0.06 + this.rng.next() * 0.1,
        origin.z + (this.rng.next() - 0.5) * 0.08,
        Math.cos(angle) * spread,
        1.4 + this.rng.next() * 1.8,
        Math.sin(angle) * spread,
        SPARK_LIFE * (0.6 + this.rng.next() * 0.7),
        0.6 + this.rng.next() * 0.8,
        6 + this.rng.next() * 10,
        SPARK_COLORS[(this.rng.next() * SPARK_COLORS.length) | 0],
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Steam — stall roof vapour
  // ---------------------------------------------------------------------------

  /**
   * Replace the steam emitter roster (called when the stall list changes).
   * Emitters are copied defensively; accumulators restart.
   */
  setSteamEmitters(emitters: readonly SteamEmitter[]): void {
    this.emitters = emitters.slice();
    this.emitterAccumulators = new Array<number>(this.emitters.length).fill(0);
  }

  private spawnSteamFor(emitter: SteamEmitter): void {
    const jitter = 0.12;
    this.steam.spawn(
      emitter.origin.x + (this.rng.next() - 0.5) * jitter,
      emitter.origin.y + this.rng.next() * 0.06,
      emitter.origin.z + (this.rng.next() - 0.5) * jitter,
      (this.rng.next() - 0.5) * 0.05,
      STEAM_RISE_SPEED * (0.8 + this.rng.next() * 0.4),
      (this.rng.next() - 0.5) * 0.05,
      STEAM_LIFE * (0.8 + this.rng.next() * 0.4),
      0.8 + this.rng.next() * 0.6,
      (this.rng.next() - 0.5) * 0.6,
      STEAM_COLORS[emitter.kind] ?? 0xffffff,
    );
  }

  // ---------------------------------------------------------------------------
  // Frame step
  // ---------------------------------------------------------------------------

  /**
   * Advance every live particle and refresh instance matrices. Call once per
   * rendered frame with the same clamped `dt` the renderer uses.
   */
  step(dt: number): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;

    // Emit steam before integrating so new puffs move on their first frame.
    if (!this.reducedMotion && step > 0) {
      for (let e = 0; e < this.emitters.length; e++) {
        const budget = (this.emitterAccumulators[e] ?? 0) + STEAM_RATE * step;
        let whole = Math.floor(budget);
        this.emitterAccumulators[e] = budget - whole;
        while (whole-- > 0) this.spawnSteamFor(this.emitters[e]);
      }
    }

    if (
      step === 0 &&
      !this.confetti.hasLiveParticles &&
      !this.steam.hasLiveParticles &&
      !this.smoke.hasLiveParticles &&
      !this.sparks.hasLiveParticles
    ) {
      return;
    }

    // Confetti: ballistic with light drag; shrinks over its final 30%.
    this.confetti.step(
      step,
      (p, dt) => {
        p.vy -= CONFETTI_GRAVITY * dt;
        const damp = 1 - CONFETTI_DRAG * dt;
        p.vx *= damp;
        p.vz *= damp;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        return p.vy > -12; // ignore terminal sill; dies by lifetime anyway
      },
      (p, dummy) => {
        const fade = 1 - Math.max(0, (p.age / p.life - 0.7) / 0.3);
        dummy.scale.setScalar(p.size * (0.35 + 0.65 * fade));
      },
    );

    // Steam: buoyant rise, swells while fading (opacity is per-material, so
    // the end-of-life shrink sells the fade).
    this.steam.step(
      step,
      (p, dt) => {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        return true;
      },
      (p, dummy) => {
        const t = p.age / p.life;
        const swell = 1 + t * 1.6;
        const fade = t > 0.75 ? Math.max(0, (1 - t) / 0.25) : 1;
        dummy.scale.setScalar(p.size * swell * (0.4 + 0.6 * fade));
      },
    );

    // Smoke (M6): like steam but darker, quicker and with a stronger early
    // swell so the column reads as soot rather than kitchen vapour.
    this.smoke.step(
      step,
      (p, dt) => {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy *= 1 - 0.25 * dt; // gentle buoyancy decay
        return true;
      },
      (p, dummy) => {
        const t = p.age / p.life;
        const swell = 1 + t * 2.1;
        const fade = t > 0.6 ? Math.max(0, (1 - t) / 0.4) : 1;
        dummy.scale.setScalar(p.size * swell * (0.35 + 0.65 * fade));
      },
    );

    // Sparks (M6): light ballistic shards that shrink out over ≤0.5 s.
    this.sparks.step(
      step,
      (p, dt) => {
        p.vy -= SPARK_GRAVITY * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        return true;
      },
      (p, dummy) => {
        const fade = 1 - p.age / p.life;
        dummy.scale.setScalar(p.size * (0.25 + 0.75 * fade));
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    this.group.clear();
    this.confetti.dispose();
    this.steam.dispose();
    this.smoke.dispose();
    this.sparks.dispose();
    this.confettiGeometry.dispose();
    this.steamGeometry.dispose();
    this.smokeGeometry.dispose();
    this.sparkGeometry.dispose();
    this.confettiMaterial.dispose();
    this.steamMaterial.dispose();
    this.smokeMaterial.dispose();
    this.sparkMaterial.dispose();
    this.emitters = [];
    this.emitterAccumulators = [];
    this.breakdownEmitters.clear();
  }
}
