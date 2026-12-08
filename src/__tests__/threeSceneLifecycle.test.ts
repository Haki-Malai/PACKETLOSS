import {
  BufferGeometry,
  Group,
  InstancedMesh,
  LineSegments,
  Material,
  Matrix4,
  Quaternion,
  Vector3,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Texture,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Camera3D } from '../engine/camera3d';
import { EnemyEntity } from '../game/domain/entities/EnemyEntity';
import { PacketEntity } from '../game/domain/entities/PacketEntity';
import { MovementRules } from '../game/domain/services/MovementRules';
import { CollisionGrid, createEmptyCollisionTile } from '../game/domain/world/CollisionGrid';
import { WorldState, type WorldMapData } from '../game/domain/world/WorldState';
import { CollectibleSystem } from '../game/systems/CollectibleSystem';
import { RenderSystem } from '../game/systems/RenderSystem';
import { ScoreBonusSystem } from '../game/systems/ScoreBonusSystem';
import { setPointTransform } from '../game/infrastructure/three/PickupPresentation';
import { createCharacterAssets } from './fixtures/characterFixtures';

/** Builds an authored scene with optional bonus icons and a covered data bit. */
function createSceneHarness(withBonuses = false) {
  const tiles = Array.from({ length: 3 }, (_, y) => Array.from({ length: 4 }, (_, x) => ({
    x,
    y,
    rawGid: 1,
    gid: 1,
    localId: x === 1 && y === 1 ? 16 : x === 1 && y === 2 ? 17 : 1,
    rotation: 0,
    flipX: false,
    flipY: false,
    collision: x === 0 && y === 0
      ? { ...createEmptyCollisionTile(), collides: true, up: true, down: true, left: true, right: true }
      : createEmptyCollisionTile(),
  })));
  const map: WorldMapData = {
    width: 4,
    height: 3,
    tileWidth: 16,
    tileHeight: 16,
    widthInPixels: 64,
    heightInPixels: 48,
    tiles,
    collisionByGid: new Map(),
    spawnObjects: [],
    collectibleObjects: [
      { type: 'pellet', x: 8, y: 24 },
      { type: 'power-pellet', x: 56, y: 24 },
      ...(withBonuses ? [{ type: 'pellet', x: 24, y: 8 }] : []),
    ],
  };
  const packet = new PacketEntity({ x: 0, y: 1 }, 10, 10);
  packet.x = 8;
  packet.y = 24;
  const enemy = new EnemyEntity({
    key: 'firewall', tile: { x: 2, y: 1 }, direction: 'left', speed: 1, displayWidth: 11, displayHeight: 11,
  });
  enemy.x = 40;
  enemy.y = 24;
  const world = new WorldState({
    map,
    tileSize: 16,
    collisionGrid: new CollisionGrid(tiles.map((row) => row.map((tile) => tile.collision))),
    packetSpawnTile: packet.tile,
    packet,
    enemies: [enemy],
    enemyJailBounds: { minX: 1, maxX: 2, y: 1 },
  });
  const camera = new Camera3D();
  camera.setBounds(64, 48);
  camera.setZoom(5);
  camera.setViewport(160, 120);
  camera.startFollow(world.packet, 0.09, 0.09);
  camera.snapToFollowTarget();
  const renderer = { pixelRatio: 1, render: vi.fn(), dispose: vi.fn() };
  const collectibles = new CollectibleSystem(world);
  const assets = createCharacterAssets();
  const bonuses: ScoreBonusSystem | undefined = withBonuses
    ? new ScoreBonusSystem(world, collectibles, [
        { x: 1, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 2 }, { x: 2, y: 2 }, { x: 3, y: 2 },
      ], (pickup) => system.absorbScoreBonus(pickup))
    : undefined;
  if (bonuses) vi.spyOn(assets, 'createScoreBonus').mockImplementation(() => new Group());
  const system = new RenderSystem(world, renderer, camera, collectibles, assets, undefined, bonuses);
  return { world, enemy, camera, renderer, collectibles, system, bonuses };
}

