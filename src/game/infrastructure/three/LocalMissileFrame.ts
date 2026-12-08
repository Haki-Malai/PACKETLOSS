import { POWERUP_RULES, sampleMissilePose, type MissilePose, type PowerupCast,
  type PowerupCombatState, type PowerupProjectile } from '../../shared/offensivePowerups';

interface MissileTrack {
  launchedAt: number;
  cast?: PowerupCast;
  from?: MissilePose;
  projectile?: PowerupProjectile;
}

/** Retains the release and impact endpoints needed to present one local fixed step at display refresh rate. */
export class LocalMissileFrame {
  private readonly tracks = new Map<number, MissileTrack>();

  /** Captures starting poses; live cast references receive the exact release origin from combat. */
  capture(combat: PowerupCombatState): void {
    this.tracks.clear();
    this.record(combat);
  }

  /** Remembers detached missiles across simulation slices, including a flight that ends later in this step. */
  record(combat: PowerupCombatState): void {
    for (const cast of combat.casts) {
      if (cast.kind === 'missile' && !cast.origin && !this.tracks.has(cast.id)) this.tracks.set(cast.id, {
        cast, launchedAt: combat.clockMs + POWERUP_RULES.missile.releaseMs - cast.elapsedMs,
      });
    }
    for (const projectile of combat.projectiles) {
      const { id, x, y, angle, elapsedMs } = projectile;
      const track = this.tracks.get(id);
      if (track) {
        track.projectile = projectile;
      } else {
        this.tracks.set(id, { launchedAt: combat.clockMs - elapsedMs, from: { x, y, angle, elapsedMs }, projectile });
      }
    }
  }

  /** Rebases starting poses and any detached corner history alongside an Endless section shift. */
  translateY(pixels: number, combat: PowerupCombatState): void {
    for (const [id, track] of this.tracks) {
      if (track.from) track.from.y += pixels;
      if (track.cast?.origin && !combat.casts.includes(track.cast)) {
        track.cast = { ...track.cast, origin: { x: track.cast.origin.x, y: track.cast.origin.y + pixels } };
      }
      // The stream replaced live projectiles; completed missiles retain their final corner history here.
      const live = combat.projectiles.find((projectile) => projectile.id === id);
      if (live) track.projectile = live;
      else if (track.projectile) track.projectile = { ...track.projectile,
        turns: track.projectile.turns.map((turn) => ({ ...turn, y: turn.y + pixels })) };
      if (!live && track.cast?.origin && !combat.effects.some((effect) => effect.id === id)) this.tracks.delete(id);
    }
  }

  /** Uses one display age for the attached cast, detached flight and confirmed contact. */
  sample(combat: PowerupCombatState, timeMs: number): {
    casts: PowerupCast[]; projectiles: Array<MissilePose & { id: number }>;
  } | undefined {
    if (!this.tracks.size) return undefined;
    const offsetMs = timeMs - combat.clockMs;
    const casts = combat.casts.map((cast) => ({ ...cast, elapsedMs: Math.max(0, cast.elapsedMs + offsetMs) }));
    const projectiles: Array<MissilePose & { id: number }> = [];
    for (const [id, track] of this.tracks) {
      const age = timeMs - track.launchedAt;
      if (age < 0) {
        if (track.cast?.origin) casts.push({ ...track.cast, origin: null, elapsedMs: POWERUP_RULES.missile.releaseMs + age });
        continue;
      }
      let to: (MissilePose & Pick<PowerupProjectile, 'turns'>) | undefined = combat.projectiles.find((projectile) => projectile.id === id);
      if (!to) {
        const impact = combat.effects.find((effect) => effect.id === id && effect.kind === 'missile' && effect.role === 'impact');
        if (!impact || impact.elapsedMs + offsetMs >= 0) continue;
        to = { ...impact, elapsedMs: combat.clockMs - impact.elapsedMs - track.launchedAt, turns: track.projectile?.turns ?? [] };
      }
      const origin = track.cast?.origin;
      const first = to.turns[0] ?? to;
      const from = track.from ?? { x: origin?.x ?? to.x, y: origin?.y ?? to.y,
        angle: origin ? Math.atan2(first.y - origin.y, first.x - origin.x) : to.angle, elapsedMs: 0 };
      projectiles.push({ id, ...sampleMissilePose(from, to, age) });
    }
    return { casts, projectiles };
  }
}
