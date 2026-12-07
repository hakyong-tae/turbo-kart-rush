/**
 * Kart - arcade physics (Mario Kart style), visuals animation, and the
 * KartState contract. Physics runs at FIXED_DT via `update`; visual-only
 * animation runs at render rate via `updateVisuals`.
 *
 * Model: a scalar forward speed along a "movement direction" (heading + slip),
 * plus a lateral slide velocity and a free-body vertical velocity. The ground is
 * a one-sided constraint with a small sticky zone so hill crests launch the kart
 * naturally when the road curves down faster than gravity.
 */
import * as THREE from 'three';
import type {
  BoostSource,
  CharacterDef,
  IKart,
  ITrack,
  InputState,
  ItemType,
  KartState,
  SurfaceQuery,
  NetKartPose,
 ExhaustAnchor, WeightClass } from '../core/types';
import { createEmptyInput } from '../core/types';
import { events } from '../core/events';
import { BASE_TOP_SPEED, GRAVITY, KART_RADIUS } from '../core/constants';
import { TAU, clamp, clamp01, damp, lerp, smoothstep, wrapAngle, angleDelta } from '../core/math';
import { buildKartModel, type KartModelPartsEx, setAfterburner } from './KartModel';
import { SlipstreamTracker, type SlipstreamHost } from './assists/slipstream';
import { startMagnet, updateMagnet, type MagnetHost } from './assists/magnet';
import type { KartCosmetics } from '../core/cosmetics';
import { BALANCE } from '../core/balance';

// --- tuning ------------------------------------------------------------------
// Feel constants live in src/core/balance.ts (read every frame so console edits apply live).
const B = BALANCE;
const WALL_MARGIN = KART_RADIUS * 0.6;
/** Ground sticky zone: within this height above the road we count as grounded. */
const GROUND_STICK = 0.12;
/** Relative upward velocity above which we always count as airborne (hops). */
const GROUND_LAUNCH_VY = 1.0;
const ACCENT_EMISSIVE = 0.32;
const DRIFT_STAGE_COLORS: readonly number[] = [0, 0x4db8ff, 0xffa53d, 0xd46bff];

// --- scratch (no per-step allocations) ---------------------------------------
const UP = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _impulse = new THREE.Vector3();
const _contact = new THREE.Vector3();
const _qYaw = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _query: SurfaceQuery = {
  t: 0,
  surface: 'road',
  groundY: 0,
  groundNormal: new THREE.Vector3(0, 1, 0),
  lateral: 0,
  halfWidth: 6,
  wallHalfWidth: 7,
  tangent: new THREE.Vector3(0, 0, -1),
  binormal: new THREE.Vector3(1, 0, 0),
  center: new THREE.Vector3(),
};

/** Largest correction the model will absorb rather than show; beyond this the kart really moved. */
const NET_SMOOTH_MAX = 2.5;
const NET_SMOOTH_RATE = 10;

function approachZero(v: number, step: number): number {
  if (v > 0) return Math.max(0, v - step);
  if (v < 0) return Math.min(0, v + step);
  return 0;
}


/**
 * A complete physics save of one kart: everything `update` reads, and nothing it only draws.
 *
 * This exists for network rollback. A client that disagrees with the host has to put its kart
 * back the way it was at the tick the host is talking about and drive it forward again, and the
 * networked pose alone cannot do that — lateral velocity, slip, vertical speed, ground contact
 * and the drift and boost timers are all absent from it, and starting a replay without them
 * lands the kart in a state neither machine ever occupied.
 *
 * `state` is copied field by field so new members of KartState are carried without anyone having
 * to remember this file; `character` is shared rather than copied because it never changes.
 */
export interface KartSave {
  state: Record<string, unknown>;
  numbers: Float64Array;
  flags: boolean[];
  groundNormal: THREE.Vector3;
  collisionCooldown: Float32Array;
  slipstream: [number, WeightClass | null];
}

export function createKartSave(): KartSave {
  return {
    state: {},
    numbers: new Float64Array(11),
    flags: [false, false, false, false],
    groundNormal: new THREE.Vector3(0, 1, 0),
    collisionCooldown: new Float32Array(32),
    slipstream: [0, null],
  };
}

function copyState(from: Record<string, unknown>, to: Record<string, unknown>): void {
  for (const key in from) {
    const v = from[key];
    if (key === 'character') {
      to[key] = v;
    } else if (v instanceof THREE.Vector3) {
      const dst = to[key];
      if (dst instanceof THREE.Vector3) dst.copy(v);
      else to[key] = v.clone();
    } else if (v instanceof THREE.Quaternion) {
      const dst = to[key];
      if (dst instanceof THREE.Quaternion) dst.copy(v);
      else to[key] = v.clone();
    } else {
      to[key] = v;
    }
  }
}

export class Kart implements IKart {
  readonly state: KartState;
  readonly object: THREE.Group;
  /** The look currently worn. Read by the results screen; empty means the character's default. */
  cosmetics: KartCosmetics = {};
  readonly input: InputState = createEmptyInput();

  private readonly parts: KartModelPartsEx;
  private readonly exhaustAnchors: ExhaustAnchor[];
  private overchargeEmitted = false;
  private neonTinted = false;
  private readonly slipstream = new SlipstreamTracker();
  /** Adapter the assist modules (slipstream / magnet) drive the kart through. Allocated once. */
  private readonly assistHost: MagnetHost & SlipstreamHost;
  /** Model root; receives visual-only offsets. `object` always equals the physics pose. */
  private readonly visual: THREE.Group;

  // --- physics internals -------------------------------------------------------
  private lateralVel = 0;
  private vy = 0;
  private freeY = 0;
  private slip = 0;
  private groundVy = 0;
  private lastGroundY = 0;
  private hasGroundSample = false;
  private readonly groundNormal = new THREE.Vector3(0, 1, 0);
  private absCharge = 0;
  private hopTimer = 0;
  private prevDriftHeld = false;
  /** Dropped well below the road while over a void (a gap, or off a cliff edge): keep falling. */
  private fellBelow = false;
  /** One trick per flight: set when it is thrown, cleared on landing. */
  private trickThrown = false;
  private padCooldown = 0;
  private wallCooldown = 0;
  private readonly collisionCooldown = new Float32Array(32);
  private frozenThrottleTime = 0;
  private disposed = false;

  // --- visual internals --------------------------------------------------------
  private time = 0;
  private visYawOffset = 0;
  private visRoll = 0;
  private visPitch = 0;
  private visSquash = 0;
  private visSquashVel = 0;
  private visShrink = 1;
  private visUnderglow = 1;
  private visSquishY = 1;
  private visGlow = 0;
  private visHeadYaw = 0;
  private visHeadLean = 0;
  private accelEst = 0;
  private prevSpeedVis = 0;
  private pendingLandImpact = 0;
  /** Position error absorbed from a network correction, decayed away over a few frames. */
  private readonly netSmooth = new THREE.Vector3();
  /** Last frame's spin-out hop, so a correction applied between frames keeps it. */
  private visSpinHop = 0;
  private pendingHop = false;
  private starVisualActive = false;
  private accentStage = -1;

