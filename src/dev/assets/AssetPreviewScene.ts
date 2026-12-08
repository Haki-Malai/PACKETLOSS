import {
  Box3, BufferGeometry, Camera, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments,
  MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Scene, Vector3,
} from 'three';
import {
  ENEMY_CONFIG, ENEMY_SCARED_WARNING_DURATION_MS, PACKET_DEATH_ANIMATION, PACKET_DEATH_RECOVERY, PACKET_PORTAL_BLINK,
  SPRITE_SIZE, TILE_SIZE,
} from '../../config/constants';
import type { EnemyKey } from '../../game/domain/entities/EnemyEntity';
import { createEmptyCollisionTile } from '../../game/domain/world/CollisionGrid';
import type { EnemyEffect, LagZone, QuarantineWall, WorldMapData } from '../../game/domain/world/WorldState';
import { ArcadeAssets, ENEMY_WARNING_BLEND_MS } from '../../game/infrastructure/three/ArcadeAssets';
import { MULTIPLAYER_PACKET_APPEARANCES } from '../../game/infrastructure/three/PacketAppearances';
import { PacketLabels } from '../../game/infrastructure/three/PacketLabels';
import { EnemyEffects } from '../../game/infrastructure/three/EnemyEffects';
import { EnemyEatPresentation } from '../../game/infrastructure/three/EnemyEatPresentation';
import { WALL_HEIGHT } from '../../game/infrastructure/three/MazeGeometry';
import { MazeScene } from '../../game/infrastructure/three/MazeScene';
import { QuarantineWalls } from '../../game/infrastructure/three/QuarantineWalls';
import { TrojanDisguise } from '../../game/infrastructure/three/TrojanDisguise';
import {
  createEatEffectMesh, sampleEatEffect, setPointTransform,
} from '../../game/infrastructure/three/PickupPresentation';
import { addGameplayLighting, createMazeFloorMaterial } from '../../game/infrastructure/three/ScenePresentation';
import { sampleBlinkCadence } from '../../game/shared/blinkCadence';
import { createEatEffect, samplePickupPulse, type CollectibleKind } from '../../game/shared/pickupEffects';
import { ENEMY_EAT_DURATION_MS } from '../../game/shared/enemyEating';
import { ASSET_CATALOG, ENEMY_IDENTITIES, type AssetPreviewEntry } from './assetCatalog';
import type { PowerupPreviewAssets } from './PowerupPreviewAssets';

