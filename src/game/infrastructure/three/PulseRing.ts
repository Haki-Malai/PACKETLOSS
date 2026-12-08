import { MathUtils, RingGeometry, type ColorRepresentation, type Mesh, type MeshBasicMaterial } from 'three';

/** Creates an owned ground-plane ring; the default inner radius preserves Ping's original width. */
export function createPulseRingGeometry(innerRadius = 0.985): RingGeometry {
  return new RingGeometry(innerRadius, 1, 64).rotateX(-Math.PI / 2);
}

/** Keeps the scan front on its timed radius while easing the signal in and out. */
export function samplePulseRing(
  ring: Mesh<RingGeometry, MeshBasicMaterial>,
  progress: number,
  maximumRadius: number,
  color: ColorRepresentation,
  radius = maximumRadius * (0.04 + progress * 0.96),
): void {
  ring.scale.set(radius, 1, radius);
  ring.material.color.set(color);
  ring.material.opacity = MathUtils.smootherstep(progress, 0, 0.08) * (1 - MathUtils.smoothstep(progress, 0.08, 1)) * 0.8;
}
