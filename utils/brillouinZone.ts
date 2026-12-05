/**
 * Exact 3D First Brillouin Zone (Wigner-Seitz Polyhedron) & SeeK-path Engine
 *
 * Computes:
 * 1. Exact reciprocal lattice vectors b1, b2, b3 (in Å^-1)
 * 2. Exact 3D First Brillouin Zone convex polyhedron via half-space clipping
 *    against Bragg planes G/2 (works for ANY 3D lattice: cP, cF, cI, hP, tP, tI,
 *    oP, oC, oF, oI, hR, mP, mC, aP)
 * 3. Standard SeeK-path (Hinuma, Pizzi, Kumagai, Oba, Tanaka, Marzari 2017)
 *    high-symmetry k-points & recommended electronic band-structure paths
 * 4. Quantum ESPRESSO K_POINTS {crystal_b} path export with jump handling
 */

import { CrystalStructure, KPoint } from '../types';
import { latticeMatrixToParams, getReciprocalLattice } from './latticeUtils';

export type ExtendedBravaisCode =
  | 'cP'
  | 'cF'
  | 'cI'
  | 'hP'
  | 'tP'
  | 'tI1'
  | 'tI2'
  | 'oP'
  | 'oC'
  | 'oF'
  | 'oI'
  | 'hR1'
  | 'hR2'
  | 'mP'
  | 'mC'
  | 'aP';

export interface BZHighSymPoint {
  label: string;
  frac: [number, number, number]; // fractional in reciprocal basis (b1, b2, b3)
  cart: [number, number, number]; // Cartesian in Å^-1
  description?: string;
}

export interface BZFace {
  normal: [number, number, number];
  vertices: [number, number, number][];
}

export interface BZEdge {
  start: [number, number, number];
  end: [number, number, number];
}

export interface BrillouinZoneData {
  bravaisCode: ExtendedBravaisCode;
  bravaisLabel: string;
  pearsonSymbol: string;
  is2DSlab: boolean;
  reciprocalLattice: number[][]; // 3x3 rows b1, b2, b3 in Å^-1
  reciprocalParams: {
    b1: number;
    b2: number;
    b3: number;
    alphaStar: number;
    betaStar: number;
    gammaStar: number;
    bzVolume: number; // Å^-3
  };
  faces: BZFace[];
  edges: BZEdge[];
  vertices: [number, number, number][];
  highSymPoints: BZHighSymPoint[];
  recommendedPath: string[][]; // array of continuous segments, e.g. [['Γ','X','M','Γ','R','X'], ['M','R']]
  compactPath: string[][];
}

export interface BravaisPresetOption {
  code: ExtendedBravaisCode;
  name: string;
  pearson: string;
  qeIbrav: number;
}

export const BRAVAIS_PRESET_OPTIONS: BravaisPresetOption[] = [
  { code: 'cP', name: 'Simple Cubic (sc)', pearson: 'cP', qeIbrav: 1 },
  { code: 'cF', name: 'Face-Centered Cubic (fcc)', pearson: 'cF', qeIbrav: 2 },
  { code: 'cI', name: 'Body-Centered Cubic (bcc)', pearson: 'cI', qeIbrav: 3 },
  { code: 'hP', name: 'Hexagonal (hex)', pearson: 'hP', qeIbrav: 4 },
  { code: 'tP', name: 'Simple Tetragonal (st)', pearson: 'tP', qeIbrav: 6 },
  { code: 'tI1', name: 'Body-Centered Tetragonal (c < a)', pearson: 'tI', qeIbrav: 7 },
  { code: 'tI2', name: 'Body-Centered Tetragonal (c > a)', pearson: 'tI', qeIbrav: 7 },
  { code: 'oP', name: 'Simple Orthorhombic', pearson: 'oP', qeIbrav: 8 },
  { code: 'oC', name: 'Base-Centered Orthorhombic', pearson: 'oC', qeIbrav: 9 },
  { code: 'oF', name: 'Face-Centered Orthorhombic', pearson: 'oF', qeIbrav: 10 },
  { code: 'oI', name: 'Body-Centered Orthorhombic', pearson: 'oI', qeIbrav: 11 },
  { code: 'hR1', name: 'Rhombohedral (α < 90°)', pearson: 'hR', qeIbrav: 5 },
  { code: 'hR2', name: 'Rhombohedral (α > 90°)', pearson: 'hR', qeIbrav: 5 },
  { code: 'mP', name: 'Simple Monoclinic', pearson: 'mP', qeIbrav: 12 },
  { code: 'mC', name: 'Base-Centered Monoclinic', pearson: 'mC', qeIbrav: 13 },
  { code: 'aP', name: 'Triclinic', pearson: 'aP', qeIbrav: 14 },
];

type Vec3 = [number, number, number];

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};

export function fracKToCart(frac: Vec3, reciprocalLattice: number[][]): Vec3 {
  const [b1, b2, b3] = reciprocalLattice;
  return [
    frac[0] * b1[0] + frac[1] * b2[0] + frac[2] * b3[0],
    frac[0] * b1[1] + frac[1] * b2[1] + frac[2] * b3[1],
    frac[0] * b1[2] + frac[1] * b2[2] + frac[2] * b3[2],
  ];
}