export interface AssetPreviewTransform {
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

interface PreviewTile {
  id: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

type TileCell = number | PreviewTile | null;
const CENTER = 128;
const NO_TRANSFORM: AssetPreviewTransform = { rotation: 0, flipX: false, flipY: false };
const MOVEMENT: Readonly<Record<string, readonly [number, number]>> = {
  'player-move-up': [0, -1], 'player-move-down': [0, 1],
  'player-move-left': [-1, 0], 'player-move-right': [1, 0],
};

/** One reusable inspection scene; its injected character assets belong to the caller. */
export class AssetPreviewScene {
  readonly scene = new Scene();
  readonly bounds = new Box3();
  private packet: Group;
  private packetShadow: Mesh;
  private readonly packets = new Map<string, { packet: Group; shadow: Mesh }>();
  private readonly labels = new Map<Group, PacketLabels>();
  private readonly enemies = new Map<EnemyKey, Group>();
  private readonly spamCopies: Group[] = [];
  private readonly enemyEffects = new EnemyEffects();
  private readonly quarantineWalls = new QuarantineWalls(TILE_SIZE);
  private trojanDisguise: TrojanDisguise | undefined;
  private readonly points = new Map<CollectibleKind, Mesh<BufferGeometry, MeshStandardMaterial>>();
  private readonly shadow: Mesh;
  private readonly floor = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), createMazeFloorMaterial());
  private readonly guide = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0x334e66, transparent: true, opacity: 0.6 }));
  private effect: Mesh<BufferGeometry, MeshBasicMaterial> | undefined;
  private enemyEating: EnemyEatPresentation | undefined;
  private maze: MazeScene | undefined;
  private powerup: Group | undefined;
  private entry = ASSET_CATALOG[0];
  private disposed = false;

  /** Allocates reusable preview actors and effects while leaving shared asset ownership with the caller. */
  constructor(private readonly assets: ArcadeAssets, private readonly powerups?: PowerupPreviewAssets) {
    try {
      addGameplayLighting(this.scene);
      this.floor.name = 'preview-floor';
      this.floor.position.set(CENTER, -0.06, CENTER);
      this.guide.name = 'tile-guide';
      this.guide.position.set(CENTER, 0.01, CENTER);
      const edge = TILE_SIZE / 2;
      this.guide.geometry.setAttribute('position', new Float32BufferAttribute([
        -edge, 0, -edge, edge, 0, -edge, edge, 0, -edge, edge, 0, edge,
        edge, 0, edge, -edge, 0, edge, -edge, 0, edge, -edge, 0, -edge,
      ], 3));
      this.guide.visible = false;
      this.scene.add(this.floor, this.guide, this.enemyEffects.group, this.quarantineWalls.group);

      for (const appearance of [undefined, ...MULTIPLAYER_PACKET_APPEARANCES]) {
        const packet = assets.createPacket(appearance);
        packet.position.set(CENTER, 0, CENTER);
        packet.visible = false;
        const shadow = assets.createContactShadow(SPRITE_SIZE.packet);
        packet.add(shadow);
        this.scene.add(packet);
        this.packets.set(appearance?.character ?? 'solo', { packet, shadow });
      }
      this.packet = this.packets.get('solo')!.packet;
      this.packetShadow = this.packets.get('solo')!.shadow;
      for (const key of ENEMY_IDENTITIES) {
        const enemy = assets.createEnemy(key);
        enemy.name = `enemy-${key}`;
        enemy.position.set(CENTER, 0, CENTER);
        enemy.add(assets.createContactShadow(SPRITE_SIZE.enemy));
        if (key === 'trojan') this.trojanDisguise = new TrojanDisguise(enemy, assets);
        this.enemies.set(key, enemy);
        this.scene.add(enemy);
      }
      for (let index = 0; index < ENEMY_CONFIG.spam.maxCount - 1; index += 1) {
        const copy = assets.createEnemy('spam');
        copy.name = `enemy-spam-copy-${index}`;
        copy.getObjectByName('character-model')!.scale.setScalar(ENEMY_CONFIG.spam.copyScale);
        copy.add(assets.createContactShadow(SPRITE_SIZE.enemy * ENEMY_CONFIG.spam.copyScale));
        this.spamCopies.push(copy);
        this.scene.add(copy);
      }
      for (const kind of ['base', 'power'] as const) {
        const mesh = new Mesh(kind === 'base' ? assets.pelletGeometry : assets.powerPelletGeometry,
          kind === 'base' ? assets.pelletMaterial : assets.powerPelletMaterial);
        mesh.name = `point-${kind}`;
        mesh.matrixAutoUpdate = false;
        setPointTransform(mesh.matrix, kind, CENTER, CENTER);
        this.points.set(kind, mesh);
        this.scene.add(mesh);
      }
      this.shadow = assets.createContactShadow(SPRITE_SIZE.packet);
      this.shadow.position.set(CENTER, 0.035, CENTER);
      this.scene.add(this.shadow);
      this.select(this.entry);
    } catch (error) {
      this.disposeOwnedResources();
      throw error;
    }
  }

  /** Resets the previous sample, applies gallery identity/score examples, and frames the asset. */
  select(entry: AssetPreviewEntry, transform: AssetPreviewTransform = NO_TRANSFORM): void {
    if (this.disposed) return;
    if (!ASSET_CATALOG.some((candidate) => candidate.id === entry.id)) throw new Error(`Unknown preview asset: ${entry.id}`);
    this.clearSelection();
    this.entry = entry;
    if (entry.category === 'Powerups') {
      const preview = this.powerups?.get(entry.id);
      if (!preview) throw new Error(`Powerup assets have not loaded: ${entry.id}`);
      this.powerup = preview.model.scene;
      const center = preview.bounds.getCenter(new Vector3());
      this.powerup.position.set(CENTER - center.x, 0, CENTER - center.z);
      this.scene.add(this.powerup);
      this.bounds.copy(preview.bounds).translate(this.powerup.position).expandByScalar(1);
      this.updateStage();
      return;
    }
    const selectedPacket = this.packets.get(entry.appearance?.character ?? 'solo')!;
    this.packet = selectedPacket.packet;
    this.packetShadow = selectedPacket.shadow;
    this.setBounds(18, 18, 15);
    if (entry.appearance && entry.score !== undefined) {
      let labels = this.labels.get(this.packet);
      if (!labels) {
        labels = new PacketLabels(entry.appearance.color);
        this.labels.set(this.packet, labels);
        this.packet.add(labels.group);
      }
      labels.group.visible = true;
      labels.setIdentity('PLAYER', entry.score);
      this.assets.setPacketScore(this.packet, entry.score);
      this.setBounds(32, 32, 24);
      this.bounds.min.y = -5;
    }
    if (entry.category === 'Packet' || entry.id.startsWith('effect-')) {
      this.packet.visible = true;
      if (entry.id === 'player-death') this.setBounds(24, 24, 19);
      if (entry.id === 'player-eating' || entry.id.startsWith('effect-')) {
        this.effect = createEatEffectMesh(this.pointKind() === 'power' ? this.assets.powerPelletGeometry : this.assets.pelletGeometry, CENTER, CENTER);
        this.scene.add(this.effect);
      }
    } else if (entry.category === 'Enemies') {
      this.enemies.get(this.enemyKey())!.visible = true;
      if (entry.id.endsWith('-patrol') || entry.id.endsWith('-lag')) this.setBounds(52, 52, 15);
      if (entry.id.endsWith('-chase')) this.setBounds(64, 48, 15);
      if (entry.id.endsWith('-split')) this.setBounds(50, 50, 15);
      if (entry.id.endsWith('-walls')) this.setBounds(80, 64, 18);
      if (entry.id === 'enemy-quarantine-walls') {
        const map = buildPreviewMap('quarantine-demo', NO_TRANSFORM);
        this.maze = new MazeScene({ map });
        this.maze.group.position.set(CENTER - map.widthInPixels / 2, 0, CENTER - map.heightInPixels / 2);
        this.quarantineWalls.group.position.copy(this.maze.group.position);
        this.scene.add(this.maze.group);
      }
      if (entry.id === 'enemy-ping-ping') {
        const diameter = ENEMY_CONFIG.ping.rangeTiles * TILE_SIZE * 2 + 4;
        this.setBounds(diameter, diameter, 15);
      }
    } else if (entry.id.startsWith('point-')) {
      this.points.get(this.pointKind())!.visible = true;
      this.setBounds(8, 8, 5);
    } else if (entry.id === 'other-shadow') {
      this.shadow.visible = true;
      this.setBounds(14, 14, 2);
    } else {
      const map = buildPreviewMap(entry.id, transform);
      this.maze = new MazeScene({ map });
      this.maze.group.position.set(CENTER - map.widthInPixels / 2, 0, CENTER - map.heightInPixels / 2);
      this.scene.add(this.maze.group);
      this.setBounds(map.widthInPixels + 2, map.heightInPixels + 2, entry.id === 'other-floor' ? 1 : WALL_HEIGHT + 1);
    }
    if (entry.id === 'player-enemy-eating' || entry.id.endsWith('-eaten')) {
      const enemy = this.enemies.get(entry.id === 'player-enemy-eating' ? 'virus' : this.enemyKey())!;
      enemy.visible = true;
      enemy.position.x = CENTER + 7;
      this.packet.position.x = CENTER - 4;
      this.packet.visible = true;
      this.enemyEating = new EnemyEatPresentation();
      this.scene.add(this.enemyEating.group);
      this.setBounds(30, 24, 15);
    } else if (entry.id.endsWith('-returning')) {
      this.maze = new MazeScene({ map: buildPreviewMap('other-prison', NO_TRANSFORM) });
      this.maze.group.position.set(CENTER + 8, 0, CENTER + 8);
      this.scene.add(this.maze.group);
      this.setBounds(54, 54, 15);
    }
    this.updateStage();
  }

  /** Samples the selected presentation and its camera-facing identity without running gameplay. */
  sample(timeMs: number, camera: Camera): void {
    if (this.disposed) return;
    const duration = this.entry.durationMs;
    const elapsed = Math.min(duration, Math.max(0, timeMs));
    if (this.entry.category === 'Powerups') {
      this.powerups?.sample(this.entry.id, elapsed);
      return;
    }
    const id = this.entry.id;
    if (id === 'point-power') {
      const powerPoint = this.points.get('power')!;
      setPointTransform(powerPoint.matrix, 'power', CENTER, CENTER, elapsed / 1000);
      powerPoint.matrixWorldNeedsUpdate = true;
    }
    let deathProgress: number | null = null;
    let visible = true;
    if (id === 'player-death') {
      if (elapsed < PACKET_DEATH_ANIMATION.durationMs) deathProgress = elapsed / PACKET_DEATH_ANIMATION.durationMs;
      else visible = sampleBlinkCadence(elapsed - PACKET_DEATH_ANIMATION.durationMs,
        PACKET_DEATH_RECOVERY.durationMs, PACKET_DEATH_RECOVERY).visible;
    } else if (id === 'player-recovery') {
      visible = sampleBlinkCadence(elapsed, PACKET_DEATH_RECOVERY.durationMs, PACKET_DEATH_RECOVERY).visible;
    } else if (id === 'player-portal') {
      visible = elapsed >= PACKET_PORTAL_BLINK.durationMs || Math.floor(elapsed / PACKET_PORTAL_BLINK.intervalMs) % 2 === 0;
    }
    const movement = MOVEMENT[id];
    this.packet.rotation.y = movement ? -Math.atan2(movement[1], movement[0]) : 0;
    const eatingFrame = this.effect ? samplePickupPulse(elapsed) * 3 : 0;
    this.assets.setPacketFrame(this.packet, eatingFrame);
    this.assets.setPacketMotion(this.packet, movement?.[0] ?? 0, movement?.[1] ?? 0, movement ? 1 : 0);
    this.assets.setPacketDeathProgress(this.packet, deathProgress);
    const powerAmount = id === 'player-powered'
      ? MathUtils.smootherstep(elapsed, 0, 320) * (1 - MathUtils.smootherstep(elapsed, duration - 320, duration))
      : id === 'player-power-warning' || this.enemyEating !== undefined ? 1 : 0;
    this.assets.setPacketPower(this.packet,
      id === 'player-powered' || id === 'player-power-warning' || this.enemyEating !== undefined,
      id === 'player-power-warning', powerAmount);
    this.assets.setPacketEnemyEatProgress(this.packet,
      this.enemyEating && elapsed < ENEMY_EAT_DURATION_MS ? elapsed / ENEMY_EAT_DURATION_MS : null);
    this.packet.visible = (this.entry.category === 'Packet' || this.effect !== undefined || this.enemyEating !== undefined) && visible;
    this.packetShadow.visible = deathProgress === null || deathProgress < 0.94;

    if (this.entry.category === 'Enemies') {
      const key = this.enemyKey();
      const scaredExpression = id.endsWith('-scared') || id.endsWith('-warning');
      const scaredAmount = id.endsWith('-scared')
        ? MathUtils.smootherstep(elapsed, 0, 240) * (1 - MathUtils.smootherstep(elapsed, duration - 320, duration))
        : scaredExpression ? 1 : 0;
      this.assets.setEnemyAppearance(this.enemies.get(key)!, scaredExpression ? 'scared' : key, scaredExpression, scaredAmount,
        id.endsWith('-warning') ? warningTintAt(elapsed) : undefined);
      this.sampleEnemyDemo(elapsed);
      if (id.endsWith('-returning')) {
        const enemy = this.enemies.get(key)!;
        const distance = Math.min(64, elapsed * 64 / 1400);
        enemy.position.set(CENTER - 16 + Math.min(32, distance), 0, CENTER - 16 + Math.max(0, distance - 32));
        this.assets.setEnemyReturnProgress(enemy, elapsed < 1680 ? 1 - MathUtils.smootherstep(elapsed, 1400, 1680) : null, true);
      }
    }
    if (this.enemyEating) {
      const enemy = this.enemies.get(id === 'player-enemy-eating' ? 'virus' : this.enemyKey())!;
      this.assets.setEnemyAppearance(enemy, 'scared', true, 1);
      this.assets.setEnemyReturnProgress(enemy, Math.min(1, elapsed / ENEMY_EAT_DURATION_MS), true);
    }
    this.assets.sampleAnimation(elapsed / 1000, true);
    this.assets.facePacket(this.packet, camera);
    this.labels.get(this.packet)?.faceCamera(camera);
    if (this.enemyEating) {
      this.enemyEating.sample(this.enemies.get(id === 'player-enemy-eating' ? 'virus' : this.enemyKey())!,
        this.packet.getObjectByName('pickup-target')!, elapsed / ENEMY_EAT_DURATION_MS);
    }
    if (this.effect) {
      const effect = createEatEffect(this.pointKind(), CENTER, CENTER);
      effect.elapsedMs = elapsed;
      sampleEatEffect(this.effect, effect, this.packet.getObjectByName('pickup-target')!);
    }
  }

  setTileGuide(visible: boolean): void {
    this.guide.visible = visible;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSelection();
    this.disposeOwnedResources();
  }

  /** Releases preview-owned geometry and effects without disposing shared character and point assets. */
  private disposeOwnedResources(): void {
    for (const labels of this.labels.values()) labels.dispose();
    this.labels.clear();
    this.effect?.material.dispose();
    this.enemyEating?.dispose();
    this.maze?.dispose();
    this.enemyEffects.dispose();
    this.quarantineWalls.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.guide.geometry.dispose();
    this.guide.material.dispose();
    this.scene.clear();
  }

  /** Restores reusable actors and hides transient effects before selecting or seeking a sample. */
  private clearSelection(): void {
    this.powerup?.removeFromParent();
    this.powerup = undefined;
    this.packet.visible = false;
    this.packetShadow.visible = true;
    this.packet.rotation.set(0, 0, 0);
    this.packet.position.set(CENTER, 0, CENTER);
    this.assets.setPacketFrame(this.packet, 0);
    this.assets.setPacketMotion(this.packet, 0, 0, 0);
    this.assets.setPacketDeathProgress(this.packet, null);
    this.assets.setPacketPower(this.packet, false, false, 0);
    this.assets.setPacketEnemyEatProgress(this.packet, null);
    this.assets.setPacketScore(this.packet, null);
    const labels = this.labels.get(this.packet);
    if (labels) labels.group.visible = false;
    for (const [key, enemy] of this.enemies) {
      enemy.visible = false;
      enemy.position.set(CENTER, 0, CENTER);
      this.assets.setEnemyAppearance(enemy, key, false, 0);
      this.assets.setEnemyReturnProgress(enemy, null, true);
    }
    for (const copy of this.spamCopies) {
      copy.visible = false;
      this.assets.setEnemyAppearance(copy, 'spam', false, 0);
    }
    this.enemyEffects.sync([], []);
    this.quarantineWalls.sync([]);
    this.quarantineWalls.group.position.set(0, 0, 0);
    this.trojanDisguise?.sync(false, 0);
    this.points.forEach((point) => { point.visible = false; });
    this.shadow.visible = false;
    if (this.enemyEating) {
      this.scene.remove(this.enemyEating.group);
      this.enemyEating.dispose();
      this.enemyEating = undefined;
    }
    if (this.effect) {
      this.scene.remove(this.effect);
      this.effect.material.dispose();
      this.effect = undefined;
    }
    if (this.maze) {
      this.scene.remove(this.maze.group);
      this.maze.dispose();
      this.maze = undefined;
    }
    this.assets.sampleAnimation(0);
  }

  /** Samples authored ability examples with the same visual helpers used by live gameplay. */
  private sampleEnemyDemo(elapsed: number): void {
    const id = this.entry.id;
    const enemy = this.enemies.get(this.enemyKey())!;
    const effects: EnemyEffect[] = [];
    const zones: LagZone[] = [];
    const walls: QuarantineWall[] = [];
    if (id === 'enemy-firewall-patrol' || id === 'enemy-lag-lag') {
      const speed = id === 'enemy-lag-lag' ? ENEMY_CONFIG.lag.speed : ENEMY_CONFIG.firewall.speed;
      const position = patrolAt(elapsed, speed);
      enemy.position.set(position.x, 0, position.y);
    } else if (id === 'enemy-virus-chase') {
      // An authored open-corridor route illustrates pursuit without running game AI in the inspector.
      const distance = elapsed * 60 * ENEMY_CONFIG.virus.speed / 1000;
      enemy.position.set(CENTER - 24 + Math.min(48, distance), 0, CENTER - 16 + Math.min(32, Math.max(0, distance - 48)));
      this.packet.position.set(CENTER + 24, 0, CENTER + 16);
      this.packet.visible = true;
    } else if (id === 'enemy-ping-ping') {
      const target = { x: CENTER + TILE_SIZE * 3, y: CENTER };
      effects.push({ kind: 'ping', x: CENTER, y: CENTER, target,
        radius: ENEMY_CONFIG.ping.rangeTiles * TILE_SIZE, ageMs: elapsed, durationMs: ENEMY_CONFIG.ping.pulseDurationMs });
      enemy.position.set(CENTER + Math.min(TILE_SIZE * 3, elapsed * 60 * ENEMY_CONFIG.ping.speed / 1000), 0, CENTER);
      this.packet.position.set(target.x, 0, target.y + Math.min(TILE_SIZE * 3, elapsed * 0.03));
      this.packet.visible = true;
    } else if (id === 'enemy-spam-split') {
      const count = Math.min(this.spamCopies.length, Math.floor(elapsed / ENEMY_CONFIG.spam.splitIntervalMs));
      const offsets = [[-TILE_SIZE, 0], [TILE_SIZE, 0], [0, TILE_SIZE]];
      this.spamCopies.forEach((copy, index) => {
        this.assets.setEnemyActive(copy, index < count, elapsed / 1000, (index + 1) * ENEMY_CONFIG.spam.splitIntervalMs / 1000);
        copy.position.set(CENTER + offsets[index][0], 0, CENTER + offsets[index][1]);
      });
      if (count > 0) effects.push({ kind: 'split', x: CENTER, y: CENTER, radius: TILE_SIZE,
        ageMs: elapsed - count * ENEMY_CONFIG.spam.splitIntervalMs, durationMs: ENEMY_CONFIG.spam.splitEffectDurationMs });
    }
    if (id === 'enemy-lag-lag') {
      const lastDrop = Math.floor(elapsed / ENEMY_CONFIG.lag.dropIntervalMs);
      for (let drop = Math.max(1, lastDrop - ENEMY_CONFIG.lag.maxZones + 1); drop <= lastDrop; drop += 1) {
        const bornAt = drop * ENEMY_CONFIG.lag.dropIntervalMs;
        const position = patrolAt(bornAt, ENEMY_CONFIG.lag.speed);
        const tile = { x: Math.round((position.x - CENTER) / TILE_SIZE), y: Math.round((position.y - CENTER) / TILE_SIZE) };
        zones.push({ tile, x: CENTER + tile.x * TILE_SIZE, y: CENTER + tile.y * TILE_SIZE,
          radius: TILE_SIZE * ENEMY_CONFIG.lag.radiusTiles, ageMs: elapsed - bornAt, durationMs: ENEMY_CONFIG.lag.zoneDurationMs });
      }
    }
    if (id === 'enemy-quarantine-walls' && elapsed >= 500 && elapsed < 7500) {
      walls.push({ tile: { x: 1, y: 1 }, side: 'right', source: { x: 4, y: 4 },
        ageMs: elapsed - 500, durationMs: 7000 });
      effects.push({ kind: 'quarantine', x: CENTER, y: CENTER, radius: TILE_SIZE * 2,
        ageMs: elapsed - 500, durationMs: 650 });
    }
    if (id === 'enemy-trojan-disguise') {
      const revealAge = elapsed - 2000;
      const grace = ENEMY_CONFIG.trojan.revealGraceMs;
      this.trojanDisguise?.sync(revealAge < 0, Math.max(0, grace - revealAge),
        ENEMY_CONFIG.trojan.disguiseDurationMs - elapsed, true);
      if (revealAge >= 0 && revealAge < grace) effects.push({
        kind: 'trojan', x: CENTER, y: CENTER, radius: TILE_SIZE * 1.5, ageMs: revealAge, durationMs: grace,
      });
    }
    this.maze?.syncQuarantineWalls(walls);
    this.quarantineWalls.sync(walls);
    this.enemyEffects.sync(effects, zones);
  }

  private enemyKey(): EnemyKey {
    return ENEMY_IDENTITIES.find((key) => this.entry.id.startsWith(`enemy-${key}-`))!;
  }

  private pointKind(): CollectibleKind {
    return this.entry.id.endsWith('-power') ? 'power' : 'base';
  }

  private setBounds(width: number, depth: number, height: number): void {
    this.bounds.set(new Vector3(CENTER - width / 2, -0.1, CENTER - depth / 2), new Vector3(CENTER + width / 2, height, CENTER + depth / 2));
  }

  private updateStage(): void {
    const width = Math.max(TILE_SIZE * 2, Math.ceil((this.bounds.max.x - this.bounds.min.x) / TILE_SIZE) * TILE_SIZE);
    const depth = Math.max(TILE_SIZE * 2, Math.ceil((this.bounds.max.z - this.bounds.min.z) / TILE_SIZE) * TILE_SIZE);
    this.floor.scale.set(width, 1, depth);
  }
}