type DisposableResource = BufferGeometry | Material | Texture | InstancedMesh;

function sceneResources(scene: Object3D): Set<DisposableResource> {
  const resources = new Set<DisposableResource>();
  scene.traverse((object) => {
    if (!(object instanceof Mesh || object instanceof LineSegments)) return;
    const drawable = object as Mesh<BufferGeometry, Material | Material[]>;
    resources.add(drawable.geometry);
    const materials = Array.isArray(drawable.material) ? drawable.material : [drawable.material];
    for (const material of materials) {
      resources.add(material);
      if ((material instanceof MeshBasicMaterial || material instanceof MeshStandardMaterial) && material.map) {
        resources.add(material.map);
      }
    }
    if (object instanceof InstancedMesh) resources.add(object);
  });
  return resources;
}

describe('Three.js scene lifecycle', () => {
  it('absorbs the awarded icon from its displayed pose and freezes its arrival with the gameplay clock', () => {
    const { world, system, bonuses } = createSceneHarness(true);
    const first = system.scene.getObjectByName('score-bonus-bug')!;
    const second = system.scene.getObjectByName('score-bonus-key')!;
    system.capturePreviousState();
    system.update(450);
    system.render();
    expect(first.visible).toBe(true);
    expect(second.visible).toBe(true);
    expect(['cloud', 'wifi', 'chip'].every((kind) =>
      system.scene.getObjectByName(`score-bonus-${kind}`)?.visible)).toBe(true);
    expect([first.position.x, second.position.x]).toEqual([24, 56]);
    first.updateMatrix();
    const initialPose = first.matrix.clone();
    const startScale = first.scale.x;

    world.packet.x = 24;
    world.packet.y = 8;
    bonuses!.update(0);
    system.render();
    first.updateMatrix();
    expect(world.scoreBonusMultiplier).toBe(1.5);
    expect(first.visible).toBe(true);
    expect(first.matrix.equals(initialPose)).toBe(true);
    system.capturePreviousState();
    system.update(90);
    system.render(0.5);
    const partialScale = first.scale.x;
    expect(partialScale).toBeLessThan(startScale);
    system.render(1);
    expect(first.scale.x).toBeLessThan(partialScale);
    expect(first.position.y).toBeGreaterThan(initialPose.elements[13]);
    const halfScale = first.scale.x;
    world.isMoving = false;
    system.update(900);
    system.render();
    expect(first.scale.x).toBe(halfScale);
    world.isMoving = true;
    system.capturePreviousState();
    system.update(100);
    system.render();
    expect(first.visible).toBe(false);
    expect(second.visible).toBe(true);
    expect(second.position.x).toBe(56);
    system.destroy();
  });

  it.each(['teleport', 'death', 'clear'] as const)('cancels a multiplier handoff on %s', (event) => {
    const { world, system, bonuses } = createSceneHarness(true);
    system.render();
    world.packet.x = 24;
    world.packet.y = 8;
    bonuses!.update(0);
    system.render();
    const icon = system.scene.getObjectByName('score-bonus-bug')!;
    expect(icon.visible).toBe(true);
    if (event === 'teleport') new MovementRules(world.tileSize).setEntityTile(world.packet, { x: 3, y: 1 });
    if (event === 'death') world.packet.deathAnimationRemainingMs = 900;
    if (event === 'clear') bonuses!.clearLevel();
    system.render();
    expect(icon.visible).toBe(false);
    system.destroy();
  });

  it('translates an absorbing multiplier with the Packet when an Endless section changes coordinates', () => {
    const { world, system, bonuses } = createSceneHarness(true);
    world.packet.x = 24;
    world.packet.y = 8;
    bonuses!.update(0);
    system.capturePreviousState();
    system.update(80);
    system.render();
    const icon = system.scene.getObjectByName('score-bonus-bug')!;
    const before = icon.position.clone();
    const rotation = icon.quaternion.clone();
    world.packet.y += 16;
    world.packet.tile.y += 1;
    system.onEndlessShift(16);
    system.render();
    expect(icon.visible).toBe(true);
    expect(icon.position.z).toBeCloseTo(before.z + 16);
    expect(icon.position.y).toBeCloseTo(before.y);
    expect(icon.quaternion.angleTo(rotation)).toBeLessThan(1e-7);
    system.destroy();
  });

  it('shows duplicate random icon kinds and releases extra models after their sections leave', () => {
    const { system, bonuses } = createSceneHarness(true);
    const original = bonuses!.getPickups();
    const duplicate = { ...original[0], x: 40, y: 40 };
    const getPickups = vi.spyOn(bonuses!, 'getPickups').mockReturnValue([...original, duplicate]);
    system.render();
    const extra = system.scene.getObjectByName('score-bonus-bug-2');
    expect(extra?.visible).toBe(true);
    expect(extra?.position.x).toBe(40);
    getPickups.mockReturnValue(original);
    system.render();
    expect(system.scene.getObjectByName('score-bonus-bug-2')).toBeUndefined();
    system.destroy();
  });

  it('hides covered bits without changing collection state and restores them when the icon leaves', () => {
    const { world, system, bonuses, collectibles } = createSceneHarness(true);
    const bits = system.scene.getObjectByName('pellets-base') as InstancedMesh;
    system.render();
    expect(bits.count).toBe(1);
    const matrix = new Matrix4();
    bits.getMatrixAt(0, matrix);
    expect(new Vector3().setFromMatrixPosition(matrix).x).toBe(8);
    expect(collectibles.getPointCount()).toBe(3);

    world.packet.x = 24;
    world.packet.y = 8;
    bonuses!.update(0);
    system.render();
    expect(bits.count).toBe(2);
    expect(collectibles.getPointCount()).toBe(3);
    collectibles.update(0);
    system.render();
    expect(bits.count).toBe(1);
    expect(collectibles.getPointCount()).toBe(2);
    system.destroy();
  });

  it('gives all five icons the power-core turn and freezes it while paused', () => {
    const { world, system, bonuses } = createSceneHarness(true);
    const matrix = new Matrix4();
    const expected = new Quaternion();
    const position = new Vector3();
    const scale = new Vector3();
    for (const time of [0, 1.5, 3, 4.5, 6]) {
      if (time > 0) system.update(1500);
      system.render();
      for (const pickup of bonuses!.getPickups()) {
        const model = system.scene.getObjectByName(`score-bonus-${pickup.kind}`)!;
        setPointTransform(matrix, 'power', pickup.x, pickup.y, time);
        matrix.decompose(position, expected, scale);
        expect(model.quaternion.angleTo(expected)).toBeLessThan(1e-7);
      }
    }
    const bug = system.scene.getObjectByName('score-bonus-bug')!;
    const pausedRotation = bug.quaternion.clone();
    world.isMoving = false;
    system.update(1500);
    system.render();
    expect(bug.quaternion.equals(pausedRotation)).toBe(true);
    system.destroy();
  });

  it('disposes active and cached GPU resources once, including retired effects and sign lettering', () => {
    const { system, world, enemy, renderer, collectibles } = createSceneHarness();
    const calls = new Map<DisposableResource, () => number>();
    const captureResources = (): void => {
      for (const resource of sceneResources(system.scene)) {
        if (!calls.has(resource)) {
          const spy = vi.spyOn(resource, 'dispose');
          calls.set(resource, () => spy.mock.calls.length);
        }
      }
    };
    collectibles.update(16);
    for (let frame = 0; frame < 4; frame += 1) {
      world.packetAnimation.frame = frame;
      world.enemyAnimations.set(enemy, { key: 'firewallIdle', frame, elapsedMs: 0, forward: 1 });
      system.render();
      captureResources();
    }
    for (const key of ['virus', 'lag', 'spam', 'firewall'] as const) {
      enemy.key = key;
      system.render();
      captureResources();
    }
    enemy.state.scared = true;
    world.enemyScaredTimers.set(enemy, 3000);
    system.render();
    captureResources();
    const effect = system.scene.getObjectByName('pellet-effect') as Mesh<BufferGeometry, MeshBasicMaterial>;
    expect(effect).toBeDefined();
    expect(system.scene.getObjectByName('sign-artwork')).toBeDefined();
    collectibles.update(collectibles.getEatEffects()[0].durationMs);
    system.render();
    expect(system.scene.getObjectByName('pellet-effect')).toBeUndefined();
    expect(calls.get(effect.material)?.()).toBe(1);

    system.destroy();
    system.destroy();

    for (const count of calls.values()) expect(count()).toBe(1);
    expect(system.scene.children).toHaveLength(0);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    renderer.render.mockClear();
    system.render();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('keeps poses, blinking, eat effects, and projected coordinates fixed between simulation updates', () => {
    const { system, world, enemy, camera, collectibles } = createSceneHarness();
    collectibles.update(16);
    world.isMoving = false;
    world.packetAnimation.frame = 2;
    world.packet.portalBlinkRemainingMs = 1000;
    world.packet.portalBlinkElapsedMs = 120;
    enemy.state.scared = true;
    world.enemyScaredTimers.set(enemy, 700);
    world.enemyScaredWarnings.set(enemy, { elapsedMs: 500, nextToggleAtMs: 600, showBaseColor: true });
    world.enemyAnimations.set(enemy, { key: 'scaredIdle', frame: 3, elapsedMs: 40, forward: 1 });
    system.render();
    const packet = system.scene.getObjectByName('packet')!;
    const enemyModel = system.scene.getObjectByName('enemy-firewall')!;
    const packetBody = packet.getObjectByName('hologram-model')!;
    const enemyBody = enemyModel.getObjectByName('body') as Mesh<BufferGeometry, MeshStandardMaterial>;
    const effect = system.scene.getObjectByName('pellet-effect') as Mesh<BufferGeometry, MeshBasicMaterial>;
    const snapshot = () => ({
      packetPosition: packet.position.toArray(),
      packetVisible: packet.visible,
      packetPose: packetBody.position.toArray(),
      enemyPosition: enemyModel.position.toArray(),
      enemyPose: enemyBody.position.toArray(),
      enemyColor: enemyBody.material.color.getHex(),
      effectScale: effect.scale.toArray(),
      effectOpacity: effect.material.opacity,
      effectElapsed: collectibles.getEatEffects()[0]?.elapsedMs,
      camera: camera.camera.matrixWorld.toArray(),
      projection: camera.camera.projectionMatrix.toArray(),
      pickedPoint: camera.screenToWorld(57, 43),
      warning: { ...world.enemyScaredWarnings.get(enemy) },
    });
    const paused = snapshot();
    expect(paused.packetVisible).toBe(false);
    for (let frame = 0; frame < 20; frame += 1) system.render();
    expect(snapshot()).toEqual(paused);
    system.destroy();
  });

  it('shows collision edges and entity/hover markers only while debug is enabled', () => {
    const { system, world } = createSceneHarness();
    system.render();
    const debug = system.scene.getObjectByName('collision-debug')!;
    const markers = debug.getObjectByName('debug-markers') as LineSegments<BufferGeometry>;
    expect(debug.visible).toBe(false);
    world.collisionDebugEnabled = true;
    world.hoveredDebugTile = { x: 3, y: 2 };
    system.render();
    expect(debug.visible).toBe(true);
    expect(markers.geometry.drawRange.count).toBe(24);
    const positions = markers.geometry.getAttribute('position');
    expect(positions.getX(16)).toBe(49);
    expect(positions.getZ(16)).toBe(33);
    world.hoveredDebugTile = null;
    system.render();
    expect(markers.geometry.drawRange.count).toBe(16);
    world.collisionDebugEnabled = false;
    system.render();
    expect(debug.visible).toBe(false);
    system.destroy();
  });
});