/**
 * Compute exact 3D Wigner-Seitz cell (First Brillouin Zone) by clipping an initial bounding
 * cube against all nearest reciprocal lattice Bragg half-spaces: k · n <= d.
 */
export function computeWignerSeitzPolyhedron(reciprocalLattice: number[][]): {
  faces: BZFace[];
  edges: BZEdge[];
  vertices: Vec3[];
} {
  if (!reciprocalLattice || reciprocalLattice.length !== 3) {
    return { faces: [], edges: [], vertices: [] };
  }

  const b1 = reciprocalLattice[0] as Vec3;
  const b2 = reciprocalLattice[1] as Vec3;
  const b3 = reciprocalLattice[2] as Vec3;
  const maxB = Math.max(len3(b1), len3(b2), len3(b3), 0.1);
  const R = maxB * 2.2;

  // Initial bounding cube [-R, R]^3 with outward-pointing normals and CCW vertices
  let polyFaces: { normal: Vec3; verts: Vec3[] }[] = [
    { normal: [1, 0, 0], verts: [[R, -R, -R], [R, R, -R], [R, R, R], [R, -R, R]] },
    { normal: [-1, 0, 0], verts: [[-R, -R, R], [-R, R, R], [-R, R, -R], [-R, -R, -R]] },
    { normal: [0, 1, 0], verts: [[-R, R, -R], [-R, R, R], [R, R, R], [R, R, -R]] },
    { normal: [0, -1, 0], verts: [[-R, -R, R], [-R, -R, -R], [R, -R, -R], [R, -R, R]] },
    { normal: [0, 0, 1], verts: [[-R, -R, R], [R, -R, R], [R, R, R], [-R, R, R]] },
    { normal: [0, 0, -1], verts: [[-R, R, -R], [R, R, -R], [R, -R, -R], [-R, -R, -R]] },
  ];

  // Collect candidate Bragg planes G = h*b1 + k*b2 + l*b3 for h,k,l in [-2, 2]
  const planes: { normal: Vec3; d: number; lenSq: number }[] = [];
  for (let h = -2; h <= 2; h++) {
    for (let k = -2; k <= 2; k++) {
      for (let l = -2; l <= 2; l++) {
        if (h === 0 && k === 0 && l === 0) continue;
        const G: Vec3 = [
          h * b1[0] + k * b2[0] + l * b3[0],
          h * b1[1] + k * b2[1] + l * b3[1],
          h * b1[2] + k * b2[2] + l * b3[2],
        ];
        const lSq = dot3(G, G);
        if (lSq < 1e-10) continue;
        const lMag = Math.sqrt(lSq);
        planes.push({
          normal: [G[0] / lMag, G[1] / lMag, G[2] / lMag],
          d: lMag * 0.5,
          lenSq: lSq,
        });
      }
    }
  }

  // Sort shortest Bragg vectors first so early clipping eliminates distant planes rapidly
  planes.sort((a, b) => a.lenSq - b.lenSq);

  const EPS = 1e-6 * maxB;

  for (const plane of planes) {
    const { normal, d } = plane;

    // Quick reject: if all current vertices are already strictly inside this half-space, skip!
    let anyOutside = false;
    for (let f = 0; f < polyFaces.length && !anyOutside; f++) {
      const vs = polyFaces[f].verts;
      for (let v = 0; v < vs.length; v++) {
        if (dot3(vs[v], normal) > d + EPS) {
          anyOutside = true;
          break;
        }
      }
    }
    if (!anyOutside) continue;

    const nextFaces: { normal: Vec3; verts: Vec3[] }[] = [];
    const capPoints: Vec3[] = [];

    for (const face of polyFaces) {
      const vs = face.verts;
      const n = vs.length;
      if (n < 3) continue;

      const dists = vs.map((p) => dot3(p, normal) - d);
      const clipped: Vec3[] = [];

      for (let i = 0; i < n; i++) {
        const curr = vs[i];
        const next = vs[(i + 1) % n];
        const dCurr = dists[i];
        const dNext = dists[(i + 1) % n];
        const currIn = dCurr <= EPS;

        if (currIn) {
          clipped.push(curr);
          if (Math.abs(dCurr) <= EPS) {
            capPoints.push(curr);
          }
        }

        if ((dCurr < -EPS && dNext > EPS) || (dCurr > EPS && dNext < -EPS)) {
          const t = dCurr / (dCurr - dNext);
          const inter: Vec3 = [
            curr[0] + t * (next[0] - curr[0]),
            curr[1] + t * (next[1] - curr[1]),
            curr[2] + t * (next[2] - curr[2]),
          ];
          clipped.push(inter);
          capPoints.push(inter);
        }
      }

      // Deduplicate consecutive identical points on this face
      const cleaned: Vec3[] = [];
      for (const pt of clipped) {
        const prev = cleaned[cleaned.length - 1];
        if (!prev || len3(sub3(pt, prev)) > EPS * 2) {
          cleaned.push(pt);
        }
      }
      if (cleaned.length > 2 && len3(sub3(cleaned[0], cleaned[cleaned.length - 1])) <= EPS * 2) {
        cleaned.pop();
      }

      if (cleaned.length >= 3) {
        nextFaces.push({ normal: face.normal, verts: cleaned });
      }
    }

    // Build cap face from unique intersection points lying on this Bragg plane
    if (capPoints.length >= 3) {
      const uniqueCap: Vec3[] = [];
      for (const pt of capPoints) {
        if (!uniqueCap.some((u) => len3(sub3(u, pt)) <= EPS * 3)) {
          uniqueCap.push(pt);
        }
      }
      if (uniqueCap.length >= 3) {
        let cx = 0, cy = 0, cz = 0;
        for (const p of uniqueCap) {
          cx += p[0];
          cy += p[1];
          cz += p[2];
        }
        const center: Vec3 = [cx / uniqueCap.length, cy / uniqueCap.length, cz / uniqueCap.length];

        // Orthonormal basis (uAxis, vAxis) in the cutting plane
        const ref: Vec3 = Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
        const uAxis = norm3(cross3(normal, ref));
        const vAxis = cross3(normal, uAxis);

        uniqueCap.sort((p1, p2) => {
          const r1 = sub3(p1, center);
          const r2 = sub3(p2, center);
          const a1 = Math.atan2(dot3(r1, vAxis), dot3(r1, uAxis));
          const a2 = Math.atan2(dot3(r2, vAxis), dot3(r2, uAxis));
          return a1 - a2;
        });

        // Verify non-zero area
        let area2 = 0;
        for (let i = 1; i < uniqueCap.length - 1; i++) {
          area2 += len3(cross3(sub3(uniqueCap[i], uniqueCap[0]), sub3(uniqueCap[i + 1], uniqueCap[0])));
        }
        if (area2 > EPS * EPS * 4) {
          nextFaces.push({ normal, verts: uniqueCap });
        }
      }
    }

    polyFaces = nextFaces;
  }

  // Deduplicate global vertices & undirected edges
  const vertices: Vec3[] = [];
  const getVertIdx = (p: Vec3) => {
    for (let i = 0; i < vertices.length; i++) {
      if (len3(sub3(vertices[i], p)) <= EPS * 4) return i;
    }
    vertices.push(p);
    return vertices.length - 1;
  };

  const edgeSet = new Set<string>();
  const edges: BZEdge[] = [];
  const faces: BZFace[] = [];

  for (const f of polyFaces) {
    const snapped: Vec3[] = f.verts.map((v) => vertices[getVertIdx(v)]);
    faces.push({ normal: f.normal, vertices: snapped });

    for (let i = 0; i < snapped.length; i++) {
      const idxA = getVertIdx(snapped[i]);
      const idxB = getVertIdx(snapped[(i + 1) % snapped.length]);
      if (idxA === idxB) continue;
      const key = idxA < idxB ? `${idxA}-${idxB}` : `${idxB}-${idxA}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push({ start: vertices[idxA], end: vertices[idxB] });
      }
    }
  }

  return { faces, edges, vertices };
}

/**
 * Classify a crystal lattice into its Extended Bravais Code (SeeK-path convention).
 */
export function classifyExtendedBravais(
  lattice: number[][],
  explicitIbrav?: number
): { code: ExtendedBravaisCode; label: string; pearson: string; is2DSlab: boolean } {
  const { a, b, c, alpha, beta, gamma } = latticeMatrixToParams(lattice);
  const is2DSlab = c > Math.max(a, b) * 2.1 && c >= 9.0;

  if (explicitIbrav !== undefined && explicitIbrav !== 0) {
    if (explicitIbrav === 1) return { code: 'cP', label: 'Simple Cubic (sc)', pearson: 'cP', is2DSlab };
    if (explicitIbrav === 2) return { code: 'cF', label: 'Face-Centered Cubic (fcc)', pearson: 'cF', is2DSlab };
    if (explicitIbrav === 3 || explicitIbrav === -3) return { code: 'cI', label: 'Body-Centered Cubic (bcc)', pearson: 'cI', is2DSlab };
    if (explicitIbrav === 4) return { code: 'hP', label: 'Hexagonal (hex)', pearson: 'hP', is2DSlab };
    if (explicitIbrav === 5 || explicitIbrav === -5) {
      return alpha <= 90
        ? { code: 'hR1', label: 'Rhombohedral (α ≤ 90°)', pearson: 'hR', is2DSlab }
        : { code: 'hR2', label: 'Rhombohedral (α > 90°)', pearson: 'hR', is2DSlab };
    }
    if (explicitIbrav === 6) return { code: 'tP', label: 'Simple Tetragonal (st)', pearson: 'tP', is2DSlab };
    if (explicitIbrav === 7) {
      return c <= a
        ? { code: 'tI1', label: 'Body-Centered Tetragonal (c ≤ a)', pearson: 'tI', is2DSlab }
        : { code: 'tI2', label: 'Body-Centered Tetragonal (c > a)', pearson: 'tI', is2DSlab };
    }
    if (explicitIbrav === 8) return { code: 'oP', label: 'Simple Orthorhombic', pearson: 'oP', is2DSlab };
    if (explicitIbrav === 9 || explicitIbrav === -9 || explicitIbrav === 91) {
      return { code: 'oC', label: 'Base-Centered Orthorhombic', pearson: 'oC', is2DSlab };
    }
    if (explicitIbrav === 10) return { code: 'oF', label: 'Face-Centered Orthorhombic', pearson: 'oF', is2DSlab };
    if (explicitIbrav === 11) return { code: 'oI', label: 'Body-Centered Orthorhombic', pearson: 'oI', is2DSlab };
    if (explicitIbrav === 12 || explicitIbrav === -12) return { code: 'mP', label: 'Simple Monoclinic', pearson: 'mP', is2DSlab };
    if (explicitIbrav === 13 || explicitIbrav === -13) return { code: 'mC', label: 'Base-Centered Monoclinic', pearson: 'mC', is2DSlab };
    if (explicitIbrav === 14) return { code: 'aP', label: 'Triclinic', pearson: 'aP', is2DSlab };
  }

  const eqL = (v1: number, v2: number) => Math.abs(v1 - v2) / Math.max(v1, v2, 1e-6) < 0.025;
  const eqA = (ang: number, target: number) => Math.abs(ang - target) < 0.9;

  const abEq = eqL(a, b);
  const bcEq = eqL(b, c);
  const acEq = eqL(a, c);
  const allL = abEq && bcEq;

  const a90 = eqA(alpha, 90);
  const b90 = eqA(beta, 90);
  const g90 = eqA(gamma, 90);
  const all90 = a90 && b90 && g90;

  if (allL && all90) return { code: 'cP', label: 'Simple Cubic (sc)', pearson: 'cP', is2DSlab };
  if (allL && eqA(alpha, 60) && eqA(beta, 60) && eqA(gamma, 60)) {
    return { code: 'cF', label: 'Face-Centered Cubic (fcc)', pearson: 'cF', is2DSlab };
  }
  if (allL && eqA(alpha, 109.47) && eqA(beta, 109.47) && eqA(gamma, 109.47)) {
    return { code: 'cI', label: 'Body-Centered Cubic (bcc)', pearson: 'cI', is2DSlab };
  }
  if (abEq && a90 && b90 && (eqA(gamma, 120) || eqA(gamma, 60))) {
    return { code: 'hP', label: is2DSlab ? 'Hexagonal 2D / Slab (hP)' : 'Hexagonal (hP)', pearson: 'hP', is2DSlab };
  }
  if (allL && eqA(alpha, beta) && eqA(beta, gamma) && !all90) {
    return alpha < 90
      ? { code: 'hR1', label: 'Rhombohedral (α < 90°)', pearson: 'hR', is2DSlab }
      : { code: 'hR2', label: 'Rhombohedral (α > 90°)', pearson: 'hR', is2DSlab };
  }
  if ((abEq || bcEq || acEq) && all90) {
    return { code: 'tP', label: 'Simple Tetragonal (tP)', pearson: 'tP', is2DSlab };
  }
  if (all90) {
    return { code: 'oP', label: 'Simple Orthorhombic (oP)', pearson: 'oP', is2DSlab };
  }
  if ((a90 && b90 && !g90) || (a90 && g90 && !b90) || (b90 && g90 && !a90)) {
    return { code: 'mP', label: 'Simple Monoclinic (mP)', pearson: 'mP', is2DSlab };
  }
  return { code: 'aP', label: 'Triclinic (aP)', pearson: 'aP', is2DSlab };
}

/**
 * Standard SeeK-path / Setyawan-Curtarolo high-symmetry points & recommended paths
 * for each Extended Bravais Lattice (in fractional reciprocal coordinates).
 */
function getSeekPathCatalog(
  code: ExtendedBravaisCode,
  lattice: number[][],
  is2DSlab: boolean
): {
  points: { label: string; frac: Vec3; description: string }[];
  recommendedPath: string[][];
  compactPath: string[][];
} {
  const { a, b, c, alpha, beta } = latticeMatrixToParams(lattice);
  const toRad = (d: number) => (d * Math.PI) / 180;

  switch (code) {
    case 'cP':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0, 0.5, 0], description: 'Center of square face' },
          { label: 'M', frac: [0.5, 0.5, 0], description: 'Center of edge' },
          { label: 'R', frac: [0.5, 0.5, 0.5], description: 'Corner vertex' },
        ],
        recommendedPath: is2DSlab ? [['Γ', 'X', 'M', 'Γ']] : [['Γ', 'X', 'M', 'Γ', 'R', 'X'], ['M', 'R']],
        compactPath: [['Γ', 'X', 'M', 'Γ', 'R']],
      };

    case 'cF':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0.5, 0, 0.5], description: 'Center of square face' },
          { label: 'L', frac: [0.5, 0.5, 0.5], description: 'Center of hexagonal face' },
          { label: 'W', frac: [0.5, 0.25, 0.75], description: 'Corner vertex' },
          { label: 'K', frac: [0.375, 0.375, 0.75], description: 'Midpoint of edge between two hexagons' },
          { label: 'U', frac: [0.625, 0.25, 0.625], description: 'Midpoint of edge between hexagon and square' },
        ],
        recommendedPath: [['Γ', 'X', 'W', 'K', 'Γ', 'L', 'U', 'W', 'L', 'K'], ['U', 'X']],
        compactPath: [['Γ', 'X', 'W', 'L', 'Γ', 'K']],
      };

    case 'cI':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'H', frac: [0.5, -0.5, 0.5], description: 'Corner joining four edges' },
          { label: 'N', frac: [0, 0, 0.5], description: 'Center of rhombic face' },
          { label: 'P', frac: [0.25, 0.25, 0.25], description: 'Corner joining three edges' },
        ],
        recommendedPath: [['Γ', 'H', 'N', 'Γ', 'P', 'H'], ['P', 'N']],
        compactPath: [['Γ', 'H', 'N', 'Γ', 'P']],
      };

    case 'hP':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'M', frac: [0.5, 0, 0], description: 'Center of rectangular face' },
          { label: 'K', frac: [1 / 3, 1 / 3, 0], description: 'Corner of hexagonal plane (Dirac point)' },
          { label: 'A', frac: [0, 0, 0.5], description: 'Center of top hexagonal face' },
          { label: 'L', frac: [0.5, 0, 0.5], description: 'Midpoint of top hexagonal edge' },
          { label: 'H', frac: [1 / 3, 1 / 3, 0.5], description: 'Top hexagonal corner vertex' },
        ],
        recommendedPath: is2DSlab
          ? [['Γ', 'M', 'K', 'Γ']]
          : [['Γ', 'M', 'K', 'Γ', 'A', 'L', 'H', 'A'], ['L', 'M'], ['K', 'H']],
        compactPath: [['Γ', 'M', 'K', 'Γ', 'A', 'L', 'H', 'A']],
      };

    case 'tP':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0, 0.5, 0], description: 'Center of side face' },
          { label: 'M', frac: [0.5, 0.5, 0], description: 'Center of vertical edge' },
          { label: 'Z', frac: [0, 0, 0.5], description: 'Center of top face' },
          { label: 'R', frac: [0, 0.5, 0.5], description: 'Midpoint of top edge' },
          { label: 'A', frac: [0.5, 0.5, 0.5], description: 'Corner vertex' },
        ],
        recommendedPath: is2DSlab
          ? [['Γ', 'X', 'M', 'Γ']]
          : [['Γ', 'X', 'M', 'Γ', 'Z', 'R', 'A', 'Z'], ['X', 'R'], ['M', 'A']],
        compactPath: [['Γ', 'X', 'M', 'Γ', 'Z', 'R', 'A', 'Z']],
      };

    case 'tI1': {
      const eta = (1 + (c * c) / Math.max(a * a, 1e-6)) / 4;
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0, 0, 0.5], description: 'Face center' },
          { label: 'M', frac: [-0.5, 0.5, 0.5], description: 'High-symmetry corner' },
          { label: 'P', frac: [0.25, 0.25, 0.25], description: 'Vertex' },
          { label: 'N', frac: [0, 0.5, 0], description: 'Face center' },
          { label: 'Z', frac: [eta, eta, -eta], description: 'Parametric Z point' },
          { label: 'Z1', frac: [-eta, 1 - eta, eta], description: 'Parametric Z1 point' },
        ],
        recommendedPath: [['Γ', 'X', 'M', 'Γ', 'Z', 'P', 'N', 'Z1', 'M'], ['X', 'P']],
        compactPath: [['Γ', 'X', 'M', 'Γ', 'Z', 'P', 'N']],
      };
    }

    case 'tI2': {
      const eta = (1 + (a * a) / Math.max(c * c, 1e-6)) / 4;
      const zeta = (a * a) / (2 * Math.max(c * c, 1e-6));
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0, 0, 0.5], description: 'Face center' },
          { label: 'P', frac: [0.25, 0.25, 0.25], description: 'Vertex' },
          { label: 'N', frac: [0, 0.5, 0], description: 'Face center' },
          { label: 'Σ', frac: [-eta, eta, eta], description: 'Parametric Σ point' },
          { label: 'Y', frac: [-zeta, zeta, 0.5], description: 'Parametric Y point' },
          { label: 'Z', frac: [0.5, 0.5, -0.5], description: 'Top face center' },
        ],
        recommendedPath: [['Γ', 'X', 'Y', 'Σ', 'Γ', 'Z', 'N', 'P', 'X']],
        compactPath: [['Γ', 'X', 'P', 'N', 'Γ', 'Z']],
      };
    }

    case 'oP':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0.5, 0, 0], description: 'Center of (100) face' },
          { label: 'Y', frac: [0, 0.5, 0], description: 'Center of (010) face' },
          { label: 'Z', frac: [0, 0, 0.5], description: 'Center of (001) face' },
          { label: 'S', frac: [0.5, 0.5, 0], description: 'Edge midpoint (xy)' },
          { label: 'U', frac: [0.5, 0, 0.5], description: 'Edge midpoint (xz)' },
          { label: 'T', frac: [0, 0.5, 0.5], description: 'Edge midpoint (yz)' },
          { label: 'R', frac: [0.5, 0.5, 0.5], description: 'Corner vertex' },
        ],
        recommendedPath: is2DSlab
          ? [['Γ', 'X', 'S', 'Y', 'Γ']]
          : [['Γ', 'X', 'S', 'Y', 'Γ', 'Z', 'U', 'R', 'T', 'Z'], ['Y', 'T'], ['U', 'X'], ['S', 'R']],
        compactPath: [['Γ', 'X', 'S', 'Y', 'Γ', 'Z', 'U', 'R', 'T', 'Z']],
      };

    case 'oC': {
      const zeta = (1 + (a * a) / Math.max(b * b, 1e-6)) / 4;
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'Y', frac: [-0.5, 0.5, 0], description: 'Face center' },
          { label: 'S', frac: [0, 0.5, 0], description: 'Face center' },
          { label: 'R', frac: [0, 0.5, 0.5], description: 'Top edge center' },
          { label: 'Z', frac: [0, 0, 0.5], description: 'Top face center' },
          { label: 'T', frac: [-0.5, 0.5, 0.5], description: 'Top edge midpoint' },
          { label: 'A', frac: [zeta, zeta, 0.5], description: 'Parametric A point' },
          { label: 'C', frac: [zeta, zeta, 0], description: 'Parametric C point' },
        ],
        recommendedPath: [['Γ', 'Y', 'C', 'S', 'R', 'A', 'Z', 'T', 'Y'], ['Γ', 'Z']],
        compactPath: [['Γ', 'Y', 'S', 'R', 'Z', 'T', 'Γ']],
      };
    }

    case 'oF':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'Y', frac: [0.5, 0, 0.5], description: 'Face center' },
          { label: 'T', frac: [1, 0.5, 0.5], description: 'Face center' },
          { label: 'Z', frac: [0.5, 0.5, 0], description: 'Face center' },
          { label: 'L', frac: [0.5, 0.5, 0.5], description: 'Hexagonal face center' },
        ],
        recommendedPath: [['Γ', 'Y', 'T', 'Z', 'Γ', 'L']],
        compactPath: [['Γ', 'Y', 'T', 'Z', 'Γ', 'L']],
      };

    case 'oI':
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0.5, 0.5, -0.5], description: 'High-symmetry point X' },
          { label: 'S', frac: [0.5, 0, 0], description: 'Face center S' },
          { label: 'R', frac: [0, 0.5, 0], description: 'Face center R' },
          { label: 'T', frac: [0, 0, 0.5], description: 'Face center T' },
          { label: 'W', frac: [0.25, 0.25, 0.25], description: 'Corner vertex W' },
        ],
        recommendedPath: [['Γ', 'X', 'S', 'R', 'T', 'W', 'Γ']],
        compactPath: [['Γ', 'X', 'W', 'S', 'R', 'T', 'Γ']],
      };

    case 'hR1': {
      const cosA = Math.cos(toRad(alpha));
      const eta = (1 + 4 * cosA) / (2 + 4 * cosA);
      const nu = 0.75 - eta / 2;
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'L', frac: [0.5, 0, 0], description: 'Face center' },
          { label: 'Z', frac: [0.5, 0.5, 0.5], description: 'Top hexagonal center' },
          { label: 'F', frac: [0.5, 0.5, 0], description: 'Side face center' },
          { label: 'B1', frac: [0.5, 1 - eta, eta - 1], description: 'Parametric B1' },
          { label: 'B', frac: [eta, 0.5, 1 - eta], description: 'Parametric B' },
          { label: 'X', frac: [nu, 0, -nu], description: 'Parametric X' },
          { label: 'P1', frac: [eta, eta, eta], description: 'Parametric P1' },
          { label: 'Q', frac: [1 - nu, nu, 0], description: 'Parametric Q' },
        ],
        recommendedPath: [['Γ', 'L', 'B1'], ['B', 'Z', 'Γ', 'X'], ['Q', 'F', 'P1', 'Z']],
        compactPath: [['Γ', 'L', 'F', 'Z', 'Γ']],
      };
    }

    case 'hR2': {
      const eta = 1 / (2 * Math.pow(Math.tan(toRad(alpha) / 2), 2));
      const nu = 0.75 - eta / 2;
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'L', frac: [0.5, -0.5, 0], description: 'Face center' },
          { label: 'F', frac: [0.5, -0.5, 0.5], description: 'Side face center' },
          { label: 'Z', frac: [0.5, -0.5, 0.5], description: 'Zone boundary Z' },
          { label: 'P', frac: [1 - nu, -nu, 1 - nu], description: 'Parametric P' },
          { label: 'P1', frac: [nu, nu - 1, nu - 1], description: 'Parametric P1' },
          { label: 'Q', frac: [eta, eta, eta], description: 'Parametric Q' },
        ],
        recommendedPath: [['Γ', 'P', 'Z', 'Q', 'Γ', 'F', 'P1', 'Q', 'L', 'Z']],
        compactPath: [['Γ', 'P', 'Z', 'Q', 'Γ', 'L']],
      };
    }

    case 'mP':
    case 'mC': {
      const cosB = Math.cos(toRad(beta || 90));
      const eta = Math.max(0.1, Math.min(0.9, (1 - (b / Math.max(c, 1e-6)) * cosB) / (2 * Math.max(1 - cosB * cosB, 0.1))));
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'Y', frac: [0, 0.5, 0], description: 'Unique-axis face center' },
          { label: 'Z', frac: [0, 0, 0.5], description: '(001) face center' },
          { label: 'A', frac: [-0.5, 0, 0.5], description: 'Zone edge A' },
          { label: 'B', frac: [-0.5, 0, 0], description: '(100) face center' },
          { label: 'C', frac: [0, 0.5, 0.5], description: 'Edge midpoint C' },
          { label: 'D', frac: [-0.5, 0.5, 0.5], description: 'Corner vertex D' },
          { label: 'E', frac: [-0.5, 0.5, 0], description: 'Edge midpoint E' },
          { label: 'H', frac: [-0.5, eta, 0.5], description: 'Monoclinic H point' },
        ],
        recommendedPath: [['Γ', 'Y', 'H', 'C', 'E', 'A', 'B', 'Γ', 'Z', 'D']],
        compactPath: [['Γ', 'Y', 'C', 'Z', 'Γ', 'B', 'D', 'E']],
      };
    }

    case 'aP':
    default:
      return {
        points: [
          { label: 'Γ', frac: [0, 0, 0], description: 'Brillouin zone center' },
          { label: 'X', frac: [0.5, 0, 0], description: '(100) face center' },
          { label: 'Y', frac: [0, 0.5, 0], description: '(010) face center' },
          { label: 'Z', frac: [0, 0, 0.5], description: '(001) face center' },
          { label: 'L', frac: [0.5, 0.5, 0], description: 'Edge midpoint L' },
          { label: 'M', frac: [0, 0.5, 0.5], description: 'Edge midpoint M' },
          { label: 'N', frac: [0.5, 0, 0.5], description: 'Edge midpoint N' },
          { label: 'R', frac: [0.5, 0.5, 0.5], description: 'Corner vertex R' },
        ],
        recommendedPath: [['X', 'Γ', 'Y'], ['L', 'Γ', 'Z'], ['N', 'Γ', 'M'], ['R', 'Γ']],
        compactPath: [['Γ', 'X', 'L', 'Y', 'Γ', 'Z', 'R']],
      };
  }
}

/**
 * Build a reference real-space lattice matrix for a Bravais preset (used only when
 * user explicitly chooses to preview a different Bravais lattice symmetry).
 */
export function buildPresetLatticeForCode(code: ExtendedBravaisCode): number[][] {
  switch (code) {
    case 'cF':
      return [
        [0, 2.715, 2.715],
        [2.715, 0, 2.715],
        [2.715, 2.715, 0],
      ];
    case 'cI':
      return [
        [-2.0, 2.0, 2.0],
        [2.0, -2.0, 2.0],
        [2.0, 2.0, -2.0],
      ];
    case 'hP':
      return [
        [3.0, 0, 0],
        [-1.5, 2.5981, 0],
        [0, 0, 5.0],
      ];
    case 'tP':
      return [
        [4.0, 0, 0],
        [0, 4.0, 0],
        [0, 0, 6.2],
      ];
    case 'tI1':
      return [
        [-2.0, 2.0, 1.5],
        [2.0, -2.0, 1.5],
        [2.0, 2.0, -1.5],
      ];
    case 'tI2':
      return [
        [-2.0, 2.0, 3.2],
        [2.0, -2.0, 3.2],
        [2.0, 2.0, -3.2],
      ];
    case 'oP':
      return [
        [3.5, 0, 0],
        [0, 4.8, 0],
        [0, 0, 6.0],
      ];
    case 'oC':
      return [
        [2.0, -2.6, 0],
        [2.0, 2.6, 0],
        [0, 0, 5.5],
      ];
    case 'oF':
      return [
        [0, 2.4, 3.0],
        [1.8, 0, 3.0],
        [1.8, 2.4, 0],
      ];
    case 'oI':
      return [
        [-1.8, 2.4, 3.0],
        [1.8, -2.4, 3.0],
        [1.8, 2.4, -3.0],
      ];
    case 'hR1':
      return [
        [3.0, 0, 2.2],
        [-1.5, 2.5981, 2.2],
        [-1.5, -2.5981, 2.2],
      ];
    case 'hR2':
      return [
        [3.5, 0, 0.9],
        [-1.75, 3.031, 0.9],
        [-1.75, -3.031, 0.9],
      ];
    case 'mP':
      return [
        [4.0, 0, 0],
        [0, 5.0, 0],
        [-1.2, 0, 5.2],
      ];
    case 'mC':
      return [
        [2.2, -2.5, 0],
        [2.2, 2.5, 0],
        [-1.1, 0, 5.2],
      ];
    case 'aP':
      return [
        [4.0, 0, 0],
        [0.9, 4.6, 0],
        [0.7, 1.1, 5.3],
      ];
    case 'cP':
    default:
      return [
        [5.0, 0, 0],
        [0, 5.0, 0],
        [0, 0, 5.0],
      ];
  }
}

/**
 * Full pipeline: compute Brillouin Zone polyhedron, reciprocal metrics, high-symmetry k-points,
 * and recommended electronic band-structure paths from a loaded CrystalStructure.
 */
export function computeBrillouinZone(
  structure: CrystalStructure | null,
  explicitIbrav?: number,
  overrideBravaisCode?: ExtendedBravaisCode | null
): BrillouinZoneData | null {
  const realLattice =
    overrideBravaisCode
      ? buildPresetLatticeForCode(overrideBravaisCode)
      : structure?.lattice && structure.lattice.length === 3
      ? structure.lattice
      : null;

  if (!realLattice) return null;

  const reciprocalLattice = getReciprocalLattice(realLattice);
  if (!reciprocalLattice || reciprocalLattice.length !== 3) return null;

  const detected = overrideBravaisCode
    ? {
        code: overrideBravaisCode,
        label: BRAVAIS_PRESET_OPTIONS.find((p) => p.code === overrideBravaisCode)?.name || overrideBravaisCode,
        pearson: BRAVAIS_PRESET_OPTIONS.find((p) => p.code === overrideBravaisCode)?.pearson || overrideBravaisCode,
        is2DSlab: false,
      }
    : classifyExtendedBravais(realLattice, explicitIbrav);

  const recInfo = latticeMatrixToParams(reciprocalLattice);
  const [b1, b2, b3] = reciprocalLattice as Vec3[];
  const bzVolume = Math.abs(dot3(b1, cross3(b2, b3)));

  const { faces, edges, vertices } = computeWignerSeitzPolyhedron(reciprocalLattice);
  const catalog = getSeekPathCatalog(detected.code, realLattice, detected.is2DSlab);

  const highSymPoints: BZHighSymPoint[] = catalog.points.map((pt) => ({
    label: pt.label,
    frac: pt.frac,
    cart: fracKToCart(pt.frac, reciprocalLattice),
    description: pt.description,
  }));

  return {
    bravaisCode: detected.code,
    bravaisLabel: detected.label,
    pearsonSymbol: detected.pearson,
    is2DSlab: detected.is2DSlab,
    reciprocalLattice,
    reciprocalParams: {
      b1: recInfo.a,
      b2: recInfo.b,
      b3: recInfo.c,
      alphaStar: recInfo.alpha,
      betaStar: recInfo.beta,
      gammaStar: recInfo.gamma,
      bzVolume: Number(bzVolume.toFixed(4)),
    },
    faces,
    edges,
    vertices,
    highSymPoints,
    recommendedPath: catalog.recommendedPath,
    compactPath: catalog.compactPath,
  };
}

/**
 * Convert segmented high-symmetry path (e.g. [['Γ','X','M','Γ'], ['M','R']])
 * into Quantum ESPRESSO `K_POINTS crystal_b` KPoint[] list.
 * Discontinuous jumps between segments use weight = 1 on the segment's last point.
 */
export function buildQEKPointsFromPath(
  segments: string[][],
  highSymPoints: BZHighSymPoint[],
  pointsPerSegment: number = 20
): KPoint[] {
  const byLabel = new Map<string, BZHighSymPoint>();
  highSymPoints.forEach((p) => byLabel.set(p.label, p));

  const validSegments = segments
    .map((seg) => seg.filter((lbl) => byLabel.has(lbl)))
    .filter((seg) => seg.length > 0);

  const nPts = Math.max(2, Math.min(200, Math.round(pointsPerSegment)));
  const result: KPoint[] = [];

  validSegments.forEach((seg) => {
    seg.forEach((lbl, idx) => {
      const pt = byLabel.get(lbl)!;
      const isLastInSeg = idx === seg.length - 1;
      result.push({
        x: Number(pt.frac[0].toFixed(8)),
        y: Number(pt.frac[1].toFixed(8)),
        z: Number(pt.frac[2].toFixed(8)),
        w: isLastInSeg ? 1 : nPts,
        label: pt.label,
      });
    });
  });

  return result;
}

/**
 * Format Quantum ESPRESSO `K_POINTS crystal_b` card text for preview / clipboard copy.
 */
export function formatQEKPointsBlock(points: KPoint[], coordType: 'crystal_b' | 'tpiba_b' = 'crystal_b'): string {
  const lines = [`K_POINTS ${coordType}`, `  ${points.length}`];
  for (const p of points) {
    const wInt = Math.max(1, Math.round(p.w));
    const comment = p.label ? `  ! ${p.label}` : '';
    lines.push(
      `  ${p.x.toFixed(8).padStart(11)}  ${p.y.toFixed(8).padStart(11)}  ${p.z.toFixed(8).padStart(11)}  ${String(wInt).padStart(3)}${comment}`
    );
  }
  return lines.join('\n');
}

/**
 * Compute total number of k-points that Quantum ESPRESSO will evaluate along the crystal_b path.
 */
export function countTotalPathKPoints(points: KPoint[]): number {
  if (points.length === 0) return 0;
  let total = 1;
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.max(1, Math.round(points[i].w));
  }
  return total;
}

// Helper for add3/scale3 unused-check cleanliness (exported for 3D midpoint/arrow math)
export { add3, scale3, sub3, norm3, len3 };