function patrolAt(elapsedMs: number, speed: number): { x: number; y: number } {
  const edge = TILE_SIZE * 2;
  const distance = (elapsedMs * 60 * speed / 1000) % (edge * 4);
  if (distance < edge) return { x: CENTER - TILE_SIZE + distance, y: CENTER - TILE_SIZE };
  if (distance < edge * 2) return { x: CENTER + TILE_SIZE, y: CENTER - TILE_SIZE + distance - edge };
  if (distance < edge * 3) return { x: CENTER + TILE_SIZE - (distance - edge * 2), y: CENTER + TILE_SIZE };
  return { x: CENTER - TILE_SIZE, y: CENTER + TILE_SIZE - (distance - edge * 3) };
}

/** Reconstructs a scared warning's current color blend directly from the preview playhead. */
function warningTintAt(elapsedMs: number): number {
  const blink = sampleBlinkCadence(elapsedMs, ENEMY_SCARED_WARNING_DURATION_MS, PACKET_DEATH_RECOVERY);
  if (!blink.previousToggleAtMs || !blink.nextToggleAtMs) return Number(blink.visible);
  const blend = MathUtils.smootherstep(elapsedMs - blink.previousToggleAtMs, 0, ENEMY_WARNING_BLEND_MS);
  return blink.visible ? blend : 1 - blend;
}

