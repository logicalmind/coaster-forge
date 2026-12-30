/**
 * TerrainMesh — procedural vertex-colored terrain for the diorama
 * (docs/SPEC.md §2, AGENTS.md §3 palette).
 *
 * Builds a THREE.Group containing:
 *  - `top`: flat-shaded, vertex-colored surface mesh over the shared 33×33
 *    corner lattice (continuous height field, one quad per tile),
 *  - `base`: dark-earth cutaway cross-section walls down to y = -2.0 (side
 *    walls only; no bottom face is generated),
 *  - `water`: translucent quads at WATER_LEVEL_Y over `'water'` tiles.
 *
 * Rebuilds are revision-driven: `refresh(map)` only regenerates geometry when
 * `map.revision` changed, disposing the old BufferGeometries first. The three
 * Mesh instances are stable across rebuilds (raycast references stay valid).
 * Read-only with respect to the WorldMap contract.
 *
 * Milestone 4: `animate(dt, reducedMotion)` adds a gentle per-frame water
 * SHIMMER (emissive pulse + hairline swell + opacity breathing around the
 * spec'd 0.85) purely on the shared water material/mesh transform — no
 * geometry churn — and skips everything under reduced-motion preferences.
 * `'ride-entrance'` / `'ride-exit'` booth tiles get distinct pale pad colors
 * so booth footprints read clearly beneath the procedural booth meshes.
 *
 * Milestone 7 (T7.2): `ThemePalette` support. All terrain/water/earth colors
 * come from the locked `THEME_PALETTES` table in `src/core/types.ts` (single
 * source of truth). `setThemePalette(palette)` is idempotent and MUST refresh
 * the vertex-colored surface + tinted materials even when `map.revision` is
 * unchanged (scenario switches/save loads bump revision separately, but the
 * palette can also change in isolation). The class keeps a read-only
 * reference to the last map for palette-only rebuilds; core state is never
 * mutated.
 */