  constructor(id: number, character: CharacterDef, isPlayer: boolean, cosmetics?: KartCosmetics) {
    this.state = {
      id,
      isPlayer,
      character,
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      velocity: new THREE.Vector3(),
      speed: 0,
      heading: 0,
      steerVisual: 0,
      isDrifting: false,
      driftDirection: 0,
      driftCharge: 0,
      driftStage: 0,
      isBoosting: false,
      boostTimer: 0,
      boostStrength: 0,
      isAirborne: false,
      airTime: 0,
      isHopping: false,
      isSpinning: false,
      spinTimer: 0,
      isSquished: false,
      squishTimer: 0,
      isInvincible: false,
      starTimer: 0,
      isShrunk: false,
      shrinkTimer: 0,
      isFrozen: false,
      draftCharge: 0,
      isDrafting: false,
      magnetTargetId: -1,
      magnetTimer: 0,
      startCharge: 0,
      onGrid: false,
      trickTimer: 0,
      overdriveTimer: 0,
      lap: 0,
      checkpointIndex: 0,
      trackT: 0,
      raceProgress: 0,
      place: id + 1,
      finished: false,
      finishTime: 0,
      wrongWay: false,
      item: 'none',
      itemCount: 0,
      itemRouletteActive: false,
      surface: 'road',
      wheelSpin: 0,
    };
    this.assistHost = {
      state: this.state,
      baseTopSpeed: () => this.baseTopSpeed(),
      applyBoost: (strength, duration, source) => this.applyBoost(strength, duration, source),
      cancelDrift: () => this.endDrift(false),
      getLateralVel: () => this.lateralVel,
      setLateralVel: (v) => {
        this.lateralVel = v;
      },
    };
    this.parts = buildKartModel(character, cosmetics);
    this.exhaustAnchors = this.parts.exhausts.map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3(0, 0, 1) }));
    this.visual = this.parts.root;
    this.object = new THREE.Group();
    this.object.name = `kart-${id}-${character.id}`;
    this.object.add(this.visual);
    // Outside `visual` on purpose: the road glow follows the chassis, not the body's roll and squash.
    this.object.add(this.parts.underglow.mesh);
    this.object.add(this.parts.contactShadow.mesh);
    // Announced even when empty: the FX and audio caches key on kart id, and a fresh kart in that
    // slot must clear whatever the last race's owner was wearing.
    this.cosmetics = cosmetics ?? {};
    events.emit('kart:cosmetics', { kartId: id, cos: this.cosmetics });
  }

  // ===========================================================================
  // IKart
  // ===========================================================================

  setInput(input: InputState): void {
    const i = this.input;
    i.throttle = clamp01(input.throttle);
    i.brake = clamp01(input.brake);
    i.steer = clamp(input.steer, -1, 1);
    i.drift = input.drift;
    i.useItem = input.useItem;
    i.useItemHeld = input.useItemHeld;
    i.lookBack = input.lookBack;
    i.pause = input.pause;
    i.confirm = input.confirm;
    i.back = input.back;
    i.menuUp = input.menuUp;
    i.menuDown = input.menuDown;
    i.menuLeft = input.menuLeft;
    i.menuRight = input.menuRight;
  }

  update(dt: number, track: ITrack, others: readonly IKart[]): void {
    if (dt <= 0 || this.disposed) return;
    const s = this.state;

    this.tickTimers(dt);
    this.syncFromVelocity();

    if (s.isFrozen) {
      s.speed = 0;
      this.lateralVel = 0;
      this.slip = 0;
      // Only the start grid charges a launch. Held for a respawn, the throttle does nothing.
      this.frozenThrottleTime = s.onGrid && this.input.throttle > 0.5 ? this.frozenThrottleTime + dt : 0;
      s.startCharge = this.frozenThrottleTime;
      if (s.onGrid && !this.overchargeEmitted && this.frozenThrottleTime >= B.race.startSpinoutHold) {
        this.overchargeEmitted = true;
        events.emit('kart:startOvercharge', { kartId: s.id });
      }
      s.steerVisual = damp(s.steerVisual, this.input.steer, 10, dt);
      this.vy -= GRAVITY * dt;
      this.freeY += this.vy * dt;
      this.composeVelocity();
      this.resolveTrack(dt, track);
      this.syncFromVelocity();
      this.writeQuaternion();
      return;
    }

    this.slipstream.update(this.assistHost, others, dt);
    const top = this.topSpeed();
    const canControl = !s.isSpinning;

    s.steerVisual = damp(s.steerVisual, canControl ? this.input.steer : 0, 12, dt);

    const magnet = updateMagnet(this.assistHost, others, dt);
    if (!magnet) {
      this.updateSpeed(dt, top, canControl);
      this.updateHopDrift(dt, canControl);
      this.updateYaw(dt, canControl);
    }

    // Drift slide: movement direction lags the heading (kart slides outward).
    // Increasing heading turns left, so a right drift (+1) needs a positive slip.
    const slipTarget = s.isDrifting
      ? s.driftDirection * B.drift.slipMax * (0.75 + 0.25 * clamp01(this.input.steer * s.driftDirection))
      : 0;
    this.slip = damp(this.slip, slipTarget, s.isDrifting ? 5 : 7, dt);

    // Lateral grip.
    if (!s.isAirborne) {
      const grip = s.surface === 'offroad' ? B.kart.lateralGripOffroad : s.surface === 'ice' ? B.track.iceGrip : B.kart.lateralGripRoad;
      this.lateralVel = damp(this.lateralVel, 0, grip, dt);
    }

    // Free-body vertical motion (ground constraint applied in resolveTrack).
    this.vy -= GRAVITY * dt;
    this.freeY += this.vy * dt;

    this.composeVelocity();
    s.position.x += s.velocity.x * dt;
    s.position.z += s.velocity.z * dt;

    this.resolveTrack(dt, track);
    this.resolveKarts(others);

    this.syncFromVelocity();
    this.writeQuaternion();
  }

  updateVisuals(dt: number): void {
    if (this.disposed) return;
    dt = clamp(dt, 0, 0.1);
    const s = this.state;
    const p = this.parts;
    this.time += dt;

    this.object.position.copy(s.position);
    this.object.quaternion.copy(s.quaternion);

    // Longitudinal acceleration estimate for pitch / driver lean.
    if (dt > 1e-4) {
      const accel = (s.speed - this.prevSpeedVis) / dt;
      this.accelEst = damp(this.accelEst, clamp(accel, -30, 40), 6, dt);
    }
    this.prevSpeedVis = s.speed;

    // Wheels.
    const wheelRadius = p.wheelRadii[0] || 0.2;
    s.wheelSpin += (s.speed / wheelRadius) * dt;
    if (s.wheelSpin > TAU) s.wheelSpin -= TAU;
    else if (s.wheelSpin < 0) s.wheelSpin += TAU;
    const wheels = p.wheels;
    for (let i = 0; i < wheels.length; i++) wheels[i].rotation.x = -s.wheelSpin * (wheelRadius / (p.wheelRadii[i] || wheelRadius));
    const steerAngle = -s.steerVisual * 0.42;
    const front = p.frontWheels;
    for (let i = 0; i < front.length; i++) front[i].rotation.y = steerAngle;
    p.steeringWheel.rotation.z = -s.steerVisual * 1.2;

    // Body yaw offset / roll / pitch.
    const speedRatio = clamp01(Math.abs(s.speed) / BASE_TOP_SPEED);
    const yawTarget = s.isDrifting ? -s.driftDirection * 0.16 : 0;
    this.visYawOffset = damp(this.visYawOffset, yawTarget, 6, dt);
    const rollTarget = s.steerVisual * 0.06 * speedRatio + (s.isDrifting ? s.driftDirection * 0.05 : 0);
    this.visRoll = damp(this.visRoll, rollTarget, 8, dt);
    let pitchTarget = clamp(this.accelEst * 0.008, -0.08, 0.06);
    if (s.isAirborne) pitchTarget += clamp(s.velocity.y * 0.035, -0.3, 0.3);
    this.visPitch = damp(this.visPitch, pitchTarget, 6, dt);

    // Spin-out tumble.
    let spinYaw = 0;
    let spinHop = 0;
    if (s.isSpinning) {
      const prog = clamp01(1 - s.spinTimer / B.status.spinDuration);
      const eased = 1 - (1 - prog) * (1 - prog);
      spinYaw = eased * TAU;
      spinHop = Math.sin(prog * Math.PI) * 0.22;
    }

    // Squash & stretch spring (hop / landing).
    if (this.pendingHop) {
      this.visSquashVel += 2.2;
      this.pendingHop = false;
    }
    if (this.pendingLandImpact > 0) {
      this.visSquashVel -= Math.min(4, this.pendingLandImpact * 0.7);
      this.pendingLandImpact = 0;
    }
    this.visSquashVel += (-180 * this.visSquash - 14 * this.visSquashVel) * dt;
    this.visSquash = clamp(this.visSquash + this.visSquashVel * dt, -0.35, 0.35);
    const sy = 1 + this.visSquash;
    const sxz = 1 - this.visSquash * 0.5;

    // Squish / shrink.
    this.visSquishY = damp(this.visSquishY, s.isSquished ? 0.35 : 1, 12, dt);
    const squishXZ = 1 + (1 - this.visSquishY) * 0.45;
    this.visShrink = damp(this.visShrink, s.isShrunk ? 0.55 : 1, 8, dt);

    const v = this.visual;
    v.scale.set(sxz * squishXZ * this.visShrink, sy * this.visSquishY * this.visShrink, sxz * squishXZ * this.visShrink);
    // Network corrections are carried by the model, not the physics, and fade in about 150 ms.
    const keep = Math.exp(-NET_SMOOTH_RATE * dt);
    this.netSmooth.multiplyScalar(keep);
    if (this.netSmooth.lengthSq() < 1e-6) this.netSmooth.set(0, 0, 0);
    this.visSpinHop = spinHop;
    v.position.set(this.netSmooth.x, spinHop + this.netSmooth.y, this.netSmooth.z);
    // Trick: one full barrel roll over the trick's duration.
    const trick = s.trickTimer !== undefined && s.trickTimer > 0 ? (1 - s.trickTimer / B.track.trickSeconds) * TAU : 0;
    _euler.set(this.visPitch, this.visYawOffset + spinYaw, this.visRoll + trick, 'YXZ');
    v.quaternion.setFromEuler(_euler);

    // Driver: look into the turn, lean with steering and acceleration.
    const lookTarget = -s.steerVisual * 0.5 - (s.isDrifting ? s.driftDirection * 0.35 : 0);
    this.visHeadYaw = damp(this.visHeadYaw, lookTarget, 8, dt);
    const leanTarget = -s.steerVisual * 0.15 - (s.isDrifting ? s.driftDirection * 0.08 : 0);
    this.visHeadLean = damp(this.visHeadLean, leanTarget, 8, dt);
    p.driverHead.rotation.set(0, this.visHeadYaw, this.visHeadLean);
    p.driver.rotation.set(clamp(this.accelEst * 0.004, -0.08, 0.1), 0, this.visHeadLean * 0.35);

    // Underglow: light needs a surface, so the pool fades out as the kart leaves the road and
    // shrinks with a squished kart rather than spilling out from under it.
    this.visUnderglow = damp(this.visUnderglow, s.isAirborne ? 0.15 : 1, 7, dt);
    this.parts.underglow.setStrength(this.visUnderglow * (s.isShrunk ? 0.5 : 1));
    // The same goes for the dark patch under the chassis: none in the air (the sun's shadow is far below).
    this.parts.contactShadow.setStrength(Math.max(0, (this.visUnderglow - 0.15) / 0.85));

    // Star rainbow.
    if (s.isInvincible) {
      const hue = (this.time * 1.6) % 1;
      p.bodyMaterial.emissive.setHSL(hue, 1, 0.5);
      p.bodyMaterial.emissiveIntensity = 0.85;
      p.accentMaterial.emissiveIntensity = 1.8;
      this.starVisualActive = true;
      this.accentStage = -1;
    } else if (this.starVisualActive) {
      p.bodyMaterial.emissive.setRGB(0, 0, 0);
      p.bodyMaterial.emissiveIntensity = 1;
      p.accentMaterial.emissiveIntensity = ACCENT_EMISSIVE;
      this.starVisualActive = false;
    }

    // Accent strips glow in the current drift-stage colour.
    if (!s.isInvincible) {
      const stage = s.isDrifting ? s.driftStage : 0;
      if (stage !== this.accentStage) {
        this.accentStage = stage;
        if (stage === 0) {
          p.accentMaterial.emissive.setHex(s.character.accent);
          p.accentMaterial.emissiveIntensity = ACCENT_EMISSIVE;
        } else {
          p.accentMaterial.emissive.setHex(DRIFT_STAGE_COLORS[stage]);
          p.accentMaterial.emissiveIntensity = 1.1;
        }
      }
    }

    // Exhaust glow / flicker while boosting.
    this.visGlow = damp(this.visGlow, s.isBoosting ? 1 : 0, 10, dt);
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 47) * Math.sin(this.time * 31 + 1);
    p.exhaustGlowMaterial.emissiveIntensity = this.visGlow * 3 * flicker;
    const ex = p.exhausts;
    const exs = 1 + 0.12 * this.visGlow * flicker;
    const exz = 1 + 0.25 * this.visGlow * flicker;
    for (let i = 0; i < ex.length; i++) {
      const g = ex[i];
      const lengthScale = (g.userData.lengthScale as number | undefined) ?? 1;
      g.scale.set(exs, exs, exz * lengthScale);
      // World-space pipe tip + direction for the FX layer (local +Z is the pipe axis).
      const a = this.exhaustAnchors[i];
      const len = ((g.userData.length as number | undefined) ?? 0.28) * exz;
      a.direction.set(0, 0, 1).applyEuler(g.rotation).applyQuaternion(s.quaternion).normalize();
      a.position.set(0, 0, len).applyEuler(g.rotation).add(g.position).applyQuaternion(s.quaternion).add(s.position);
    }

    // Neon afterburner: cones fade in with the boost glow, the tip ring always glows.
    setAfterburner(p, this.visGlow, flicker);
    if (s.isInvincible || p.neonCycle) {
      const hue = (this.time * (s.isInvincible ? 1.6 : 0.35) + 0.33) % 1;
      p.neonFlameMaterial.color.setHSL(hue, 1, 0.65);
      p.neonHaloMaterial.color.copy(p.neonFlameMaterial.color);
      p.neonRingMaterial.color.copy(p.neonFlameMaterial.color);
      this.neonTinted = true;
    } else if (this.neonTinted) {
      p.neonFlameMaterial.color.copy(p.neonColor);
      p.neonHaloMaterial.color.copy(p.neonColor);
      p.neonRingMaterial.color.copy(p.neonColor);
      this.neonTinted = false;
    }
  }

  getExhaustAnchors(): readonly ExhaustAnchor[] {
    return this.exhaustAnchors;
  }

  /** Repaint / re-livery this kart. Used by the garage preview and by net cosmetics. */
  applyCosmetics(cos: KartCosmetics): void {
    this.cosmetics = cos;
    this.parts.applyCosmetics(cos);
    events.emit('kart:cosmetics', { kartId: this.state.id, cos });
  }

  applyBoost(strength: number, duration: number, source: BoostSource): void {
    const s = this.state;
    if (strength <= 0 || duration <= 0) return;
    s.isBoosting = true;
    s.boostStrength = Math.max(s.boostStrength, strength);
    s.boostTimer = Math.max(s.boostTimer, duration);
    events.emit('kart:boost', { kartId: s.id, strength, duration, source });
  }

  applyHit(cause: ItemType | 'collision' | 'explosion', sourceKartId: number): boolean {
    const s = this.state;
    if (s.isInvincible || s.isSpinning) return false;
    s.isSpinning = true;
    s.spinTimer = B.status.spinDuration;
    if (s.isDrifting) this.endDrift(false);
    s.isBoosting = false;
    s.boostTimer = 0;
    s.boostStrength = 0;
    this.syncFromVelocity();
    s.speed *= 0.15;
    this.lateralVel *= 0.5;
    if (cause === 'explosion') {
      this.vy = Math.max(this.vy, 6);
      this.freeY = s.position.y + 0.01;
      s.isAirborne = true;
      s.airTime = 0;
    }
    this.composeVelocity();
    events.emit('kart:spin', { kartId: s.id, cause, sourceKartId });
    return true;
  }

  applySquish(duration: number): void {
    const s = this.state;
    if (s.isInvincible || duration <= 0) return;
    const wasSquished = s.isSquished;
    s.isSquished = true;
    s.squishTimer = Math.max(s.squishTimer, duration);
    if (s.isDrifting) this.endDrift(false);
    if (!wasSquished) events.emit('kart:squish', { kartId: s.id });
  }

  applyStar(duration: number): void {
    const s = this.state;
    if (duration <= 0) return;
    const was = s.isInvincible;
    s.isInvincible = true;
    s.starTimer = Math.max(s.starTimer, duration);
    if (s.isSpinning) {
      s.isSpinning = false;
      s.spinTimer = 0;
    }
    if (!was) events.emit('kart:starStart', { kartId: s.id });
  }

  applyMagnet(targetId: number, duration: number): void {
    startMagnet(this.assistHost, targetId, duration);
  }

  applyShrink(duration: number): void {
    const s = this.state;
    if (s.isInvincible || duration <= 0) return;
    const was = s.isShrunk;
    s.isShrunk = true;
    s.shrinkTimer = Math.max(s.shrinkTimer, duration);
    if (!was) events.emit('kart:shrink', { kartId: s.id });
  }

  applyImpulse(impulse: THREE.Vector3): void {
    const s = this.state;
    if (s.isFrozen) return;
    s.velocity.add(impulse);
    if (impulse.y > 0.5 && !s.isAirborne) this.freeY = s.position.y + 0.01;
  }

  setFrozen(frozen: boolean, onGrid = true): void {
    const s = this.state;
    // The launch boost / stall is decided by RaceManager.go() from the charge it tracked.
    s.isFrozen = frozen;
    s.onGrid = frozen && onGrid;
    if (frozen) {
      if (s.isDrifting) this.endDrift(false);
      s.speed = 0;
      s.velocity.set(0, 0, 0);
      this.lateralVel = 0;
      this.slip = 0;
      this.frozenThrottleTime = 0;
      s.startCharge = 0;
      this.overchargeEmitted = false;
    } else {
      s.startCharge = 0;
    }
  }

  /** Online multiplayer: adopt a host-authored pose for a remote (or corrected local) kart. */

  /** Writes this kart's whole simulation state into `out`. Allocation-free after the first call. */
  save(out: KartSave): void {
    copyState(this.state as unknown as Record<string, unknown>, out.state);
    const n = out.numbers;
    n[0] = this.lateralVel;
    n[1] = this.vy;
    n[2] = this.freeY;
    n[3] = this.slip;
    n[4] = this.groundVy;
    n[5] = this.lastGroundY;
    n[6] = this.absCharge;
    n[7] = this.hopTimer;
    n[8] = this.frozenThrottleTime;
    n[9] = this.padCooldown;
    n[10] = this.wallCooldown;
    out.flags[0] = this.hasGroundSample;
    out.flags[1] = this.prevDriftHeld;
    out.flags[2] = this.fellBelow;
    out.flags[3] = this.trickThrown;
    out.groundNormal.copy(this.groundNormal);
    out.collisionCooldown.set(this.collisionCooldown);
    out.slipstream = this.slipstream.save();
  }

  /** Puts the kart back exactly as `src` found it. */
  restore(src: KartSave): void {
    copyState(src.state, this.state as unknown as Record<string, unknown>);
    const n = src.numbers;
    this.lateralVel = n[0];
    this.vy = n[1];
    this.freeY = n[2];
    this.slip = n[3];
    this.groundVy = n[4];
    this.lastGroundY = n[5];
    this.absCharge = n[6];
    this.hopTimer = n[7];
    this.frozenThrottleTime = n[8];
    this.hasGroundSample = src.flags[0];
    this.prevDriftHeld = src.flags[1];
    this.fellBelow = src.flags[2] ?? false;
    this.trickThrown = src.flags[3] ?? false;
    this.groundNormal.copy(src.groundNormal);
    this.collisionCooldown.set(src.collisionCooldown);
    this.padCooldown = n[9];
    this.wallCooldown = n[10];
    this.slipstream.load(src.slipstream);
  }

  /**
   * Hides a network correction from the eye.
   *
   * When an online client rewinds and replays, the kart legitimately ends up somewhere slightly
   * different, and moving it there in one frame is a visible twitch. The jump is handed here
   * instead: the model keeps drawing where it was and slides to the truth over a few frames,
   * while the simulation gets the corrected position immediately.
   */
  /** The offset the model is currently carrying: where the player sees the kart, minus where it is. */
  get netOffset(): Readonly<THREE.Vector3> {
    return this.netSmooth;
  }

  absorbCorrection(dx: number, dy: number, dz: number): void {
    this.netSmooth.x = clamp(this.netSmooth.x + dx, -NET_SMOOTH_MAX, NET_SMOOTH_MAX);
    this.netSmooth.y = clamp(this.netSmooth.y + dy, -NET_SMOOTH_MAX, NET_SMOOTH_MAX);
    this.netSmooth.z = clamp(this.netSmooth.z + dz, -NET_SMOOTH_MAX, NET_SMOOTH_MAX);
    // Applied at once, not at the next update: the correction lands between frames, and leaving
    // the model a frame behind would show the very jump this is here to hide.
    this.visual.position.x = this.netSmooth.x;
    this.visual.position.y = this.visSpinHop + this.netSmooth.y;
    this.visual.position.z = this.netSmooth.z;
  }

  applyNetState(pose: NetKartPose): void {
    const s = this.state;
    s.position.set(pose.x, pose.y, pose.z);
    s.heading = pose.heading;
    s.quaternion.setFromEuler(_euler.set(0, pose.heading, 0));
    s.speed = pose.speed;
    _v.set(-Math.sin(pose.heading), 0, -Math.cos(pose.heading)).multiplyScalar(pose.speed);
    s.velocity.copy(_v);
    s.isDrifting = pose.isDrifting;
    s.driftStage = pose.driftStage;
    s.isBoosting = pose.isBoosting;
    s.isAirborne = pose.isAirborne;
    s.isSpinning = pose.isSpinning;
    s.isFrozen = pose.isFrozen;
    s.finished = pose.finished;
    s.wrongWay = pose.wrongWay;
    s.lap = pose.lap;
    s.place = pose.place;
    s.checkpointIndex = pose.checkpointIndex;
    s.finishTime = pose.finishTime;
    s.isInvincible = pose.isInvincible;
    s.isShrunk = pose.isShrunk;
    s.isSquished = pose.isSquished;
    s.isHopping = pose.isHopping;
    s.item = pose.item;
    s.itemCount = pose.itemCount;
    s.itemRouletteActive = pose.rouletteActive;
    this.freeY = pose.y;
    this.lastGroundY = pose.y;
  }

  /** Item sync: adopt only the host's item slot + status flags (local predicted kart). */
  applyNetStatus(pose: NetKartPose): void {
    const s = this.state;
    s.isInvincible = pose.isInvincible;
    s.isShrunk = pose.isShrunk;
    s.isSquished = pose.isSquished;
    s.isSpinning = pose.isSpinning;
    s.item = pose.item;
    s.itemCount = pose.itemCount;
    s.itemRouletteActive = pose.rouletteActive;
  }

  resetTo(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    const s = this.state;
    s.position.copy(position);
    s.quaternion.copy(quaternion);
    _v.set(0, 0, -1).applyQuaternion(quaternion);
    s.heading = Math.atan2(-_v.x, -_v.z);
    s.velocity.set(0, 0, 0);
    s.speed = 0;
    this.lateralVel = 0;
    this.vy = 0;
    this.slip = 0;
    this.freeY = position.y;
    this.groundVy = 0;
    this.lastGroundY = position.y;
    this.hasGroundSample = false;
    this.groundNormal.set(0, 1, 0);
    s.isAirborne = false;
    s.airTime = 0;
    s.isHopping = false;
    this.hopTimer = 0;
    this.prevDriftHeld = true;
    this.fellBelow = false;
    this.trickThrown = false;
    s.trickTimer = 0;
    if (s.isDrifting) this.endDrift(false);
    s.isBoosting = false;
    s.boostTimer = 0;
    s.boostStrength = 0;
    s.isSpinning = false;
    s.spinTimer = 0;
    s.steerVisual = 0;
    this.padCooldown = 0.5;
    this.wallCooldown = 0;
    this.visYawOffset = 0;
    this.visRoll = 0;
    this.visPitch = 0;
    this.visSquash = 0;
    this.visSquashVel = 0;
    this.accelEst = 0;
    this.prevSpeedVis = 0;
    this.pendingLandImpact = 0;
    this.pendingHop = false;
    this.writeQuaternion();
    this.object.position.copy(s.position);
    this.object.quaternion.copy(s.quaternion);
  }

  forwardDir(out?: THREE.Vector3): THREE.Vector3 {
    return (out ?? new THREE.Vector3()).set(0, 0, -1).applyQuaternion(this.state.quaternion);
  }

  topSpeed(): number {
    const s = this.state;
    let v = this.baseTopSpeed();
    const protectedSpeed = s.isBoosting || s.isInvincible;
    if (s.surface === 'offroad' && !protectedSpeed) v *= B.status.offroadFactor;
    else if (s.surface === 'mud' && !protectedSpeed) v *= B.track.mudFactor;
    if (s.isShrunk) v *= B.status.shrunkFactor;
    v *= this.slipstream.bonus(this.assistHost);
    // Star and boost both lift the ceiling, and the holder gets the better of the two rather than
    // the product: a star taken while a nitro is still burning should not compound into a speed
    // nothing on the track can answer.
    const lift = Math.max(
      s.isInvincible ? B.status.starFactor : 1,
      s.isBoosting ? 1 + s.boostStrength : 1,
    );
    v *= lift;
    if (s.isSquished) v *= B.status.squishFactor;
    return v;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.parts.dispose();
    this.object.removeFromParent();
  }

  // ===========================================================================
  // Physics helpers
  // ===========================================================================

  private baseTopSpeed(): number {
    return BASE_TOP_SPEED * (0.93 + 0.14 * this.state.character.stats.speed);
  }

  private tickTimers(dt: number): void {
    const s = this.state;
    if (s.isBoosting) {
      s.boostTimer -= dt;
      if (s.boostTimer <= 0) {
        s.isBoosting = false;
        s.boostTimer = 0;
        s.boostStrength = 0;
      }
    }
    if (s.isSpinning) {
      s.spinTimer -= dt;
      if (s.spinTimer <= 0) {
        s.isSpinning = false;
        s.spinTimer = 0;
      }
    }
    if (s.isSquished) {
      s.squishTimer -= dt;
      if (s.squishTimer <= 0) {
        s.isSquished = false;
        s.squishTimer = 0;
      }
    }
    if (s.isInvincible) {
      s.starTimer -= dt;
      if (s.starTimer <= 0) {
        s.isInvincible = false;
        s.starTimer = 0;
        events.emit('kart:starEnd', { kartId: s.id });
      }
    }
    if (s.isShrunk) {
      s.shrinkTimer -= dt;
      if (s.shrinkTimer <= 0) {
        s.isShrunk = false;
        s.shrinkTimer = 0;
        events.emit('kart:unshrink', { kartId: s.id });
      }
    }
    if (this.padCooldown > 0) this.padCooldown -= dt;
    if (s.trickTimer !== undefined && s.trickTimer > 0) s.trickTimer = Math.max(0, s.trickTimer - dt);
    if (this.wallCooldown > 0) this.wallCooldown -= dt;
    const cc = this.collisionCooldown;
    for (let i = 0; i < cc.length; i++) if (cc[i] > 0) cc[i] -= dt;
  }

  /** Movement direction (heading + slip) basis: forward = (-sin a, 0, -cos a), right = (cos a, 0, -sin a). */
  private syncFromVelocity(): void {
    const s = this.state;
    const a = s.heading + this.slip;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    const vx = s.velocity.x;
    const vz = s.velocity.z;
    s.speed = -vx * sa - vz * ca;
    this.lateralVel = vx * ca - vz * sa;
    this.vy = s.velocity.y;
  }

  private composeVelocity(): void {
    const s = this.state;
    const a = s.heading + this.slip;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    s.velocity.x = -sa * s.speed + ca * this.lateralVel;
    s.velocity.z = -ca * s.speed - sa * this.lateralVel;
    s.velocity.y = this.vy;
  }

  private updateSpeed(dt: number, top: number, canControl: boolean): void {
    const s = this.state;
    const inp = this.input;
    let speed = s.speed;

    if (s.isAirborne && !s.isHopping) {
      // No traction in the air; keep momentum with a whisper of drag.
      speed = approachZero(speed, 0.4 * dt);
      s.speed = speed;
      return;
    }

    if (!canControl) {
      speed = approachZero(speed, 6 * dt);
      s.speed = speed;
      return;
    }

    let maxAccel = B.kart.accelBase * (0.5 + s.character.stats.acceleration);
    if (s.surface === 'mud') maxAccel *= B.track.mudAccel;
    const throttle = s.isBoosting ? 1 : inp.throttle;
    const brake = inp.brake;

    if (brake > 0.05 && speed > 0.3 && brake >= throttle) {
      speed = Math.max(0, speed - B.kart.brakeDecel * brake * dt);
    } else if (throttle > 0.05 && throttle >= brake) {
      let target = top * throttle;
      if (s.isDrifting) target *= B.drift.speedFactor;
      if (speed < target) {
        // The star pulls on the throttle as hard as a nitro does, not just holding a higher
        // ceiling — reaching that ceiling at normal acceleration would waste most of the 8 s.
        const surging = s.isBoosting || s.isInvincible;
        const cap = surging ? B.kart.boostAccel : maxAccel;
        const approach = surging ? B.kart.boostApproach : B.kart.accelApproach;
        speed += Math.min(cap, (target - speed) * approach + B.kart.accelFloor) * dt;
        if (speed > target) speed = target;
      } else {
        speed += Math.max(-B.kart.overSpeedDecelMax, (target - speed) * B.kart.overSpeedApproach) * dt;
        if (speed < target) speed = target;
      }
    } else if (brake > 0.05) {
      const target = -B.kart.reverseFraction * top * brake;
      if (speed > target) {
        speed -= Math.min(B.kart.reverseAccel, (speed - target) * 2 + 0.5) * dt;
        if (speed < target) speed = target;
      } else {
        speed += Math.min(6, (target - speed) * 2) * dt;
      }
    } else {
      speed = approachZero(speed, (B.kart.coastDecel + 0.06 * Math.abs(speed)) * dt);
      if (speed > top) {
        speed += Math.max(-B.kart.overSpeedDecelMax, (top - speed) * B.kart.overSpeedApproach) * dt;
        if (speed < top) speed = top;
      }
    }
    s.speed = speed;
  }

  private updateHopDrift(dt: number, canControl: boolean): void {
    const s = this.state;
    const inp = this.input;
    const base = this.baseTopSpeed();
    const driftHeld = canControl && inp.drift;
    const driftPressed = driftHeld && !this.prevDriftHeld;
    this.prevDriftHeld = driftHeld;

    if (s.isHopping) this.hopTimer += dt;

    if (driftPressed && !s.isAirborne && Math.abs(s.speed) > 0.3 * base) {
      this.hop();
    } else if (driftPressed && s.isAirborne && !s.isHopping && !this.trickThrown && !this.fellBelow && s.airTime >= B.track.trickMinAir) {
      // Thrown off a ramp or a crest (a hop is not a jump): one trick per flight, paid on landing.
      this.trickThrown = true;
      s.trickTimer = B.track.trickSeconds;
      events.emit('kart:trick', { kartId: s.id, landed: false });
    }

    if (!s.isDrifting && driftHeld && s.isHopping && this.hopTimer >= B.drift.hopDriftDelay) {
      this.tryStartDrift();
    }

    if (!s.isDrifting) return;

    if (!driftHeld) {
      this.endDrift(true);
    } else if (Math.abs(s.speed) < B.drift.keepSpeed * base) {
      this.endDrift(false);
    } else if (s.isAirborne && ((!s.isHopping && s.airTime > 0.4) || s.airTime > 0.9)) {
      this.endDrift(false);
    } else if (!s.isAirborne) {
      const inward = clamp01(inp.steer * s.driftDirection);
      this.absCharge += (0.55 + 0.6 * s.character.stats.miniTurbo) * (0.6 + 0.8 * inward) * dt;
      let stage: 0 | 1 | 2 | 3 = 0;
      if (this.absCharge >= B.drift.stageThresholds[2]) stage = 3;
      else if (this.absCharge >= B.drift.stageThresholds[1]) stage = 2;
      else if (this.absCharge >= B.drift.stageThresholds[0]) stage = 1;
      if (stage > s.driftStage) {
        s.driftStage = stage;
        events.emit('kart:driftStage', { kartId: s.id, stage: stage as 1 | 2 | 3 });
      }
      if (stage === 3) {
        s.driftCharge = 1;
      } else {
        const lo = stage === 0 ? 0 : B.drift.stageThresholds[stage - 1];
        const hi = B.drift.stageThresholds[stage];
        s.driftCharge = clamp01((this.absCharge - lo) / (hi - lo));
      }
    }
  }

  private hop(): void {
    const s = this.state;
    s.isHopping = true;
    s.isAirborne = true;
    s.airTime = 0;
    this.hopTimer = 0;
    this.vy = B.kart.hopVelocity + Math.max(0, this.groundVy);
    this.freeY = s.position.y + 0.001;
    this.pendingHop = true;
    events.emit('kart:hop', { kartId: s.id });
  }

  private tryStartDrift(): void {
    const s = this.state;
    const inp = this.input;
    if (s.isDrifting || s.isSpinning) return;
    if (Math.abs(inp.steer) <= 0.3) return;
    if (s.speed <= B.drift.minSpeed * this.baseTopSpeed()) return;
    s.isDrifting = true;
    s.driftDirection = inp.steer > 0 ? 1 : -1;
    s.driftStage = 0;
    s.driftCharge = 0;
    this.absCharge = 0;
    events.emit('kart:driftStart', { kartId: s.id, direction: s.driftDirection });
  }

  private endDrift(withBoost: boolean): void {
    const s = this.state;
    if (!s.isDrifting) return;
    const boostStage: 0 | 1 | 2 | 3 = withBoost ? s.driftStage : 0;
    s.isDrifting = false;
    s.driftDirection = 0;
    s.driftStage = 0;
    s.driftCharge = 0;
    this.absCharge = 0;
    events.emit('kart:driftEnd', { kartId: s.id, boostStage });
    if (boostStage > 0) this.applyBoost(B.drift.boostStrength, B.drift.boostDurations[boostStage], 'drift');
  }

  private updateYaw(dt: number, canControl: boolean): void {
    const s = this.state;
    if (!canControl) return;
    const inp = this.input;
    const handling = 0.7 + 0.6 * s.character.stats.handling;
    const absSpeed = Math.abs(s.speed);
    const ratio = absSpeed / BASE_TOP_SPEED;
    let yawRate: number;
    if (s.isDrifting) {
      const inward = (inp.steer * s.driftDirection + 1) * 0.5;
      const falloff = lerp(1, 0.72, smoothstep(0.2, 1, ratio));
      yawRate = s.driftDirection * (0.55 + 0.45 * inward) * B.kart.driftSteerRate * handling * falloff;
    } else {
      const falloff = lerp(1, 0.6, smoothstep(0.15, 1, ratio));
      const lowSpeed = Math.min(1, absSpeed / 2.5);
      const steer = s.speed < -0.5 ? -inp.steer : inp.steer;
      yawRate = steer * B.kart.steerRate * handling * falloff * lowSpeed;
      if (s.isSquished) yawRate *= 0.6;
    }
    if (s.isAirborne) yawRate *= s.isHopping ? 0.45 : 0.15;
    else if (s.surface === 'ice') yawRate *= B.track.iceSteer;
    s.heading = wrapAngle(s.heading - yawRate * dt);
  }

  private resolveTrack(dt: number, track: ITrack): void {
    const s = this.state;
    const q = track.query(s.position, s.trackT, _query);
    s.trackT = q.t;

    // A kart that has dropped well below the road while over a void keeps falling, even when its
    // shadow reaches road again: otherwise the far lip of a gap would lift it back up from the pit.
    if (q.surface === 'void') {
      if (this.freeY < q.groundY - B.track.underRoadDrop) this.fellBelow = true;
    } else if (this.fellBelow) {
      q.surface = 'void';
    }

    if (q.surface !== s.surface) {
      const from = s.surface;
      s.surface = q.surface;
      events.emit('kart:surfaceChange', { kartId: s.id, from, to: q.surface });
    }
    // Not only on entry: a long boost strip keeps feeding the boost for as long as the kart is on it.
    if (q.surface === 'boost' && this.padCooldown <= 0 && !s.isAirborne) {
      this.padCooldown = 1.0;
      this.applyBoost(0.45, 1.3, 'pad');
    }

    const isVoid = q.surface === 'void';

    // --- walls ---------------------------------------------------------------
    if (!isVoid && !s.isFrozen) {
      const limit = q.wallHalfWidth - WALL_MARGIN;
      const lat = q.lateral;
      if (Math.abs(lat) > limit) {
        const sign = lat > 0 ? 1 : -1;
        const pen = Math.abs(lat) - limit;
        const b = q.binormal;
        s.position.x -= b.x * sign * pen;
        s.position.z -= b.z * sign * pen;
        const vel = s.velocity;
        const vOut = (vel.x * b.x + vel.z * b.z) * sign;
        if (vOut > 0) {
          const hSpeed = Math.hypot(vel.x, vel.z);
          const sinAngle = clamp01(vOut / Math.max(0.5, hSpeed));
          vel.x -= b.x * sign * vOut * (1 + B.kart.wallRestitution);
          vel.z -= b.z * sign * vOut * (1 + B.kart.wallRestitution);
          if (vOut > 1.0 && this.wallCooldown <= 0) {
            const keep = 1 - lerp(0.25, 0.45, sinAngle);
            vel.x *= keep;
            vel.z *= keep;
            this.wallCooldown = 0.3;
            events.emit('kart:collision', { kartId: s.id, otherId: null, impulse: vOut, position: s.position });
          } else {
            const friction = Math.max(0, 1 - 1.5 * dt);
            vel.x *= friction;
            vel.z *= friction;
          }
        }
      }
    }

    // --- fixed obstacles ------------------------------------------------------
    // Same shape as the wall response above, but radial: push out of the footprint, kill the
    // velocity going into it, and report a collision so the player hears and feels the hit. A
    // kart high enough off the ground flies over — that is what the jumps are for.
    const obstacles = track.obstacles;
    if (obstacles && !s.isFrozen && !isVoid) {
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (s.position.y > o.position.y + o.height) continue;
        const dx = s.position.x - o.position.x;
        const dz = s.position.z - o.position.z;
        const reach = o.radius + KART_RADIUS;
        const d2 = dx * dx + dz * dz;
        if (d2 >= reach * reach) continue;
        const d = Math.sqrt(d2) || 0.0001;
        const nx = dx / d;
        const nz = dz / d;
        const pen = reach - d;
        s.position.x += nx * pen;
        s.position.z += nz * pen;
        const vel = s.velocity;
        // Closing speed, counting the obstacle's own motion: a boulder rolling into a parked kart
        // still hits it.
        const ov = o.velocity;
        const vIn = -((vel.x - (ov ? ov.x : 0)) * nx + (vel.z - (ov ? ov.z : 0)) * nz);
        if (vIn > 0) {
          vel.x += nx * vIn * (1 + B.kart.wallRestitution);
          vel.z += nz * vIn * (1 + B.kart.wallRestitution);
          if (vIn > 1.0 && this.wallCooldown <= 0) {
            vel.x *= 0.55;
            vel.z *= 0.55;
            this.wallCooldown = 0.3;
            events.emit('kart:collision', { kartId: s.id, otherId: null, impulse: vIn, position: s.position });
            // Moving obstacles are hazards, not walls: being struck spins the kart (a star shrugs it off).
            if (o.hit) this.applyHit('collision', -1);
          }
        }
      }
    }

    // --- ground ---------------------------------------------------------------
    const wasAirborne = s.isAirborne;
    if (isVoid) {
      s.isAirborne = true;
      s.airTime += dt;
      s.isHopping = false;
      s.position.y = this.freeY;
      this.hasGroundSample = false;
      this.groundVy = damp(this.groundVy, 0, 4, dt);
    } else {
      const gy = q.groundY;
      if (this.hasGroundSample) {
        const slopeVy = clamp((gy - this.lastGroundY) / dt, -25, 25);
        this.groundVy = damp(this.groundVy, slopeVy, 40, dt);
      } else {
        this.groundVy = 0;
      }
      this.lastGroundY = gy;
      this.hasGroundSample = true;

      let grounded: boolean;
      let impact = 0;
      if (this.freeY <= gy) {
        grounded = true;
        this.freeY = gy;
        impact = Math.max(0, this.groundVy - this.vy);
        if (this.vy < this.groundVy) this.vy = this.groundVy;
      } else {
        // Sticky zone: hovering just above the road at near-ground vertical speed still counts as grounded
        // (keeps mild crests attached); fast relative motion (hops, falls) does not.
        grounded = this.freeY - gy < GROUND_STICK && Math.abs(this.vy - this.groundVy) < GROUND_LAUNCH_VY;
      }

      if (grounded) {
        s.position.y = gy;
        if (wasAirborne) this.land(impact);
        s.isAirborne = false;
        s.isHopping = false;
        s.airTime = 0;
      } else {
        s.isAirborne = true;
        s.airTime += dt;
        s.position.y = this.freeY;
      }
    }

    s.velocity.y = this.vy;

    // --- ground normal (smoothed) ---------------------------------------------
    const n = q.groundNormal;
    const target = s.isAirborne ? UP : n;
    const lambda = s.isAirborne ? 3 : 12;
    const k = 1 - Math.exp(-lambda * dt);
    this.groundNormal.lerp(target, k);
    if (this.groundNormal.lengthSq() < 1e-6) this.groundNormal.copy(UP);
    else this.groundNormal.normalize();
  }

  private land(impact: number): void {
    const s = this.state;
    const wasHopping = s.isHopping;
    if (impact > 9) s.speed *= 0.9;
    this.pendingLandImpact = impact;
    if (impact > 0.5 || s.airTime > 0.12) {
      events.emit('kart:land', { kartId: s.id, impact });
    }
    const driftHeld = !s.isSpinning && !s.isFrozen && this.input.drift;
    if (driftHeld && !s.isDrifting && (wasHopping || s.airTime < 0.6)) this.tryStartDrift();
    if (this.trickThrown) {
      this.trickThrown = false;
      s.trickTimer = 0;
      if (!s.isSpinning && !s.isFrozen) {
        this.applyBoost(B.track.trickBoost, B.track.trickBoostSeconds, 'trick');
        events.emit('kart:trick', { kartId: s.id, landed: true });
      }
    }
  }

  private resolveKarts(others: readonly IKart[]): void {
    const s = this.state;
    if (s.isFrozen) return;
    const rA = KART_RADIUS * (s.isShrunk ? 0.6 : 1);
    const wA = 0.7 + 0.6 * s.character.stats.weight;
    const invA0 = 1 / wA;
    for (let i = 0; i < others.length; i++) {
      const other = others[i];
      if (other === this) continue;
      const o = other.state;
      if (o.id <= s.id) continue;
      if (o.isFrozen) continue;
      const dx = o.position.x - s.position.x;
      const dz = o.position.z - s.position.z;
      const dy = o.position.y - s.position.y;
      if (Math.abs(dy) > 1.2) continue;
      const rB = KART_RADIUS * (o.isShrunk ? 0.6 : 1);
      const minDist = rA + rB;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) continue;

      const dist = Math.sqrt(distSq);
      let nx: number;
      let nz: number;
      if (dist > 1e-4) {
        nx = dx / dist;
        nz = dz / dist;
      } else {
        nx = Math.cos(s.heading);
        nz = -Math.sin(s.heading);
      }
      const pen = minDist - dist;
      const wB = 0.7 + 0.6 * o.character.stats.weight;
      // Two ways to become immovable in a contact, and they read the same way to a player: the
      // kart that should not be pushed takes none of the separation or the impulse, and the other
      // one takes all of it. A star kart is immovable, and so is a full-size kart against one the
      // lightning shrank — running over something that small must not cost you anything.
      // The star outranks the size rule: a kart that is shrunk *and* under a star is still the
      // immovable one. Letting both rules apply made each side immovable, and 0 / 0 put both karts
      // at NaN — white screen, a sound error every frame (CGQA-77).
      const aStar = s.isInvincible && !o.isInvincible;
      const bStar = o.isInvincible && !s.isInvincible;
      const starDecides = aStar || bStar;
      const aBig = !starDecides && o.isShrunk && !s.isShrunk;
      const bBig = !starDecides && s.isShrunk && !o.isShrunk;
      let invA = aStar || aBig ? 0 : invA0;
      let invB = bStar || bBig ? 0 : 1 / wB;
      if (invA + invB <= 0) {
        // Never reached by the rules above; if a later one makes both sides immovable, push both.
        invA = invA0;
        invB = 1 / wB;
      }
      const invSum = invA + invB;

      // Positional separation weighted by inverse weight: heavy shoves light.
      const shareA = (invA / invSum) * pen;
      const shareB = (invB / invSum) * pen;
      s.position.x -= nx * shareA;
      s.position.z -= nz * shareA;
      o.position.x += nx * shareB;
      o.position.z += nz * shareB;

      // Momentum exchange along the contact normal (+ arcade shove).
      const vRel = (o.velocity.x - s.velocity.x) * nx + (o.velocity.z - s.velocity.z) * nz;
      if (vRel < 0) {
        const j = (-(1 + 0.4) * vRel) / invSum + 1.2;
        s.velocity.x -= nx * j * invA;
        s.velocity.z -= nz * j * invA;
        _impulse.set(nx * j * invB, 0, nz * j * invB);
        other.applyImpulse(_impulse);
      }

      const slot = o.id & 31;
      if (this.collisionCooldown[slot] <= 0 && vRel < -0.8) {
        this.collisionCooldown[slot] = 0.3;
        _contact.set(s.position.x + nx * rA, (s.position.y + o.position.y) * 0.5 + 0.4, s.position.z + nz * rA);
        events.emit('kart:collision', { kartId: s.id, otherId: o.id, impulse: -vRel, position: _contact });
      }

      if (s.isInvincible && !o.isInvincible) other.applyHit('star', s.id);
      else if (o.isInvincible && !s.isInvincible) this.applyHit('star', o.id);
    }
  }

  private writeQuaternion(): void {
    const s = this.state;
    _qYaw.setFromAxisAngle(UP, s.heading);
    _qTilt.setFromUnitVectors(UP, this.groundNormal);
    s.quaternion.copy(_qTilt).multiply(_qYaw);
  }
}
