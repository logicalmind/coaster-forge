import * as THREE from 'three';
import type { StallType } from '../../core/types.ts';

export const STALL_ROOF_HEIGHT: Readonly<Record<StallType, number>> = {
  burger: 0.1,
  drinks: 0.34,
  restroom: 0.42,
};

/** The solid and preview renderers each own and dispose their geometry. */
export function createStallRoofGeometries(): Record<StallType, THREE.BufferGeometry> {
  return {
    burger: new THREE.BoxGeometry(0.82, STALL_ROOF_HEIGHT.burger, 0.82),
    drinks: new THREE.ConeGeometry(0.5, STALL_ROOF_HEIGHT.drinks, 12),
    restroom: new THREE.ConeGeometry(0.46, STALL_ROOF_HEIGHT.restroom, 4),
  };
}
