import { Group, MathUtils, Mesh, Object3D } from 'three';
import { ENEMY_CONFIG } from '../../../config/constants';
import { ArcadeAssets } from './ArcadeAssets';
import { setPointTransform } from './PickupPresentation';

/** Reuses the real data-bit geometry for a disguise without adding a collectible. */
export class TrojanDisguise {
  private readonly horse: Object3D;
  private readonly shadow: Object3D | undefined;
  private readonly shadowDiameter: number;
  private readonly point: Mesh;
  private entryAmount = 1;

  /** Attaches one disguise mesh whose geometry and material remain owned by ArcadeAssets. */
  constructor(model: Group, assets: ArcadeAssets) {
    this.horse = model.getObjectByName('character-model')!;
    this.shadow = model.getObjectByName('contact-shadow');
    this.shadowDiameter = this.shadow?.scale.x ?? 0;
    this.point = new Mesh(assets.pelletGeometry, assets.pelletMaterial);
    this.point.name = 'trojan-disguise';
    this.point.visible = false;
    model.add(this.point);
  }

  /**
   * Reverses from the visible disguise if the player interrupts its formation.
   * @param direct - A gallery seek reconstructs the reveal from its authored full disguise.
   */
  sync(disguised: boolean, revealRemainingMs: number, disguiseRemainingMs = 0, direct = false): void {
    if (disguised) this.entryAmount = MathUtils.smootherstep(ENEMY_CONFIG.trojan.disguiseDurationMs - disguiseRemainingMs, 0, 350);
    else if (revealRemainingMs <= 0 || direct) this.entryAmount = 1;
    const progress = disguised ? 0 : 1 - revealRemainingMs / ENEMY_CONFIG.trojan.revealGraceMs;
    const horseAmount = 1 - this.entryAmount * (1 - MathUtils.smootherstep(progress, 0, 0.45));
    const pointAmount = this.entryAmount * (1 - MathUtils.smootherstep(progress, 0, 0.3));
    this.horse.visible = horseAmount > 0;
    this.horse.scale.setScalar(Math.max(0.001, horseAmount));
    if (this.shadow) {
      this.shadow.visible = horseAmount > 0;
      this.shadow.scale.set(this.shadowDiameter * horseAmount, 1, this.shadowDiameter * horseAmount);
    }
    this.point.visible = pointAmount > 0;
    if (this.point.visible) {
      setPointTransform(this.point.matrix, 'base', 0, 0);
      this.point.matrix.decompose(this.point.position, this.point.quaternion, this.point.scale);
      this.point.scale.multiplyScalar(pointAmount);
      this.point.position.y += (1 - pointAmount) * 3;
    }
  }
}
