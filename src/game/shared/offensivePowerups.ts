import type { Direction } from '../domain/valueObjects/Direction';
import { SeededRandom } from './random/SeededRandom';

export const OFFENSIVE_POWERUPS = ['blast', 'reverse-blast', 'laser', 'missile'] as const;
export type PowerupKind = typeof OFFENSIVE_POWERUPS[number];
export type OffensivePowerupKind = PowerupKind;
export const POWERUP_PICKUP_RADIUS = 2.5;
export const POWERUP_DEVELOPMENT_KEYS: Readonly<Partial<Record<string, PowerupKind>>> = {
  Digit1: 'blast', Digit2: 'reverse-blast', Digit3: 'laser', Digit4: 'missile',
};
export interface PowerupPoint { x: number; y: number }
export interface PowerupPickup extends PowerupPoint { id: number; kind: PowerupKind; sectionIndex?: number }
export interface PowerupCast {
  id: number; ownerId: string; kind: PowerupKind; facing: Direction; elapsedMs: number;
  origin: PowerupPoint | null;
}
export interface PowerupProjectile extends PowerupPoint {
  id: number; ownerId: string; targetId: string | null; angle: number; elapsedMs: number;
  /** Ordered corner positions, outgoing headings, and missile ages in milliseconds for replay. */
  turns: Array<PowerupPoint & { elapsedMs: number; angle: number }>;
}
export type MissilePose = Pick<PowerupProjectile, 'x' | 'y' | 'angle' | 'elapsedMs'>;

/** Samples the recorded corridor segments at a missile age, turning at each corner's exact position. */
export function sampleMissilePose(previous: MissilePose, current: MissilePose & Pick<PowerupProjectile, 'turns'>, elapsedMs: number): MissilePose {
  const age = Math.max(previous.elapsedMs, Math.min(current.elapsedMs, elapsedMs));
  let from = previous;
  let to: MissilePose = current;
  for (const turn of current.turns) {
    if (turn.elapsedMs < previous.elapsedMs) continue;
    if (turn.elapsedMs > age) { to = turn; break; }
    from = turn;
  }
  if (age === current.elapsedMs) from = current;
  const span = to.elapsedMs - from.elapsedMs;
  const fraction = span > 0 ? (age - from.elapsedMs) / span : 0;
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction,
    angle: from.angle, elapsedMs: age };
}

export interface PowerupEffect extends PowerupPoint {
  id: number; ownerId: string; kind: PowerupKind;
  role: 'attack' | 'launch' | 'impact' | 'collection';
  angle: number; elapsedMs: number; durationMs: number; radius: number; length: number;
  source?: PowerupPoint;
  laserSegments?: PowerupLaserSegment[];
  /** Actor receiving a confirmed laser impact; placement and age come from swept contact. */
  targetId?: string;
}
/** A physical beam span; a delayed span starts at the linked portal without crossing the teleport gap. */
export interface PowerupLaserSegment extends PowerupPoint {
  length: number;
  delayMs: number;
  end: 'wall' | 'portal' | 'open';
}
export interface PowerupCombatState {
  clockMs: number; nextId: number;
  casts: PowerupCast[]; projectiles: PowerupProjectile[]; effects: PowerupEffect[];
}
export interface PowerupCombatActor extends PowerupPoint {
  id: string; radius: number; active: boolean; protected?: boolean;
  direction?: Direction;
  previous?: PowerupPoint; teleported?: boolean;
  teleportMotion?: { departure: PowerupPoint; arrival: PowerupPoint; fraction: number };
}
export interface PowerupHit { targetId: string; position: PowerupPoint }

const BLAST_RADIUS = 64;

export const POWERUP_RULES = {
  blast: { releaseMs: 450, durationMs: 1600, activeUntilMs: 1600, growUntilMs: 1200, radius: BLAST_RADIUS },
  'reverse-blast': { releaseMs: 350, durationMs: 1100, activeUntilMs: 350, radius: BLAST_RADIUS },
  laser: { releaseMs: 480, durationMs: 1800, activeUntilMs: 1500, radius: 3.4, laserGrowMs: 170,
    authoredLength: 64, muzzle: 3, impactDurationMs: 900 },
  missile: { releaseMs: 1000, durationMs: 1000, activeUntilMs: 1000, radius: 2,
    speedMultiplier: 2, lifetimeMs: 3000,
    targetRange: 128, impactDurationMs: 700 },
} as const;

/** Recognizes offensive pickups without treating ordinary points as weapons. */
export function isPowerupKind(value: string): value is PowerupKind {
  return (OFFENSIVE_POWERUPS as readonly string[]).includes(value);
}

/** Recognizes an offensive item at collection and protocol boundaries. */
export const isOffensivePowerup = isPowerupKind;

/** Samples the shared blast damage and visible radius in world units, reaching full size before the fade. */
export function samplePowerupRadius(kind: PowerupKind, elapsedMs: number): number {
  if (kind !== 'blast') return POWERUP_RULES[kind].radius;
  const rule = POWERUP_RULES.blast;
  const fraction = Math.max(0, Math.min(1, (elapsedMs - rule.releaseMs) / (rule.growUntilMs - rule.releaseMs)));
  return rule.radius * (1 - (1 - fraction) ** 3);
}

/** Returns the remaining laser animation time that holds its caster's position and facing. */
export function getPowerupMovementLockMs(state: PowerupCombatState, ownerId: string): number {
  const cast = state.casts.find((candidate) => candidate.ownerId === ownerId && candidate.kind === 'laser');
  return cast ? Math.max(0, POWERUP_RULES.laser.durationMs - cast.elapsedMs) : 0;
}

/** Samples laser growth to the first wall; damage and rendering use the same uncapped reach. */
export function sampleLaserLength(elapsedMs: number, wallDistance: number): number {
  const rule = POWERUP_RULES.laser;
  return wallDistance * Math.max(0, Math.min(1, (elapsedMs - rule.releaseMs) / rule.laserGrowMs));
}

/** Places reproducible, separated pickups; mirrored placement uses the map's world width. */
export function placePowerupPickups(candidates: readonly PowerupPoint[], seed: number, perKind = 2,
  mirrorWidth?: number): PowerupPickup[] {
  const random = new SeededRandom(seed);
  const points = candidates.map((point) => ({ ...point }));
  for (let index = points.length - 1; index > 0; index -= 1) {
    const other = random.int(index + 1);
    [points[index], points[other]] = [points[other], points[index]];
  }
  const pickups: PowerupPickup[] = [];
  const key = (point: PowerupPoint): string => `${point.x},${point.y}`;
  const available = new Map(points.map((point) => [key(point), point]));
  for (const kind of OFFENSIVE_POWERUPS) {
    let remaining = perKind;
    while (remaining > 0) {
      const eligible = points.filter((point) => available.has(key(point)) && (mirrorWidth === undefined
        || point.x < mirrorWidth / 2 && available.has(key({ x: mirrorWidth - point.x, y: point.y }))));
      const point = eligible.find((candidate) => pickups.every((pickup) => Math.hypot(candidate.x - pickup.x,
        candidate.y - pickup.y) >= 48)) ?? eligible[0];
      if (!point) break;
      const add = (position: PowerupPoint): void => {
        pickups.push({ ...position, id: pickups.length + 1, kind });
        available.delete(key(position));
      };
      add(point);
      remaining -= 1;
      if (mirrorWidth !== undefined && remaining > 0) {
        add({ x: mirrorWidth - point.x, y: point.y });
        remaining -= 1;
      }
    }
  }
  return pickups;
}