import * as THREE from 'three';
import type {
  ThemePalette,
  ThemePaletteColors,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import {
  ELEVATION_UNIT,
  THEME_PALETTES,
  WATER_LEVEL_Y,
} from '../../core/types.ts';

/** World Y of the cutaway base underside. */
const BASE_BOTTOM_Y = -2.0;

// Palette (AGENTS.md §3 / locked THEME_PALETTES table) -------------------------
/** TerrainMesh-side THREE.Color view of a locked `ThemePaletteColors` row. */
interface PaletteColors {
  readonly grassA: THREE.Color;
  readonly grassB: THREE.Color;
  readonly dirt: THREE.Color;
  readonly sand: THREE.Color;
  readonly lakebed: THREE.Color;
  readonly water: THREE.Color;
  readonly earth: THREE.Color;
  readonly path: THREE.Color;
}

function toPaletteColors(theme: ThemePaletteColors): PaletteColors {
  return {
    grassA: new THREE.Color(theme.grassA),
    grassB: new THREE.Color(theme.grassB),
    dirt: new THREE.Color(theme.dirt),
    sand: new THREE.Color(theme.sand),
    lakebed: new THREE.Color(theme.lakebed),
    water: new THREE.Color(theme.water),
    earth: new THREE.Color(theme.earth),
    path: new THREE.Color(theme.path),
  };
}

/** Pale service pads under ride entrance/exit booths (M4; palette-agnostic). */
const COLOR_RIDE_ENTRANCE_PAD = new THREE.Color(0xbfdbfe);
const COLOR_RIDE_EXIT_PAD = new THREE.Color(0x99f6e4);

/** Water shimmer tuning (M4): breathing amplitude around the spec baseline. */
const WATER_BASE_OPACITY = 0.85;
const WATER_OPACITY_SWING = 0.035;
const WATER_EMISSIVE_BASE = 0.06;
const WATER_EMISSIVE_SWING = 0.1;
/** Vertical swell of the water plane (world units; plane verts stay flat). */
const WATER_SWELL_Y = 0.012;



export class TerrainMesh {
  readonly group = new THREE.Group();

  /** Continuous surface height field — the raycast target for tile picking. */
  readonly top: THREE.Mesh;

  /** Translucent water plane over `'water'` tiles. */
  readonly water: THREE.Mesh;

  /** Cutaway diorama base (dark-earth perimeter walls only). */
  readonly base: THREE.Mesh;

  private readonly topMaterial: THREE.MeshStandardMaterial;
  private readonly waterMaterial: THREE.MeshStandardMaterial;
  private readonly baseMaterial: THREE.MeshStandardMaterial;

  /** Last revision rendered; -1 forces the first build. */
  private revision = -1;

  /** Shimmer clock (sim seconds) for the animated water surface. */
  private shimmerClock = 0;

  private readonly scratchColor = new THREE.Color();

  /** Active theme (M7); `temperate` reproduces the locked M1–M6 look. */
  private palette: ThemePalette;
  /** THREE.Color view of `THEME_PALETTES[this.palette]` (rebuilt on change). */
  private colors: PaletteColors;
  /** Read-only handle on the last-built map for palette-only rebuilds. */
  private lastMap: WorldMapContract;

  constructor(map: WorldMapContract, palette: ThemePalette = 'temperate') {
    this.palette = palette;
    this.colors = toPaletteColors(THEME_PALETTES[palette]);
    this.lastMap = map;
    this.topMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.75,
      metalness: 0.1,
    });
    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: this.colors.water.clone(),
      transparent: true,
      opacity: WATER_BASE_OPACITY,
      roughness: 0.35,
      metalness: 0.1,
      depthWrite: false,
      // Emissive tint driven per-frame by animate() for the M4 shimmer.
      emissive: this.colors.water.clone(),
      emissiveIntensity: WATER_EMISSIVE_BASE,
    });
    this.baseMaterial = new THREE.MeshStandardMaterial({
      color: this.colors.earth.clone(),
      roughness: 0.9,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    this.top = new THREE.Mesh(new THREE.BufferGeometry(), this.topMaterial);
    this.top.castShadow = true;
    this.top.receiveShadow = true;
    this.top.name = 'terrain.top';

    this.water = new THREE.Mesh(new THREE.BufferGeometry(), this.waterMaterial);
    this.water.receiveShadow = true;
    this.water.name = 'terrain.water';

    this.base = new THREE.Mesh(new THREE.BufferGeometry(), this.baseMaterial);
    this.base.receiveShadow = true;
    this.base.name = 'terrain.base';

    this.group.add(this.base, this.top, this.water);
    this.rebuild(map);
  }

  /** Active palette (read-only accessor for the scene layer). */
  get themePalette(): ThemePalette {
    return this.palette;
  }

  /**
   * Rebuild geometry iff `map.revision` changed since the last build.
   * A different map instance at an equal revision number (in-place park
   * replacement / save-load edge cases) also forces a rebuild so stale
   * visuals can never survive a park swap.
   * @returns true when geometry was regenerated.
   */
  refresh(map: WorldMapContract): boolean {
    if (map === this.lastMap && map.revision === this.revision) return false;
    this.rebuild(map);
    return true;
  }

  /**
   * Switch the active `ThemePalette` (M7). Idempotent: no-op when unchanged.
   * On change, retints the water/earth materials and regenerates the
   * vertex-colored surface mesh from the last-built map EVEN IF
   * `map.revision` is unchanged (locked T7.2 contract). Disposes the old
   * surface geometry via `swapGeometry`.
   * @returns true when the palette actually changed (and visuals refreshed).
   */
  setThemePalette(palette: ThemePalette): boolean {
    if (palette === this.palette) return false;
    this.palette = palette;
    this.colors = toPaletteColors(THEME_PALETTES[palette]);
    // Material-tinted layers refresh in place (no geometry attribute holds
    // these colors): water surface/emissive and the cutaway earth walls.
    this.waterMaterial.color.copy(this.colors.water);
    this.waterMaterial.emissive.copy(this.colors.water);
    this.baseMaterial.color.copy(this.colors.earth);
    // Vertex-colored surface must be regenerated from the palette — palette
    // colors are baked into the `color` attribute, so revision equality is
    // deliberately ignored here.
    this.swapGeometry(this.top, this.buildTopGeometry(this.lastMap));
    this.revision = this.lastMap.revision;
    return true;
  }

  /**
   * Animate the water shimmer. Call once per rendered frame with the clamped
   * frame `dt`. No-ops under reduced motion (the surface renders exactly at
   * the static spec baseline: opacity 0.85, faint constant emissive).
   */
  animate(dt: number, reducedMotion = false): void {
    if (reducedMotion) return;
    this.shimmerClock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const t = this.shimmerClock;
    this.waterMaterial.opacity =
      WATER_BASE_OPACITY + WATER_OPACITY_SWING * Math.sin(t * 1.15);
    this.waterMaterial.emissiveIntensity =
      WATER_EMISSIVE_BASE +
      WATER_EMISSIVE_SWING * (0.5 + 0.5 * Math.sin(t * 0.8 + 1.7));
    // Hairline vertical swell (mesh transform only — geometry stays flat).
    this.water.position.y = WATER_SWELL_Y * Math.sin(t * 0.9);
  }

  dispose(): void {
    this.top.geometry.dispose();
    this.water.geometry.dispose();
    this.base.geometry.dispose();
    this.topMaterial.dispose();
    this.waterMaterial.dispose();
    this.baseMaterial.dispose();
    this.group.clear();
  }

  // ---------------------------------------------------------------------------
  // Geometry construction
  // ---------------------------------------------------------------------------

  private rebuild(map: WorldMapContract): void {
    this.lastMap = map;
    this.revision = map.revision;
    this.swapGeometry(this.top, this.buildTopGeometry(map));
    this.swapGeometry(this.water, this.buildWaterGeometry(map));
    this.swapGeometry(this.base, this.buildBaseGeometry(map));
  }

  /** Replace a mesh's geometry and dispose the previous one. */
  private swapGeometry(mesh: THREE.Mesh, geometry: THREE.BufferGeometry): void {
    mesh.geometry.dispose();
    mesh.geometry = geometry;
    geometry.computeBoundingSphere();
  }

  /** Flat-shaded (non-indexed) vertex-colored surface over the corner lattice. */
  private buildTopGeometry(map: WorldMapContract): THREE.BufferGeometry {
    const w = map.width;
    const h = map.height;
    const lattice = map.getCornerHeights();
    const stride = w + 1;

    const positions = new Float32Array(w * h * 6 * 3);
    const colors = new Float32Array(w * h * 6 * 3);
    let p = 0;
    let c = 0;

    const cornerY = (cx: number, cz: number): number =>
      (lattice[cz * stride + cx] ?? 0) * ELEVATION_UNIT;

    for (let tz = 0; tz < h; tz++) {
      for (let tx = 0; tx < w; tx++) {
        const tile = map.getTile(tx, tz);
        const color = this.tileColor(tx, tz, tile?.surface ?? 'grass', tile?.occupancy ?? 'empty');

        const yNW = cornerY(tx, tz);
        const yNE = cornerY(tx + 1, tz);
        const ySE = cornerY(tx + 1, tz + 1);
        const ySW = cornerY(tx, tz + 1);

        // Both halves share the NW–SE diagonal and wind CCW from +Y (upward
        // front face): (NW, SE, NE) + (NW, SW, SE). The previous (NE, SW, SE)
        // half used the OTHER diagonal, overlapping half of the first
        // triangle and punching a triangular hole in every quad (M10 QA).
        p = writeVert(positions, p, tx, yNW, tz);
        p = writeVert(positions, p, tx + 1, ySE, tz + 1);
        p = writeVert(positions, p, tx + 1, yNE, tz);
        p = writeVert(positions, p, tx, yNW, tz);
        p = writeVert(positions, p, tx, ySW, tz + 1);
        p = writeVert(positions, p, tx + 1, ySE, tz + 1);

        for (let v = 0; v < 6; v++) {
          c = writeVert(colors, c, color.r, color.g, color.b);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  private tileColor(
    tx: number,
    tz: number,
    surface: string,
    occupancy: string,
  ): THREE.Color {
    if (occupancy === 'path') return this.colors.path;
    if (occupancy === 'ride-entrance') return COLOR_RIDE_ENTRANCE_PAD;
    if (occupancy === 'ride-exit') return COLOR_RIDE_EXIT_PAD;
    switch (surface) {
      case 'dirt':
        return this.colors.dirt;
      case 'sand':
        return this.colors.sand;
      case 'water':
        // Lake bed under the translucent water plane.
        return this.scratchColor
          .copy(this.colors.lakebed)
          .lerp(this.colors.earth, 0.25);
      case 'grass':
      default: {
        // Checkerboard grass on the active theme's twin greens.
        const base =
          (tx + tz) % 2 === 0 ? this.colors.grassA : this.colors.grassB;
        return this.scratchColor.copy(base);
      }
    }
  }

  /** Translucent quads at water level over `'water'`-surface tiles. */
  private buildWaterGeometry(map: WorldMapContract): THREE.BufferGeometry {
    const w = map.width;
    const h = map.height;
    const positions = new Float32Array(w * h * 6 * 3);
    let p = 0;

    for (let tz = 0; tz < h; tz++) {
      for (let tx = 0; tx < w; tx++) {
        const tile = map.getTile(tx, tz);
        if (!tile || tile.surface !== 'water') continue;
        // Same shared-NW–SE-diagonal CCW winding as the terrain top, flat at
        // WATER_LEVEL_Y: (NW, SE, NE) + (NW, SW, SE).
        p = writeVert(positions, p, tx, WATER_LEVEL_Y, tz);
        p = writeVert(positions, p, tx + 1, WATER_LEVEL_Y, tz + 1);
        p = writeVert(positions, p, tx + 1, WATER_LEVEL_Y, tz);
        p = writeVert(positions, p, tx, WATER_LEVEL_Y, tz);
        p = writeVert(positions, p, tx, WATER_LEVEL_Y, tz + 1);
        p = writeVert(positions, p, tx + 1, WATER_LEVEL_Y, tz + 1);
      }
    }

    const geometry = new THREE.BufferGeometry();
    // Trim the unused tail (fewer water tiles than grid cells).
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(positions.buffer, 0, p), 3),
    );
    geometry.computeVertexNormals();
    return geometry;
  }

  /** Dark-earth perimeter cross-section down to BASE_BOTTOM_Y (walls only). */
  private buildBaseGeometry(map: WorldMapContract): THREE.BufferGeometry {
    const w = map.width;
    const h = map.height;
    const lattice = map.getCornerHeights();
    const stride = w + 1;
    const cornerY = (cx: number, cz: number): number =>
      (lattice[cz * stride + cx] ?? 0) * ELEVATION_UNIT;

    // 4 edges × W (or H) segments × 2 triangles × 3 verts.
    const segments = 2 * w + 2 * h;
    const positions = new Float32Array(segments * 6 * 3);
    let p = 0;

    const wall = (
      x0: number, z0: number, y0: number,
      x1: number, z1: number, y1: number,
    ): void => {
      // Quad: top0 → bottom0 → bottom1, top0 → bottom1 → top1 (DoubleSide).
      p = writeVert(positions, p, x0, y0, z0);
      p = writeVert(positions, p, x0, BASE_BOTTOM_Y, z0);
      p = writeVert(positions, p, x1, BASE_BOTTOM_Y, z1);
      p = writeVert(positions, p, x0, y0, z0);
      p = writeVert(positions, p, x1, BASE_BOTTOM_Y, z1);
      p = writeVert(positions, p, x1, y1, z1);
    };

    // North edge (z = 0) and south edge (z = h).
    for (let cx = 0; cx < w; cx++) {
      wall(cx, 0, cornerY(cx, 0), cx + 1, 0, cornerY(cx + 1, 0));
      wall(cx, h, cornerY(cx, h), cx + 1, h, cornerY(cx + 1, h));
    }
    // West edge (x = 0) and east edge (x = w).
    for (let cz = 0; cz < h; cz++) {
      wall(0, cz, cornerY(0, cz), 0, cz + 1, cornerY(0, cz + 1));
      wall(w, cz, cornerY(w, cz), w, cz + 1, cornerY(w, cz + 1));
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    return geometry;
  }
}

function writeVert(
  array: Float32Array,
  index: number,
  x: number,
  y: number,
  z: number,
): number {
  array[index] = x;
  array[index + 1] = y;
  array[index + 2] = z;
  return index + 3;
}