function buildPreviewMap(id: string, transform: AssetPreviewTransform): WorldMapData {
  let rows: TileCell[][];
  if (id === 'wall-straight') rows = [[0], [0], [0]];
  else if (id === 'wall-corner') rows = [[2, { id: 0, rotation: 90 }], [0, null]];
  else if (id === 'quarantine-demo') rows = [
    [null, { id: 0, rotation: 90 }, { id: 0, rotation: 90 }, null],
    [null, { id: 1, rotation: 90 }, { id: 1, rotation: 90 }, null],
    [null, { id: 0, rotation: 270 }, { id: 0, rotation: 270 }, null],
  ];
  else if (id === 'other-prison-run') rows = [[16, 16, 16]];
  else if (id === 'other-prison-junction') rows = [[{ id: 0, flipX: true }, 16, 0]];
  else if (id === 'other-sign') rows = [[17, 18, 19, 20, 21]];
  else if (id === 'other-floor') rows = [[99]];
  else rows = [[{ id: id === 'other-prison' ? 16 : Number(id.slice('wall-'.length)), ...transform }]];
  const width = rows[0].length;
  const height = rows.length;
  return {
    width, height, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE,
    widthInPixels: width * TILE_SIZE, heightInPixels: height * TILE_SIZE,
    tiles: rows.map((row, y) => row.map((cell, x) => {
      const tile: PreviewTile | null = typeof cell === 'number' ? { id: cell } : cell;
      return {
        x, y, rawGid: tile ? tile.id + 1 : 0, gid: tile ? tile.id + 1 : null, localId: tile?.id ?? null,
        rotation: (tile?.rotation ?? 0) * Math.PI / 180, flipX: tile?.flipX ?? false, flipY: tile?.flipY ?? false,
        collision: createEmptyCollisionTile(),
      };
    })),
    collisionByGid: new Map(), spawnObjects: [],
  };
}
