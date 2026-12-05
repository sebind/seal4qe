import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Canvas, ThreeEvent, useThree } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera, GizmoHelper, Outlines, useGizmoContext } from '@react-three/drei';
import * as THREE from 'three';
import { CrystalStructure, Atom, QEParams } from '../types';
import { ELEMENT_COLORS } from '../constants';
import { getReciprocalLattice, generateKPointGrid } from '../utils/latticeUtils';
import PeriodicTableModal from './PeriodicTableModal';
import {
  Layers, List, Compass, Sun, Moon, Download, Share2, Circle, Grip, Trash2,
  RefreshCw, Lock, Unlock, X, Grid3X3, ArrowUp, ArrowDown, ArrowLeft,
  ArrowRight, ZoomIn, ZoomOut, Sliders, Box, Focus, Palette, RotateCcw, PaintBucket,
  AlertTriangle, Hexagon
} from 'lucide-react';

interface StructureViewerProps {
  structure: CrystalStructure | null;
  params?: QEParams;
  onStructureChange: (newStructure: CrystalStructure) => void;
  onOpenBrillouinZone?: () => void;
}

// Covalent Radii (in Ångströms) for accurate chemical bond detection
const COVALENT_RADII: Record<string, number> = {
  H: 0.31, He: 0.28, Li: 1.28, Be: 0.96, B: 0.85, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Ne: 0.58,
  Na: 1.66, Mg: 1.41, Al: 1.21, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, Ar: 1.06,
  K: 2.03, Ca: 1.76, Sc: 1.70, Ti: 1.60, V: 1.53, Cr: 1.39, Mn: 1.39, Fe: 1.32, Co: 1.26, Ni: 1.24, Cu: 1.32, Zn: 1.22,
  Ga: 1.22, Ge: 1.20, As: 1.19, Se: 1.20, Br: 1.20, Kr: 1.16,
  Rb: 2.20, Sr: 1.95, Y: 1.90, Zr: 1.75, Nb: 1.64, Mo: 1.54, Tc: 1.47, Ru: 1.46, Rh: 1.42, Pd: 1.39, Ag: 1.45, Cd: 1.44,
  In: 1.42, Sn: 1.39, Sb: 1.39, Te: 1.38, I: 1.39, Xe: 1.40, Cs: 2.44, Ba: 2.15,
  Pt: 1.36, Au: 1.36, Pb: 1.46, Bi: 1.48,
  default: 1.20
};

// Van der Waals Radii (for space-filling view)
const VDW_RADII: Record<string, number> = {
  H: 1.10, He: 1.40, Li: 1.82, Be: 1.53, B: 1.92, C: 1.70, N: 1.55, O: 1.52, F: 1.47, Ne: 1.54,
  Na: 2.27, Mg: 1.73, Al: 1.84, Si: 2.10, P: 1.80, S: 1.80, Cl: 1.75, Ar: 1.88,
  K: 2.75, Ca: 2.31, Sc: 2.11, Ti: 2.00, V: 2.00, Cr: 2.00, Mn: 2.00, Fe: 2.00, Co: 2.00, Ni: 1.63, Cu: 1.40, Zn: 1.39,
  Ga: 1.87, Ge: 2.11, As: 1.85, Se: 1.90, Br: 1.85, Kr: 2.02,
  Rb: 3.03, Sr: 2.49, Y: 2.00, Zr: 2.00, Nb: 2.00, Mo: 2.00, Tc: 2.00, Ru: 2.00, Rh: 2.00, Pd: 1.63, Ag: 1.72, Cd: 1.58,
  In: 1.93, Sn: 2.17, Sb: 2.06, Te: 2.06, I: 1.98, Xe: 2.16, Cs: 3.43, Ba: 2.68,
  default: 1.5
};

type ViewMode = 'ball-stick' | 'filled' | 'atoms';

// Shared unit geometries and cached materials for high-FPS WebGL rendering
const sphereGeoCache = new Map<number, THREE.SphereGeometry>();
function getSharedSphereGeometry(detail: number): THREE.SphereGeometry {
  let geo = sphereGeoCache.get(detail);
  if (!geo) {
    geo = new THREE.SphereGeometry(1, detail, detail);
    sphereGeoCache.set(detail, geo);
  }
  return geo;
}

const SHARED_WIRE_SPHERE_GEO = new THREE.SphereGeometry(1, 12, 12);
const SHARED_WIRE_MAT = new THREE.MeshBasicMaterial({
  color: '#ef4444',
  wireframe: true,
  transparent: true,
  opacity: 0.8,
});
const SHARED_CYLINDER_GEO = new THREE.CylinderGeometry(1, 1, 1, 16);
const SHARED_KPOINT_GEO = new THREE.SphereGeometry(0.05, 10, 10);
const SHARED_KPOINT_MAT = new THREE.MeshBasicMaterial({
  color: '#308695',
  transparent: true,
  opacity: 0.8,
});

const atomMaterialCache = new Map<string, THREE.MeshStandardMaterial>();
function getSharedAtomMaterial(color: string, isSelected: boolean): THREE.MeshStandardMaterial {
  const key = `${color}|${isSelected ? 1 : 0}`;
  let mat = atomMaterialCache.get(key);
  if (!mat) {
    if (atomMaterialCache.size > 256) {
      atomMaterialCache.forEach((m) => m.dispose());
      atomMaterialCache.clear();
    }
    mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.18,
      metalness: 0.1,
      emissive: isSelected ? '#333333' : '#000000',
    });
    atomMaterialCache.set(key, mat);
  }
  return mat;
}

const bondMaterialCache = new Map<string, THREE.MeshStandardMaterial>();
function getSharedBondMaterial(color: string): THREE.MeshStandardMaterial {
  let mat = bondMaterialCache.get(color);
  if (!mat) {
    if (bondMaterialCache.size > 128) {
      bondMaterialCache.forEach((m) => m.dispose());
      bondMaterialCache.clear();
    }
    mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.2,
      metalness: 0.15,
    });
    bondMaterialCache.set(color, mat);
  }
  return mat;
}

const UP_VEC = new THREE.Vector3(0, 1, 0);

// WebGL Error Boundary to prevent blank screen on GPU/WebGL context failures
class CanvasErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'WebGL rendering failed' };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-50 text-slate-700 gap-3">
          <AlertTriangle size={28} className="text-amber-500" />
          <p className="text-sm font-bold">3D Viewer encountered a graphics error</p>
          <p className="text-xs text-slate-500 max-w-sm">{this.state.message}</p>
          <button
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-semibold"
          >
            Reload 3D Canvas
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface AtomSphereProps {
  atom: Atom;
  index: number;
  color: string;
  customRadiusScale?: number;
  viewMode: ViewMode;
  isSelected: boolean;
  isFixed: boolean;
  outlineColor: string;
  detail?: number;
  onClick: (e: ThreeEvent<MouseEvent>, index: number) => void;
  onContextMenu: (e: ThreeEvent<MouseEvent>, index: number) => void;
}

const AtomSphere: React.FC<AtomSphereProps> = React.memo(({
  atom, index, color, customRadiusScale = 1.0, viewMode, isSelected, isFixed, outlineColor, detail = 24, onClick, onContextMenu
}) => {
  const baseVdw = VDW_RADII[atom.symbol] || VDW_RADII.default;
  const vdwRadius = baseVdw * customRadiusScale;
  let radius = vdwRadius;
  if (viewMode === 'ball-stick') radius = vdwRadius * 0.25;
  else if (viewMode === 'atoms') radius = vdwRadius * 0.4;

  const geometry = getSharedSphereGeometry(detail);
  const material = getSharedAtomMaterial(color, isSelected);

  return (
    <group position={[atom.x, atom.y, atom.z]}>
      <mesh
        geometry={geometry}
        material={material}
        scale={[radius, radius, radius]}
        onClick={(e) => onClick(e, index)}
        onContextMenu={(e) => onContextMenu(e, index)}
        userData={{ isAtom: true }}
      >
        {isSelected && <Outlines thickness={0.05} color={outlineColor} />}
      </mesh>
      {isFixed && (
        <mesh
          geometry={SHARED_WIRE_SPHERE_GEO}
          material={SHARED_WIRE_MAT}
          scale={[radius * 1.12, radius * 1.12, radius * 1.12]}
          raycast={() => null}
        />
      )}
    </group>
  );
});
AtomSphere.displayName = 'AtomSphere';

interface BondGeometryData {
  start: [number, number, number];
  end: [number, number, number];
  startSym: string;
  endSym: string;
  radius: number;
  key: string;
}

interface BondProps {
  start: [number, number, number];
  end: [number, number, number];
  startColor: string;
  endColor: string;
  radius: number;
}

const Bond: React.FC<BondProps> = React.memo(({ start, end, startColor, endColor, radius }) => {
  const transform = useMemo(() => {
    const startVec = new THREE.Vector3(start[0], start[1], start[2]);
    const endVec = new THREE.Vector3(end[0], end[1], end[2]);
    const dist = startVec.distanceTo(endVec);
    const mid = startVec.clone().add(endVec).multiplyScalar(0.5);
    const dir = endVec.clone().sub(startVec).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(UP_VEC, dir);
    const half1 = startVec.clone().add(mid).multiplyScalar(0.5);
    const half2 = mid.clone().add(endVec).multiplyScalar(0.5);
    return {
      dist,
      mid: [mid.x, mid.y, mid.z] as [number, number, number],
      half1: [half1.x, half1.y, half1.z] as [number, number, number],
      half2: [half2.x, half2.y, half2.z] as [number, number, number],
      quat: [quat.x, quat.y, quat.z, quat.w] as [number, number, number, number],
    };
  }, [start[0], start[1], start[2], end[0], end[1], end[2]]);

  const isMono = startColor === endColor;

  if (isMono) {
    return (
      <mesh
        geometry={SHARED_CYLINDER_GEO}
        material={getSharedBondMaterial(startColor)}
        position={transform.mid}
        quaternion={transform.quat}
        scale={[radius, transform.dist, radius]}
        raycast={() => null}
      />
    );
  }

  const halfDist = transform.dist * 0.5;
  return (
    <group>
      <mesh
        geometry={SHARED_CYLINDER_GEO}
        material={getSharedBondMaterial(startColor)}
        position={transform.half1}
        quaternion={transform.quat}
        scale={[radius, halfDist, radius]}
        raycast={() => null}
      />
      <mesh
        geometry={SHARED_CYLINDER_GEO}
        material={getSharedBondMaterial(endColor)}
        position={transform.half2}
        quaternion={transform.quat}
        scale={[radius, halfDist, radius]}
        raycast={() => null}
      />
    </group>
  );
});
Bond.displayName = 'Bond';

interface LatticeBoxProps {
  lattice: number[][];
  color: string;
}

const LatticeBox: React.FC<LatticeBoxProps> = React.memo(({ lattice, color }) => {
  const geometry = useMemo(() => {
    if (!lattice || lattice.length !== 3) return null;
    try {
      const [a, b, c] = lattice.map(v => new THREE.Vector3(v[0], v[1], v[2]));
      const zero = new THREE.Vector3(0, 0, 0);
      const ab = a.clone().add(b);
      const ac = a.clone().add(c);
      const bc = b.clone().add(c);
      const abc = ab.clone().add(c);
      const points = [
        zero, a, zero, b, zero, c,
        a, ab, a, ac,
        b, ab, b, bc,
        c, ac, c, bc,
        ab, abc,
        ac, abc,
        bc, abc,
      ];
      const geo = new THREE.BufferGeometry();
      geo.setFromPoints(points);
      return geo;
    } catch {
      return null;
    }
  }, [lattice]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!geometry) return null;

  return (
    <lineSegments geometry={geometry} raycast={() => null}>
      <lineBasicMaterial color={color} transparent opacity={0.5} />
    </lineSegments>
  );
});
LatticeBox.displayName = 'LatticeBox';

const SceneSetup = React.memo(({ onCreated }: { onCreated: (state: { gl: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.Camera }) => void }) => {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    onCreated({ gl, scene, camera });
  }, [gl, scene, camera, onCreated]);
  return null;
});
SceneSetup.displayName = 'SceneSetup';

interface ElementStyleModalProps {
  onClose: () => void;
  uniqueElements: string[];
  atoms: Atom[];
  customColors: Record<string, string>;
  customRadii: Record<string, number>;
  getAtomColor: (symbol: string) => string;
  onColorChange: (symbol: string, color: string) => void;
  onRadiusChange: (symbol: string, radiusScale: number) => void;
  onResetElement: (symbol: string) => void;
  onResetAll: () => void;
  isDarkMode: boolean;
}

const SWATCH_PALETTE = [
  '#2563eb', '#dc2626', '#16a34a', '#d97706', '#9333ea',
  '#0891b2', '#e11d48', '#0284c7', '#475569', '#ca8a04',
  '#ffffff', '#1e293b'
];

const ElementStyleModal: React.FC<ElementStyleModalProps> = ({
  onClose,
  uniqueElements,
  atoms,
  customColors,
  customRadii,
  getAtomColor,
  onColorChange,
  onRadiusChange,
  onResetElement,
  onResetAll,
  isDarkMode,
}) => {
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    atoms.forEach(a => { map[a.symbol] = (map[a.symbol] || 0) + 1; });
    return map;
  }, [atoms]);

  return (
    <div
      className={`absolute top-4 left-1/2 -translate-x-1/2 z-30 w-[94%] max-w-md p-4 rounded-xl border shadow-2xl backdrop-blur-md transition-all ${
        isDarkMode
          ? 'bg-slate-900/95 border-slate-700 text-slate-100 shadow-black/70'
          : 'bg-white/95 border-slate-200 text-slate-800 shadow-slate-400/30'
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`flex items-center justify-between pb-2.5 border-b ${isDarkMode ? 'border-slate-800' : 'border-slate-200'}`}>
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-teal-500/10 text-teal-500">
            <Palette size={18} />
          </div>
          <div>
            <h3 className="text-sm font-bold">Element Style & Radii</h3>
            <p className="text-[11px] text-slate-400">Edit colors and sizes for each element</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onResetAll}
            className={`text-[11px] font-bold px-2 py-1 rounded flex items-center gap-1 transition-colors ${
              isDarkMode
                ? 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
            title="Reset all element colors and radii to defaults"
          >
            <RotateCcw size={11} />
            <span>Reset All</span>
          </button>
          <button
            onClick={onClose}
            className={`p-1 rounded-lg transition-colors ${
              isDarkMode
                ? 'hover:bg-slate-800 text-slate-400 hover:text-slate-200'
                : 'hover:bg-slate-100 text-slate-400 hover:text-slate-700'
            }`}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="mt-3 max-h-[320px] overflow-y-auto space-y-3 pr-1 custom-scrollbar">
        {uniqueElements.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">No elements found in current structure.</p>
        ) : (
          uniqueElements.map(symbol => {
            const currentColor = getAtomColor(symbol);
            const currentScale = customRadii[symbol] ?? 1.0;
            const baseVdw = VDW_RADII[symbol] || VDW_RADII.default;
            const actualRadius = (baseVdw * currentScale).toFixed(2);
            const count = counts[symbol] || 0;
            const isCustomized = !!customColors[symbol] || (customRadii[symbol] !== undefined && customRadii[symbol] !== 1.0);

            return (
              <div
                key={symbol}
                className={`p-3 rounded-lg border transition-all ${
                  isDarkMode
                    ? 'bg-slate-800/60 border-slate-700/80'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-4 h-4 rounded-full inline-block ring-2 ring-slate-400/30 shadow-sm"
                      style={{ backgroundColor: currentColor }}
                    />
                    <span className="font-mono font-bold text-sm">{symbol}</span>
                    <span className="text-[11px] text-slate-400 font-sans">
                      ({count} {count === 1 ? 'atom' : 'atoms'})
                    </span>
                  </div>

                  {isCustomized && (
                    <button
                      onClick={() => onResetElement(symbol)}
                      className="text-[10px] text-teal-500 hover:underline font-semibold flex items-center gap-0.5"
                    >
                      <RotateCcw size={10} />
                      Reset
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">
                      Color
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={currentColor}
                        onChange={(e) => onColorChange(symbol, e.target.value)}
                        className="w-7 h-7 rounded border-0 p-0 cursor-pointer bg-transparent"
                      />
                      <span className="font-mono text-xs uppercase font-semibold text-slate-400">
                        {currentColor}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap pt-0.5">
                      {SWATCH_PALETTE.slice(0, 8).map(hex => (
                        <button
                          key={hex}
                          onClick={() => onColorChange(symbol, hex)}
                          className={`w-3.5 h-3.5 rounded-full border hover:scale-125 transition-transform ${
                            isDarkMode ? 'border-slate-600' : 'border-slate-300'
                          }`}
                          style={{ backgroundColor: hex }}
                          title={`Set color ${hex}`}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] text-slate-400 font-extrabold uppercase tracking-wider">
                      <span>Radius</span>
                      <span className="font-mono font-bold text-teal-500">
                        {currentScale.toFixed(2)}x ({actualRadius} Å)
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.3"
                      max="2.5"
                      step="0.05"
                      value={currentScale}
                      onChange={(e) => onRadiusChange(symbol, parseFloat(e.target.value))}
                      className={`w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-teal-500 ${
                        isDarkMode ? 'bg-slate-700' : 'bg-slate-200'
                      }`}
                    />
                    <div className="flex justify-between text-[9px] text-slate-400 font-mono">
                      <span>0.3x</span>
                      <span>1.0x</span>
                      <span>2.5x</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

interface BgColorModalProps {
  onClose: () => void;
  customBgColor: string | null;
  activeBgColor: string;
  setCustomBgColor: (color: string | null) => void;
  isDarkMode: boolean;
}

const PRESET_BG_COLORS = [
  { name: 'Pure White', hex: '#ffffff' },
  { name: 'Soft Gray', hex: '#f8fafc' },
  { name: 'Light Cream', hex: '#fafaf9' },
  { name: 'Warm Off-White', hex: '#f5f5f4' },
  { name: 'Dark Slate', hex: '#0f172a' },
  { name: 'Cool Charcoal', hex: '#1e293b' },
  { name: 'Deep Navy', hex: '#090d16' },
  { name: 'Pitch Black', hex: '#000000' }
];

const BgColorModal: React.FC<BgColorModalProps> = ({
  onClose,
  customBgColor,
  activeBgColor,
  setCustomBgColor,
  isDarkMode,
}) => {
  return (
    <div
      className={`absolute top-4 left-1/2 -translate-x-1/2 z-30 w-[94%] max-w-sm p-4 rounded-xl border shadow-2xl backdrop-blur-md transition-all ${
        isDarkMode
          ? 'bg-slate-900/95 border-slate-700 text-slate-100 shadow-black/70'
          : 'bg-white/95 border-slate-200 text-slate-800 shadow-slate-400/30'
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`flex items-center justify-between pb-2.5 border-b ${isDarkMode ? 'border-slate-800' : 'border-slate-200'}`}>
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-teal-500/10 text-teal-500">
            <PaintBucket size={18} />
          </div>
          <div>
            <h3 className="text-sm font-bold">Canvas Background</h3>
            <p className="text-[11px] text-slate-400">Set canvas background color & theme</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {customBgColor && (
            <button
              onClick={() => setCustomBgColor(null)}
              className={`text-[11px] font-bold px-2 py-1 rounded flex items-center gap-1 transition-colors ${
                isDarkMode
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
              title="Reset background color to default"
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
          )}
          <button
            onClick={onClose}
            className={`p-1 rounded-lg transition-colors ${
              isDarkMode
                ? 'hover:bg-slate-800 text-slate-400 hover:text-slate-200'
                : 'hover:bg-slate-100 text-slate-400 hover:text-slate-700'
            }`}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        <div className={`p-3 rounded-lg border ${isDarkMode ? 'bg-slate-800/60 border-slate-700/80' : 'bg-slate-50 border-slate-200'}`}>
          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block mb-2">
            Custom Color
          </label>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={activeBgColor}
                onChange={(e) => setCustomBgColor(e.target.value)}
                className="w-8 h-8 rounded-lg border-0 p-0 cursor-pointer bg-transparent shadow-sm"
              />
              <span className="font-mono text-xs font-bold uppercase text-slate-400">
                {activeBgColor}
              </span>
            </div>
            <span
              className={`w-7 h-7 rounded-md border shadow-inner ${isDarkMode ? 'border-slate-600' : 'border-slate-300'}`}
              style={{ backgroundColor: activeBgColor }}
            />
          </div>
        </div>

        <div className={`p-3 rounded-lg border ${isDarkMode ? 'bg-slate-800/60 border-slate-700/80' : 'bg-slate-50 border-slate-200'}`}>
          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block mb-2">
            Presets
          </label>
          <div className="grid grid-cols-4 gap-2">
            {PRESET_BG_COLORS.map((preset) => (
              <button
                key={preset.hex}
                onClick={() => setCustomBgColor(preset.hex)}
                className={`flex flex-col items-center p-1.5 rounded-lg border text-center transition-all hover:scale-105 ${
                  activeBgColor.toLowerCase() === preset.hex.toLowerCase()
                    ? 'ring-2 ring-teal-500 border-teal-500 bg-teal-500/10'
                    : isDarkMode ? 'border-slate-700 hover:border-slate-500' : 'border-slate-200 hover:border-slate-400'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full border shadow-sm mb-1 ${isDarkMode ? 'border-slate-600' : 'border-slate-300'}`}
                  style={{ backgroundColor: preset.hex }}
                />
                <span className="text-[9px] font-medium truncate w-full">{preset.name}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

interface PublicationExportModalProps {
  onClose: () => void;
  onExport: (scale: number, bgMode: 'transparent' | 'white' | 'theme') => void;
  formula?: string;
}

const PublicationExportModal: React.FC<PublicationExportModalProps> = ({ onClose, onExport, formula }) => {
  const [scale, setScale] = useState<number>(3);
  const [bgMode, setBgMode] = useState<'transparent' | 'white' | 'theme'>('transparent');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl p-6 max-w-md w-full flex flex-col gap-5 text-slate-800" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-start">
          <div>
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Download size={20} className="text-teal-600" />
              Publication-Quality Figure Export
            </h3>
            <p className="text-xs text-slate-500 mt-1">Export high-DPI vector-sharp figures formatted for papers and journal manuscripts ({formula || 'Crystal Structure'}).</p>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-slate-100 rounded-full text-slate-400 hover:text-slate-700 transition-colors">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] font-extrabold text-slate-500 uppercase tracking-wider block">Target Resolution</label>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setScale(1)}
              className={`p-3 rounded-xl border text-left flex flex-col justify-between transition-all ${scale === 1 ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20' : 'border-slate-200 hover:bg-slate-50'}`}
            >
              <span className="text-xs font-bold text-slate-900">Standard</span>
              <span className="text-[10px] text-slate-500 font-mono mt-1">1080p (1x)</span>
            </button>
            <button
              type="button"
              onClick={() => setScale(3)}
              className={`p-3 rounded-xl border text-left flex flex-col justify-between transition-all ${scale === 3 ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20' : 'border-slate-200 hover:bg-slate-50'}`}
            >
              <span className="text-xs font-bold text-teal-700 flex items-center gap-1">4K Ultra HD</span>
              <span className="text-[10px] text-slate-500 font-mono mt-1">3840px (3x)</span>
            </button>
            <button
              type="button"
              onClick={() => setScale(5)}
              className={`p-3 rounded-xl border text-left flex flex-col justify-between transition-all ${scale === 5 ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20' : 'border-slate-200 hover:bg-slate-50'}`}
            >
              <span className="text-xs font-bold text-slate-900">8K Vector</span>
              <span className="text-[10px] text-slate-500 font-mono mt-1">6400px (5x)</span>
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] font-extrabold text-slate-500 uppercase tracking-wider block">Background Format</label>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setBgMode('transparent')}
              className={`p-2.5 rounded-xl border text-center transition-all ${bgMode === 'transparent' ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20 text-teal-900 font-bold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            >
              <span className="text-xs">Transparent</span>
              <span className="block text-[9px] text-slate-400 mt-0.5">Alpha cutout</span>
            </button>
            <button
              type="button"
              onClick={() => setBgMode('white')}
              className={`p-2.5 rounded-xl border text-center transition-all ${bgMode === 'white' ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20 text-teal-900 font-bold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            >
              <span className="text-xs">Journal White</span>
              <span className="block text-[9px] text-slate-400 mt-0.5">Paper / PDF</span>
            </button>
            <button
              type="button"
              onClick={() => setBgMode('theme')}
              className={`p-2.5 rounded-xl border text-center transition-all ${bgMode === 'theme' ? 'border-teal-600 bg-teal-50/60 ring-2 ring-teal-600/20 text-teal-900 font-bold' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            >
              <span className="text-xs">Canvas Theme</span>
              <span className="block text-[9px] text-slate-400 mt-0.5">Dark / Light</span>
            </button>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => onExport(scale, bgMode)}
            className="px-5 py-2 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-lg shadow-md shadow-teal-600/20 transition-all flex items-center gap-1.5"
          >
            <Download size={14} />
            Download Publication PNG
          </button>
        </div>
      </div>
    </div>
  );
};

interface ArrowGizmoProps {
  labelColor: string;
  labels?: [string, string, string];
  axisColors?: [string, string, string];
  scale?: number;
}

const AxisLabelSprite: React.FC<{
  position: [number, number, number];
  label: string;
  color: string;
  onClick: () => void;
}> = React.memo(({ position, label, color, onClick }) => {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.beginPath();
      ctx.arc(32, 32, 22, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, 32, 33);
    }
    return new THREE.CanvasTexture(canvas);
  }, [color, label]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  return (
    <sprite
      position={position}
      scale={0.38}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
    >
      <spriteMaterial map={texture} alphaTest={0.2} toneMapped={false} />
    </sprite>
  );
});
AxisLabelSprite.displayName = 'AxisLabelSprite';

const GIZMO_AXES = [
  { dir: new THREE.Vector3(1, 0, 0), rot: [0, 0, -Math.PI / 2] as [number, number, number], index: 0 },
  { dir: new THREE.Vector3(0, 1, 0), rot: [0, 0, 0] as [number, number, number], index: 1 },
  { dir: new THREE.Vector3(0, 0, 1), rot: [Math.PI / 2, 0, 0] as [number, number, number], index: 2 },
];

const ArrowGizmo: React.FC<ArrowGizmoProps> = React.memo(({
  labels = ['a', 'b', 'c'],
  axisColors = ['#ef4444', '#22c55e', '#3b82f6'],
  scale = 52,
}) => {
  const { tweenCamera } = useGizmoContext();
  const [hoveredAxis, setHoveredAxis] = useState<number | null>(null);

  return (
    <group scale={scale}>
      {GIZMO_AXES.map(({ dir, rot, index }) => {
        const color = axisColors[index];
        const label = labels[index];
        const isHovered = hoveredAxis === index;
        const shaftLength = 0.65;
        const headLength = 0.35;
        const radius = isHovered ? 0.048 : 0.035;
        const headRadius = isHovered ? 0.13 : 0.095;
        const tipPos: [number, number, number] = [dir.x * 1.22, dir.y * 1.22, dir.z * 1.22];

        return (
          <group key={label}>
            <group rotation={rot}>
              <mesh position={[0, shaftLength / 2, 0]}>
                <cylinderGeometry args={[radius, radius, shaftLength, 12]} />
                <meshBasicMaterial color={color} toneMapped={false} />
              </mesh>
              <mesh
                position={[0, shaftLength + headLength / 2, 0]}
                onPointerOver={(e) => { e.stopPropagation(); setHoveredAxis(index); }}
                onPointerOut={(e) => { e.stopPropagation(); setHoveredAxis(null); }}
                onClick={(e) => {
                  e.stopPropagation();
                  tweenCamera(dir);
                }}
              >
                <coneGeometry args={[headRadius, headLength, 12]} />
                <meshBasicMaterial color={color} toneMapped={false} />
              </mesh>
            </group>

            <AxisLabelSprite
              position={tipPos}
              label={label}
              color={color}
              onClick={() => tweenCamera(dir)}
            />
          </group>
        );
      })}
      <mesh>
        <sphereGeometry args={[0.065, 12, 12]} />
        <meshBasicMaterial color="#94a3b8" toneMapped={false} />
      </mesh>
    </group>
  );
});
ArrowGizmo.displayName = 'ArrowGizmo';

interface ContextMenuData {
  x: number;
  y: number;
  index: number;
  symbol: string;
}

const StructureViewer: React.FC<StructureViewerProps> = ({ structure, params, onStructureChange, onOpenBrillouinZone }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState<number>(960);

  const [showLattice, setShowLattice] = useState(true);
  const [showKPoints, setShowKPoints] = useState(false);
  const [showLegend, setShowLegend] = useState(true);
  const [showAxes, setShowAxes] = useState(true);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [customBgColor, setCustomBgColor] = useState<string | null>(null);
  const [showBgColorPicker, setShowBgColorPicker] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ViewMode>('ball-stick');
  const [selectedAtomIndex, setSelectedAtomIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  const [customColors, setCustomColors] = useState<Record<string, string>>({});
  const [customRadii, setCustomRadii] = useState<Record<string, number>>({});
  const [showElementStyleModal, setShowElementStyleModal] = useState<boolean>(false);
  const [showPeriodicTable, setShowPeriodicTable] = useState(false);
  const [atomToReplaceIndex, setAtomToReplaceIndex] = useState<number | null>(null);

  const [bondScale, setBondScale] = useState<number>(1.15);
  const [isOrthographic, setIsOrthographic] = useState<boolean>(true);
  const [activeAxisView, setActiveAxisView] = useState<'a' | 'b' | 'c' | '3d'>('3d');
  const [showExportModal, setShowExportModal] = useState<boolean>(false);

  // Measure actual visualization panel width so toolbar adjusts to screen AND sidebar width
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) setPanelWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.round(entry.contentRect.width);
        if (w > 0) setPanelWidth(w);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isWideToolbar = panelWidth >= 1410;
  const isCompactToolbar = panelWidth < 690;

  const handleColorChange = useCallback((symbol: string, color: string) => {
    setCustomColors(prev => ({ ...prev, [symbol]: color }));
  }, []);

  const handleRadiusChange = useCallback((symbol: string, radiusScale: number) => {
    setCustomRadii(prev => ({ ...prev, [symbol]: radiusScale }));
  }, []);

  const handleResetElementStyle = useCallback((symbol: string) => {
    setCustomColors(prev => {
      const copy = { ...prev };
      delete copy[symbol];
      return copy;
    });
    setCustomRadii(prev => {
      const copy = { ...prev };
      delete copy[symbol];
      return copy;
    });
  }, []);

  const handleResetAllElementStyles = useCallback(() => {
    setCustomColors({});
    setCustomRadii({});
  }, []);

  const glRef = useRef<THREE.WebGLRenderer | null>(null);
  const threeStateRef = useRef<{ gl: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.Camera } | null>(null);
  const controlsRef = useRef<any>(null);
  const cameraRef = useRef<any>(null);

  const handleSceneCreated = useCallback((state: { gl: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.Camera }) => {
    threeStateRef.current = state;
    glRef.current = state.gl;
  }, []);

  const activeBgColor = customBgColor || (isDarkMode ? '#0f172a' : '#ffffff');

  const contrastColor = useMemo(() => {
    const hex = activeBgColor.replace('#', '');
    if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return luminance > 0.5 ? '#1e293b' : '#f8fafc';
    }
    return isDarkMode ? '#f8fafc' : '#1e293b';
  }, [activeBgColor, isDarkMode]);

  const getAtomColor = useCallback((symbol: string) => {
    if (customColors[symbol]) return customColors[symbol];
    if (ELEMENT_COLORS[symbol]) return ELEMENT_COLORS[symbol];

    let hash = 0;
    for (let i = 0; i < symbol.length; i++) {
      hash = symbol.charCodeAt(i) + ((hash << 5) - hash);
    }
    const c = (hash & 0x00FFFFFF).toString(16).toUpperCase();
    return '#' + '00000'.substring(0, 6 - c.length) + c;
  }, [customColors]);

  const fixedCenter = useMemo(() => {
    if (structure?.lattice && structure.lattice.length === 3) {
      const [a1, a2, a3] = structure.lattice;
      return [
        (a1[0] + a2[0] + a3[0]) / 2,
        (a1[1] + a2[1] + a3[1]) / 2,
        (a1[2] + a2[2] + a3[2]) / 2,
      ] as [number, number, number];
    }
    if (!structure?.atoms?.length) return [0, 0, 0] as [number, number, number];
    let x = 0, y = 0, z = 0;
    structure.atoms.forEach(a => { x += a.x; y += a.y; z += a.z; });
    const n = structure.atoms.length;
    return [x / n, y / n, z / n] as [number, number, number];
  }, [structure?.lattice, structure?.atoms?.length]);

  const maxExtent = useMemo(() => {
    if (structure?.lattice && structure.lattice.length === 3) {
      const [a1, a2, a3] = structure.lattice;
      const sx = a1[0] + a2[0] + a3[0];
      const sy = a1[1] + a2[1] + a3[1];
      const sz = a1[2] + a2[2] + a3[2];
      return Math.max(5, Math.hypot(sx * 0.5, sy * 0.5, sz * 0.5));
    }
    if (!structure?.atoms?.length) return 10;
    let maxDistSq = 0;
    const [cx, cy, cz] = fixedCenter;
    structure.atoms.forEach(a => {
      const dSq = (a.x - cx) ** 2 + (a.y - cy) ** 2 + (a.z - cz) ** 2;
      if (dSq > maxDistSq) maxDistSq = dSq;
    });
    return Math.max(5, Math.sqrt(maxDistSq));
  }, [structure?.lattice, structure?.atoms?.length, fixedCenter]);

  const isFirstRenderRef = useRef(true);
  const prevLatticeKeyRef = useRef<string>('');

  useEffect(() => {
    if (!controlsRef.current || !cameraRef.current || !structure) return;

    const currentLatticeKey = structure.lattice
      ? JSON.stringify(structure.lattice)
      : `${structure.formula}_${structure.atoms.length}`;

    if (isFirstRenderRef.current || prevLatticeKeyRef.current !== currentLatticeKey) {
      isFirstRenderRef.current = false;
      prevLatticeKeyRef.current = currentLatticeKey;

      controlsRef.current.target.set(fixedCenter[0], fixedCenter[1], fixedCenter[2]);
      const initialZoom = Math.min(80, Math.max(15, 300 / maxExtent));
      if (cameraRef.current.isOrthographicCamera) {
        cameraRef.current.zoom = initialZoom;
      }
      cameraRef.current.updateProjectionMatrix();
      controlsRef.current.update();
    }
  }, [structure, fixedCenter, maxExtent]);

  const uniqueElements = useMemo(() => {
    if (!structure?.atoms) return [];
    return Array.from(new Set(structure.atoms.map(a => a.symbol))).sort();
  }, [structure]);

  const sphereDetail = useMemo(() => {
    const atomCount = structure?.atoms?.length || 0;
    if (atomCount > 300) return 12;
    if (atomCount > 100) return 16;
    return 24;
  }, [structure?.atoms?.length]);

  // Spatial-hash accelerated bond geometry (decoupled from customColors for zero recompute on color edits)
  const bondGeometries = useMemo<BondGeometryData[]>(() => {
    if (!structure?.atoms || viewMode !== 'ball-stick') return [];
    const atoms = structure.atoms;
    const len = atoms.length;
    if (len < 2) return [];

    const computedBonds: BondGeometryData[] = [];
    const radii = atoms.map(a => (COVALENT_RADII[a.symbol] || COVALENT_RADII.default) * (customRadii[a.symbol] ?? 1.0));

    const checkPair = (i: number, j: number) => {
      const a1 = atoms[i];
      const a2 = atoms[j];
      const dx = a1.x - a2.x;
      const dy = a1.y - a2.y;
      const dz = a1.z - a2.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > 30 || distSq < 0.16) return;
      const dist = Math.sqrt(distSq);
      const cutoff = (radii[i] + radii[j]) * bondScale;
      if (dist <= cutoff) {
        const strength = 1 - (dist / cutoff);
        const radius = 0.05 + (0.05 * strength);
        computedBonds.push({
          start: [a1.x, a1.y, a1.z],
          end: [a2.x, a2.y, a2.z],
          startSym: a1.symbol,
          endSym: a2.symbol,
          radius,
          key: `${i}-${j}`,
        });
      }
    };

    if (len <= 64) {
      for (let i = 0; i < len; i++) {
        for (let j = i + 1; j < len; j++) {
          checkPair(i, j);
        }
      }
    } else {
      const cellSize = 5.5;
      const grid = new Map<string, number[]>();
      for (let i = 0; i < len; i++) {
        const cx = Math.floor(atoms[i].x / cellSize);
        const cy = Math.floor(atoms[i].y / cellSize);
        const cz = Math.floor(atoms[i].z / cellSize);
        const key = `${cx},${cy},${cz}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(i);
        else grid.set(key, [i]);
      }
      for (let i = 0; i < len; i++) {
        const cx = Math.floor(atoms[i].x / cellSize);
        const cy = Math.floor(atoms[i].y / cellSize);
        const cz = Math.floor(atoms[i].z / cellSize);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            for (let oz = -1; oz <= 1; oz++) {
              const neighbors = grid.get(`${cx + ox},${cy + oy},${cz + oz}`);
              if (!neighbors) continue;
              for (let k = 0; k < neighbors.length; k++) {
                const j = neighbors[k];
                if (j > i) checkPair(i, j);
              }
            }
          }
        }
      }
    }

    return computedBonds;
  }, [structure, viewMode, bondScale, customRadii]);

  const alignToAxis = useCallback((axis: 'a' | 'b' | 'c' | '3d') => {
    if (!controlsRef.current || !cameraRef.current) return;
    setActiveAxisView(axis);

    const [cx, cy, cz] = fixedCenter;
    const dist = maxExtent * 3.5;

    let dir = new THREE.Vector3(1, 1, 1).normalize();

    if (structure?.lattice && structure.lattice.length === 3) {
      const [la, lb, lc] = structure.lattice.map(v => new THREE.Vector3(v[0], v[1], v[2]));
      if (axis === 'a') dir = la.clone().normalize();
      else if (axis === 'b') dir = lb.clone().normalize();
      else if (axis === 'c') dir = lc.clone().normalize();
      else dir = la.clone().add(lb).add(lc).normalize();
    } else {
      if (axis === 'a') dir = new THREE.Vector3(1, 0, 0);
      else if (axis === 'b') dir = new THREE.Vector3(0, 1, 0);
      else if (axis === 'c') dir = new THREE.Vector3(0, 0, 1);
      else dir = new THREE.Vector3(1, 1, 1).normalize();
    }

    const newPos = new THREE.Vector3(cx, cy, cz).add(dir.multiplyScalar(dist));

    cameraRef.current.position.set(newPos.x, newPos.y, newPos.z);
    controlsRef.current.target.set(cx, cy, cz);

    if (axis === 'c') {
      cameraRef.current.up.set(0, 1, 0);
    } else {
      cameraRef.current.up.set(0, 0, 1);
    }

    cameraRef.current.lookAt(cx, cy, cz);

    if (cameraRef.current.isOrthographicCamera) {
      cameraRef.current.zoom = Math.min(80, Math.max(15, 300 / maxExtent));
    }

    cameraRef.current.updateProjectionMatrix();
    controlsRef.current.update();
  }, [fixedCenter, maxExtent, structure?.lattice]);

  const panStructure = useCallback((direction: 'up' | 'down' | 'left' | 'right' | 'center') => {
    if (!controlsRef.current || !cameraRef.current) return;

    if (direction === 'center') {
      controlsRef.current.target.set(fixedCenter[0], fixedCenter[1], fixedCenter[2]);
      controlsRef.current.update();
      return;
    }

    const step = maxExtent * 0.15;
    const cam = cameraRef.current;
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    cam.matrixWorld.extractBasis(right, up, new THREE.Vector3());

    const shift = new THREE.Vector3();
    if (direction === 'left') shift.addScaledVector(right, step);
    if (direction === 'right') shift.addScaledVector(right, -step);
    if (direction === 'up') shift.addScaledVector(up, -step);
    if (direction === 'down') shift.addScaledVector(up, step);

    controlsRef.current.target.add(shift);
    cam.position.add(shift);
    controlsRef.current.update();
  }, [fixedCenter, maxExtent]);

  const zoomStructure = useCallback((factor: number) => {
    if (!cameraRef.current || !controlsRef.current) return;
    const cam = cameraRef.current;
    if (cam.isOrthographicCamera) {
      cam.zoom = Math.max(5, Math.min(300, cam.zoom * factor));
      cam.updateProjectionMatrix();
    } else {
      const target = controlsRef.current.target;
      cam.position.sub(target).multiplyScalar(1 / factor).add(target);
    }
    controlsRef.current.update();
  }, []);

  const reciprocalLattice = useMemo(() => {
    if (!structure?.lattice) return null;
    return getReciprocalLattice(structure.lattice);
  }, [structure?.lattice]);

  const kPoints = useMemo(() => {
    if (!showKPoints || !reciprocalLattice) return [];
    if (params?.k_points?.type === 'automatic' && params.k_points.values) {
      return generateKPointGrid(reciprocalLattice, params.k_points.values);
    }
    if (params?.k_points?.points) {
      return params.k_points.points.map(p => [p.x, p.y, p.z]);
    }
    return [];
  }, [showKPoints, reciprocalLattice, params?.k_points]);

  const handleAtomClick = useCallback((e: ThreeEvent<MouseEvent>, index: number) => {
    e.stopPropagation();
    setSelectedAtomIndex(index);
    setContextMenu(null);
  }, []);

  const handleAtomContextMenu = useCallback((e: ThreeEvent<MouseEvent>, index: number) => {
    e.stopPropagation();
    e.nativeEvent.preventDefault();
    if (!structure?.atoms?.[index]) return;
    setContextMenu({
      x: e.nativeEvent.clientX,
      y: e.nativeEvent.clientY,
      index,
      symbol: structure.atoms[index].symbol,
    });
    setSelectedAtomIndex(index);
  }, [structure?.atoms]);

  const handleBackgroundClick = useCallback(() => {
    setSelectedAtomIndex(null);
    setContextMenu(null);
  }, []);

  const handleDownload = useCallback(() => {
    setShowExportModal(true);
  }, []);

  const handleExecuteExport = useCallback((scale: number, bgMode: 'transparent' | 'white' | 'theme') => {
    if (!threeStateRef.current) return;
    const { gl, scene, camera } = threeStateRef.current;

    const width = gl.domElement.clientWidth;
    const height = gl.domElement.clientHeight;

    const originalPixelRatio = gl.getPixelRatio();
    const originalClearColor = new THREE.Color();
    gl.getClearColor(originalClearColor);
    const originalClearAlpha = gl.getClearAlpha();

    try {
      gl.setPixelRatio(scale);
      gl.setSize(width, height, false);

      if (bgMode === 'transparent') {
        gl.setClearColor(0x000000, 0);
      } else if (bgMode === 'white') {
        gl.setClearColor(0xffffff, 1);
      } else {
        gl.setClearColor(new THREE.Color(activeBgColor), 1);
      }

      gl.render(scene, camera);

      const dataUrl = gl.domElement.toDataURL('image/png');
      const link = document.createElement('a');
      const formulaStr = structure?.formula || 'crystal_structure';
      link.download = `${formulaStr}_publication_${scale}x.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error('Failed to export publication image:', err);
    } finally {
      gl.setPixelRatio(originalPixelRatio);
      gl.setSize(width, height, false);
      gl.setClearColor(originalClearColor, originalClearAlpha);
      gl.render(scene, camera);
    }

    setShowExportModal(false);
  }, [activeBgColor, structure?.formula]);

  const handleResetView = useCallback(() => {
    alignToAxis('3d');
  }, [alignToAxis]);

  const closeMenu = useCallback(() => setContextMenu(null), []);
  const handleToggleFix = useCallback(() => {
    if (!contextMenu || !structure?.atoms) return;
    const newAtoms = [...structure.atoms];
    const atom = newAtoms[contextMenu.index];
    const isFixed = atom.if_pos && atom.if_pos[0] === 0;
    newAtoms[contextMenu.index] = { ...atom, if_pos: isFixed ? undefined : [0, 0, 0] };
    onStructureChange({ ...structure, atoms: newAtoms });
    closeMenu();
  }, [contextMenu, structure, onStructureChange, closeMenu]);

  const handleDelete = useCallback(() => {
    if (!contextMenu || !structure?.atoms) return;
    const newAtoms = structure.atoms.filter((_, i) => i !== contextMenu.index);
    onStructureChange({ ...structure, atoms: newAtoms });
    setSelectedAtomIndex(null);
    closeMenu();
  }, [contextMenu, structure, onStructureChange, closeMenu]);

  const handleReplace = useCallback(() => {
    if (!contextMenu || !structure?.atoms) return;
    setAtomToReplaceIndex(contextMenu.index);
    setShowPeriodicTable(true);
    closeMenu();
  }, [contextMenu, structure]);

  const handleElementSelect = useCallback((newSymbol: string) => {
    if (atomToReplaceIndex === null || !structure?.atoms) return;
    const atom = structure.atoms[atomToReplaceIndex];
    if (newSymbol && newSymbol !== atom.symbol) {
      const newAtoms = [...structure.atoms];
      newAtoms[atomToReplaceIndex] = { ...atom, symbol: newSymbol };
      onStructureChange({ ...structure, atoms: newAtoms });
    }
    setShowPeriodicTable(false);
    setAtomToReplaceIndex(null);
  }, [atomToReplaceIndex, structure, onStructureChange]);

  // Shared toolbar theme helpers
  const groupShell = `flex items-center p-0.5 rounded-lg border shrink-0 ${
    isCompactToolbar ? 'h-7' : 'h-8'
  } ${isDarkMode ? 'bg-slate-800/80 border-slate-700' : 'bg-slate-100 border-slate-200'}`;

  const iconBtnSize = isCompactToolbar ? 'w-6 h-6' : 'w-7 h-7';
  const actionBtnSize = isCompactToolbar ? 'w-7 h-7' : 'w-8 h-8';
  const iconIdle = isDarkMode
    ? 'text-slate-400 hover:text-white hover:bg-slate-700/80'
    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70';

  // Reusable toolbar control groups for clean adaptive arrangement across all panel widths
  const structureBadge = (
    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
      <span className="w-2 h-2 rounded-full bg-teal-500 animate-pulse shrink-0" />
      <span className={`font-mono font-extrabold text-xs truncate max-w-[110px] sm:max-w-[160px] ${isDarkMode ? 'text-slate-100' : 'text-slate-900'}`}>
        {structure?.formula || 'Crystal'}
      </span>
      <span className={`text-[10px] font-mono shrink-0 ${isDarkMode ? 'text-slate-400' : 'text-slate-500'}`}>
        {structure?.atoms?.length || 0} atoms
      </span>
      {structure?.detectedInfo?.bravaisName && panelWidth >= 520 && (
        <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border truncate max-w-[125px] ${
          isDarkMode
            ? 'bg-teal-950/60 text-teal-300 border-teal-800/60'
            : 'bg-teal-50 text-teal-700 border-teal-200'
        }`}>
          {structure.detectedInfo.bravaisName}
        </span>
      )}
    </div>
  );

  const axisGroup = (
    <div className={groupShell} role="group" aria-label="Camera axis views">
      {(['3d', 'a', 'b', 'c'] as const).map((axis) => (
        <button
          key={axis}
          onClick={() => alignToAxis(axis)}
          className={`${iconBtnSize} rounded-md font-mono text-[10px] font-bold flex items-center justify-center transition-all ${
            activeAxisView === axis
              ? 'bg-teal-600 text-white shadow-xs'
              : iconIdle
          }`}
          title={`Align camera to ${axis.toUpperCase()} view`}
        >
          {axis.toUpperCase()}
        </button>
      ))}
    </div>
  );

  const viewModeGroup = (
    <div className={groupShell} role="group" aria-label="Display style">
      <button
        onClick={() => setViewMode('ball-stick')}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${viewMode === 'ball-stick' ? 'bg-teal-600 text-white shadow-xs' : iconIdle}`}
        title="Ball & Stick View"
      >
        <Share2 size={13} />
      </button>
      <button
        onClick={() => setViewMode('filled')}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${viewMode === 'filled' ? 'bg-teal-600 text-white shadow-xs' : iconIdle}`}
        title="Space-Filling (Van der Waals) View"
      >
        <Circle size={13} fill={viewMode === 'filled' ? 'currentColor' : 'none'} />
      </button>
      <button
        onClick={() => setViewMode('atoms')}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${viewMode === 'atoms' ? 'bg-teal-600 text-white shadow-xs' : iconIdle}`}
        title="Atoms Only View"
      >
        <Grip size={13} />
      </button>
    </div>
  );

  const overlayGroup = (
    <div className={groupShell} role="group" aria-label="Scene overlays">
      <button
        onClick={() => setShowLattice(v => !v)}
        disabled={!structure}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${showLattice ? 'bg-teal-600/20 text-teal-600 font-bold' : iconIdle}`}
        title="Toggle Unit Cell Lattice"
      >
        <Layers size={13} />
      </button>
      <button
        onClick={() => setShowKPoints(v => !v)}
        disabled={!structure || !params}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${showKPoints ? 'bg-teal-600/20 text-teal-600 font-bold' : iconIdle}`}
        title="Toggle K-Point Mesh"
      >
        <Grid3X3 size={13} />
      </button>
      <button
        onClick={() => setShowAxes(v => !v)}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${showAxes ? 'bg-teal-600/20 text-teal-600 font-bold' : iconIdle}`}
        title="Toggle Coordinate Axes"
      >
        <Compass size={13} />
      </button>
      <button
        onClick={() => setShowLegend(v => !v)}
        disabled={!structure}
        className={`${iconBtnSize} rounded-md flex items-center justify-center transition-all ${showLegend ? 'bg-teal-600/20 text-teal-600 font-bold' : iconIdle}`}
        title="Toggle Element Legend"
      >
        <List size={13} />
      </button>
    </div>
  );

  const projectionBtn = (
    <button
      onClick={() => setIsOrthographic(v => !v)}
      className={`${isCompactToolbar ? 'h-7 px-2' : 'h-8 px-2.5'} flex items-center gap-1 rounded-lg border text-[11px] font-semibold transition-all shrink-0 ${
        isOrthographic
          ? (isDarkMode ? 'bg-slate-800 text-teal-400 border-slate-700' : 'bg-slate-100 text-slate-800 border-slate-300')
          : (isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-100')
      }`}
      title={isOrthographic ? 'Switch to Perspective Projection' : 'Switch to Orthographic Projection'}
    >
      <Box size={13} className="text-teal-500 shrink-0" />
      <span>{isOrthographic ? 'Ortho' : 'Persp'}</span>
    </button>
  );

  const navGroup = (
    <div className={groupShell} role="group" aria-label="Zoom and pan">
      <button onClick={() => zoomStructure(1.2)} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Zoom In">
        <ZoomIn size={13} />
      </button>
      <button onClick={() => zoomStructure(0.8)} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Zoom Out">
        <ZoomOut size={13} />
      </button>
      {panelWidth >= 480 && (
        <>
          <div className={`h-3.5 w-px mx-0.5 ${isDarkMode ? 'bg-slate-700' : 'bg-slate-300'}`} />
          <button onClick={() => panStructure('left')} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Pan Left">
            <ArrowLeft size={12} />
          </button>
          <button onClick={() => panStructure('up')} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Pan Up">
            <ArrowUp size={12} />
          </button>
          <button onClick={() => panStructure('down')} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Pan Down">
            <ArrowDown size={12} />
          </button>
          <button onClick={() => panStructure('right')} className={`${iconBtnSize} rounded-md flex items-center justify-center transition-colors ${iconIdle}`} title="Pan Right">
            <ArrowRight size={12} />
          </button>
        </>
      )}
      <button onClick={() => panStructure('center')} className={`${iconBtnSize} rounded-md flex items-center justify-center text-teal-600 hover:bg-teal-500/10 transition-colors`} title="Recenter Camera Target">
        <Focus size={13} />
      </button>
    </div>
  );

  const bondSliderGroup = (
    <div className={`${isCompactToolbar ? 'h-7 px-2' : 'h-8 px-2.5'} flex items-center gap-1.5 rounded-lg border shrink-0 ${
      isDarkMode ? 'bg-slate-800/80 border-slate-700' : 'bg-slate-100 border-slate-200'
    }`}>
      <Sliders size={12} className="text-slate-400 shrink-0" />
      {!isCompactToolbar && (
        <span className={`text-[10px] font-bold ${isDarkMode ? 'text-slate-400' : 'text-slate-500'}`}>Bonds:</span>
      )}
      <input
        type="range"
        min="0.8"
        max="1.4"
        step="0.05"
        value={bondScale}
        onChange={(e) => setBondScale(parseFloat(e.target.value))}
        className="w-12 sm:w-14 h-1 bg-slate-300 rounded-lg appearance-none cursor-pointer accent-teal-600"
        title={`Bond Cutoff Scale: ${bondScale.toFixed(2)}x expected covalent bond length.`}
      />
      <span className={`text-[10px] font-mono font-bold w-7 ${isDarkMode ? 'text-teal-400' : 'text-teal-600'}`}>
        {bondScale.toFixed(2)}x
      </span>
    </div>
  );

  const styleAndResetButtons = (
    <div className="flex items-center gap-1 shrink-0">
      <button
        onClick={() => {
          setShowElementStyleModal(v => !v);
          setShowBgColorPicker(false);
        }}
        disabled={!structure}
        className={`${actionBtnSize} rounded-lg border flex items-center justify-center transition-all ${
          showElementStyleModal
            ? 'bg-teal-600 text-white border-teal-500 shadow-xs'
            : isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white hover:bg-slate-800' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
        }`}
        title="Atom Colors & Radii per Element"
      >
        <Palette size={14} className={showElementStyleModal ? 'text-white' : 'text-teal-500'} />
      </button>

      <button
        onClick={() => {
          setShowBgColorPicker(v => !v);
          setShowElementStyleModal(false);
        }}
        className={`${actionBtnSize} rounded-lg border relative flex items-center justify-center transition-all ${
          showBgColorPicker
            ? 'bg-teal-600 text-white border-teal-500 shadow-xs'
            : isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white hover:bg-slate-800' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
        }`}
        title="Set Canvas Background Color"
      >
        <PaintBucket size={14} className={showBgColorPicker ? 'text-white' : 'text-teal-500'} />
        <span
          className="absolute bottom-0.5 right-0.5 w-2 h-2 rounded-full border border-white shadow-xs"
          style={{ backgroundColor: activeBgColor }}
        />
      </button>

      <button
        onClick={() => setIsDarkMode(v => !v)}
        className={`${actionBtnSize} rounded-lg border flex items-center justify-center transition-all ${
          isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white hover:bg-slate-800' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
        }`}
        title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      >
        {isDarkMode ? <Moon size={14} /> : <Sun size={14} />}
      </button>

      <button
        onClick={handleResetView}
        className={`${actionBtnSize} rounded-lg border flex items-center justify-center transition-all ${
          isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white hover:bg-slate-800' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
        }`}
        title="Reset View & Recenter"
      >
        <RotateCcw size={14} />
      </button>
    </div>
  );

  const exportBtn = (
    <button
      onClick={handleDownload}
      className={`${isCompactToolbar ? 'h-7 px-2' : 'h-8 px-3'} flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold shadow-xs transition-all active:scale-95 shrink-0 cursor-pointer`}
      title="Export High-Resolution Figure"
    >
      <Download size={13} />
      {panelWidth >= 420 && <span>Export</span>}
    </button>
  );

  const bzButton = onOpenBrillouinZone ? (
    <button
      onClick={onOpenBrillouinZone}
      className={`${isCompactToolbar ? 'h-7 px-2' : 'h-8 px-2.5'} flex items-center gap-1.5 rounded-lg border text-[11px] font-bold transition-all shrink-0 cursor-pointer ${
        isDarkMode
          ? 'bg-teal-950/70 hover:bg-teal-900/70 text-teal-300 border-teal-700/80'
          : 'bg-teal-50 hover:bg-teal-100 text-teal-700 border-teal-300'
      }`}
      title="Open Interactive 3D Brillouin Zone & SeeK-path Band Structure Builder"
    >
      <Hexagon size={13} className="text-teal-500 shrink-0" />
      <span>BZ / Path</span>
    </button>
  ) : null;

  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col relative overflow-hidden transition-colors duration-300"
      style={{ backgroundColor: activeBgColor }}
    >
      {/* CONTAINER-AWARE ADAPTIVE TOOLBAR */}
      {structure && (
        <div
          className={`w-full flex-shrink-0 z-20 border-b px-2.5 sm:px-3 py-1.5 transition-colors duration-200 select-none ${
            isDarkMode
              ? 'bg-slate-900/95 border-slate-800 text-slate-100 shadow-xs'
              : 'bg-white/95 border-slate-200 text-slate-800 shadow-xs'
          }`}
        >
          {isWideToolbar ? (
            /* WIDE LAYOUT (>= 1410px): Single balanced horizontal toolbar */
            <div className="flex items-center justify-between gap-2.5 w-full">
              {structureBadge}
              <div className="flex items-center gap-1.5 shrink-0">
                {axisGroup}
                {viewModeGroup}
                {overlayGroup}
                {projectionBtn}
                {navGroup}
                {bondSliderGroup}
                {styleAndResetButtons}
                {bzButton}
                {exportBtn}
              </div>
            </div>
          ) : !isCompactToolbar ? (
            /* MEDIUM LAYOUT (690px - 1409px): Balanced 2-row arrangement with zero awkward wrapping */
            <div className="flex flex-col gap-1.5 w-full">
              <div className="flex items-center justify-between gap-2">
                {structureBadge}
                <div className="flex items-center gap-1.5 shrink-0">
                  {viewModeGroup}
                  {overlayGroup}
                  {projectionBtn}
                  {bzButton}
                  {exportBtn}
                </div>
              </div>
              <div className={`flex items-center justify-between gap-2 pt-1.5 border-t ${isDarkMode ? 'border-slate-800/80' : 'border-slate-100'}`}>
                <div className="flex items-center gap-1.5 shrink-0">
                  {axisGroup}
                  {navGroup}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {bondSliderGroup}
                  {styleAndResetButtons}
                </div>
              </div>
            </div>
          ) : (
            /* COMPACT LAYOUT (< 690px): Clean header row + smooth scrollable controls rail */
            <div className="flex flex-col gap-1.5 w-full">
              <div className="flex items-center justify-between gap-1.5">
                {structureBadge}
                <div className="flex items-center gap-1 shrink-0">
                  {bzButton}
                  {projectionBtn}
                  <button
                    onClick={() => setIsDarkMode(v => !v)}
                    className={`w-7 h-7 rounded-lg border flex items-center justify-center transition-all ${
                      isDarkMode ? 'border-slate-700 text-slate-400 hover:text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                    title={isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                  >
                    {isDarkMode ? <Moon size={13} /> : <Sun size={13} />}
                  </button>
                  {exportBtn}
                </div>
              </div>
              <div className={`flex items-center gap-1.5 overflow-x-auto custom-scrollbar pt-1.5 pb-0.5 border-t ${isDarkMode ? 'border-slate-800/80' : 'border-slate-100'}`}>
                {axisGroup}
                {viewModeGroup}
                {overlayGroup}
                {navGroup}
                {bondSliderGroup}
                <button
                  onClick={() => {
                    setShowElementStyleModal(v => !v);
                    setShowBgColorPicker(false);
                  }}
                  className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-all ${
                    showElementStyleModal
                      ? 'bg-teal-600 text-white border-teal-500'
                      : isDarkMode ? 'border-slate-700 text-slate-400' : 'border-slate-200 text-slate-600'
                  }`}
                  title="Atom Colors & Radii"
                >
                  <Palette size={13} className={showElementStyleModal ? 'text-white' : 'text-teal-500'} />
                </button>
                <button
                  onClick={() => {
                    setShowBgColorPicker(v => !v);
                    setShowElementStyleModal(false);
                  }}
                  className={`w-7 h-7 rounded-lg border relative flex items-center justify-center shrink-0 transition-all ${
                    showBgColorPicker
                      ? 'bg-teal-600 text-white border-teal-500'
                      : isDarkMode ? 'border-slate-700 text-slate-400' : 'border-slate-200 text-slate-600'
                  }`}
                  title="Canvas Background Color"
                >
                  <PaintBucket size={13} className={showBgColorPicker ? 'text-white' : 'text-teal-500'} />
                </button>
                <button
                  onClick={handleResetView}
                  className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-all ${
                    isDarkMode ? 'border-slate-700 text-slate-400' : 'border-slate-200 text-slate-600'
                  }`}
                  title="Reset View"
                >
                  <RotateCcw size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3D VISUALIZATION CANVAS & OVERLAYS CONTAINER */}
      <div className="flex-1 w-full h-full relative min-h-0 min-w-0 overflow-hidden">
        {!structure && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0 text-slate-500">
            <p>Load a structure file (.cif, .xsf, .xyz, .vasp) to visualize</p>
          </div>
        )}

        {/* Top Left Floating Overlays Container (Elements Legend & Selected Atom) */}
        <div className={`absolute ${isCompactToolbar ? 'top-2.5 left-2.5' : 'top-4 left-4'} z-10 flex flex-col items-start gap-2 pointer-events-none`}>
          {structure && showLegend && uniqueElements.length > 0 && (
            <div className={`${isCompactToolbar ? 'p-2' : 'p-2.5'} rounded-lg border shadow-xl min-w-[96px] max-w-[240px] max-h-[130px] overflow-y-auto pointer-events-auto transition-all ${
              isDarkMode ? 'bg-slate-900/90 text-slate-100 border-slate-700/80 backdrop-blur-md' : 'bg-white/95 text-slate-800 border-slate-200/90 backdrop-blur-md'
            }`}>
              <h4 className={`text-[10px] font-bold uppercase mb-1 tracking-wider ${isDarkMode ? 'text-slate-400' : 'text-slate-500'}`}>Elements</h4>
              <div className="flex flex-wrap gap-2 max-w-full">
                {uniqueElements.map(sym => (
                  <div key={sym} className={`flex items-center gap-1.5 text-xs font-bold ${isDarkMode ? 'text-slate-100' : 'text-slate-900'}`}>
                    <div className="w-3 h-3 rounded-full shadow-inner ring-1 ring-black/10 flex-shrink-0" style={{ backgroundColor: getAtomColor(sym) }} />
                    <span className="font-mono">{sym}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {structure?.atoms && selectedAtomIndex !== null && structure.atoms[selectedAtomIndex] && (
            <div className={`p-3 rounded-xl border shadow-xl pointer-events-auto transition-all min-w-[195px] ${
              isDarkMode ? 'bg-slate-900/95 text-slate-100 border-slate-700/80 backdrop-blur-md' : 'bg-white/95 text-slate-800 border-slate-200/90 backdrop-blur-md'
            }`}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <h4 className={`text-[10px] font-extrabold uppercase tracking-wider ${isDarkMode ? 'text-teal-400' : 'text-teal-600'}`}>Selected Atom</h4>
                <button
                  onClick={() => setSelectedAtomIndex(null)}
                  className={`p-0.5 rounded ${isDarkMode ? 'text-slate-400 hover:text-slate-200' : 'text-slate-400 hover:text-slate-600'}`}
                  title="Deselect atom"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="font-mono text-sm">
                <div className="flex items-center gap-2 font-bold">
                  <span
                    className="w-3 h-3 rounded-full ring-1 ring-black/15 shrink-0"
                    style={{ backgroundColor: getAtomColor(structure.atoms[selectedAtomIndex].symbol) }}
                  />
                  <span>{structure.atoms[selectedAtomIndex].symbol}</span>
                  <span className="text-xs text-slate-400 font-normal">#{selectedAtomIndex + 1}</span>
                  {structure.atoms[selectedAtomIndex].if_pos?.[0] === 0 && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-500 font-bold uppercase">Fixed</span>
                  )}
                </div>
                <div className={`text-xs mt-1.5 space-y-0.5 ${isDarkMode ? 'text-slate-300' : 'text-slate-600'}`}>
                  <div>x: {structure.atoms[selectedAtomIndex].x.toFixed(5)} Å</div>
                  <div>y: {structure.atoms[selectedAtomIndex].y.toFixed(5)} Å</div>
                  <div>z: {structure.atoms[selectedAtomIndex].z.toFixed(5)} Å</div>
                </div>
              </div>
              <div className={`flex items-center gap-1.5 mt-2.5 pt-2 border-t ${isDarkMode ? 'border-slate-700/70' : 'border-slate-200'}`}>
                <button
                  onClick={() => {
                    const newAtoms = [...structure.atoms];
                    const atom = newAtoms[selectedAtomIndex];
                    const isFixed = atom.if_pos && atom.if_pos[0] === 0;
                    newAtoms[selectedAtomIndex] = { ...atom, if_pos: isFixed ? undefined : [0, 0, 0] };
                    onStructureChange({ ...structure, atoms: newAtoms });
                  }}
                  className={`flex-1 flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold border transition-colors ${
                    isDarkMode ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200' : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                  }`}
                  title="Fix or unfix atomic coordinates in relaxation"
                >
                  {structure.atoms[selectedAtomIndex].if_pos?.[0] === 0 ? <Unlock size={11} className="text-teal-500" /> : <Lock size={11} className="text-teal-500" />}
                  <span>{structure.atoms[selectedAtomIndex].if_pos?.[0] === 0 ? 'Unfix' : 'Fix'}</span>
                </button>
                <button
                  onClick={() => {
                    setAtomToReplaceIndex(selectedAtomIndex);
                    setShowPeriodicTable(true);
                  }}
                  className={`flex-1 flex items-center justify-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold border transition-colors ${
                    isDarkMode ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200' : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                  }`}
                  title="Replace element via Periodic Table"
                >
                  <RefreshCw size={11} className="text-emerald-500" />
                  <span>Replace</span>
                </button>
                <button
                  onClick={() => {
                    const newAtoms = structure.atoms.filter((_, i) => i !== selectedAtomIndex);
                    onStructureChange({ ...structure, atoms: newAtoms });
                    setSelectedAtomIndex(null);
                  }}
                  className={`flex items-center justify-center p-1 rounded-md text-[10px] font-bold border transition-colors ${
                    isDarkMode
                      ? 'border-rose-900/50 bg-rose-950/40 text-rose-400 hover:bg-rose-900/50'
                      : 'border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100'
                  }`}
                  title="Delete this atom"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          )}
        </div>

        {contextMenu && (
          <>
            <div className="fixed inset-0 z-40" onClick={closeMenu} onContextMenu={(e) => { e.preventDefault(); closeMenu(); }} />
            <div
              className="fixed z-50 bg-white border border-slate-200 rounded-lg shadow-xl p-1 min-w-[160px]"
              style={{ left: Math.min(contextMenu.x, window.innerWidth - 170), top: Math.min(contextMenu.y, window.innerHeight - 150) }}
            >
              <button onClick={handleToggleFix} className="w-full text-left flex items-center gap-2 px-2 py-1.5 text-xs text-slate-800 font-medium hover:bg-slate-100 rounded">
                {structure?.atoms?.[contextMenu.index]?.if_pos?.[0] === 0 ? <Unlock size={14} className="text-teal-600" /> : <Lock size={14} className="text-teal-600" />}
                <span>{structure?.atoms?.[contextMenu.index]?.if_pos?.[0] === 0 ? 'Unfix' : 'Fix Position'}</span>
              </button>
              <button onClick={handleReplace} className="w-full text-left flex items-center gap-2 px-2 py-1.5 text-xs text-slate-800 font-medium hover:bg-slate-100 rounded">
                <RefreshCw size={14} className="text-emerald-600" />
                <span>Replace</span>
              </button>
              <button onClick={handleDelete} className="w-full text-left flex items-center gap-2 px-2 py-1.5 text-xs text-red-600 font-medium hover:bg-red-50 rounded">
                <Trash2 size={14} />
                <span>Delete</span>
              </button>
            </div>
          </>
        )}

        {showElementStyleModal && (
          <ElementStyleModal
            onClose={() => setShowElementStyleModal(false)}
            uniqueElements={uniqueElements}
            atoms={structure?.atoms || []}
            customColors={customColors}
            customRadii={customRadii}
            getAtomColor={getAtomColor}
            onColorChange={handleColorChange}
            onRadiusChange={handleRadiusChange}
            onResetElement={handleResetElementStyle}
            onResetAll={handleResetAllElementStyles}
            isDarkMode={isDarkMode}
          />
        )}

        {showBgColorPicker && (
          <BgColorModal
            onClose={() => setShowBgColorPicker(false)}
            customBgColor={customBgColor}
            activeBgColor={activeBgColor}
            setCustomBgColor={setCustomBgColor}
            isDarkMode={isDarkMode}
          />
        )}

        {showPeriodicTable && (
          <PeriodicTableModal
            onClose={() => setShowPeriodicTable(false)}
            onSelect={handleElementSelect}
            currentSymbol={atomToReplaceIndex !== null && structure?.atoms?.[atomToReplaceIndex] ? structure.atoms[atomToReplaceIndex].symbol : undefined}
          />
        )}

        {showExportModal && (
          <PublicationExportModal
            onClose={() => setShowExportModal(false)}
            onExport={handleExecuteExport}
            formula={structure?.formula}
          />
        )}

        <CanvasErrorBoundary>
          <Canvas
            dpr={[1, 2]}
            onPointerMissed={handleBackgroundClick}
            gl={{ preserveDrawingBuffer: true, alpha: true, antialias: true, powerPreference: 'high-performance' }}
          >
            <SceneSetup onCreated={handleSceneCreated} />
            {isOrthographic ? (
              <OrthographicCamera ref={cameraRef} makeDefault position={[10, 10, 10]} zoom={40} />
            ) : (
              <PerspectiveCamera ref={cameraRef} makeDefault position={[10, 10, 10]} fov={50} />
            )}
            <OrbitControls ref={controlsRef} target={[fixedCenter[0], fixedCenter[1], fixedCenter[2]]} makeDefault enablePan={true} />
            <ambientLight intensity={0.5} />
            <hemisphereLight intensity={0.5} color="#ffffff" groundColor="#333333" />
            <directionalLight position={[15, 20, 15]} intensity={1.1} />
            <directionalLight position={[-15, -10, -15]} intensity={0.4} />
            <pointLight position={[0, 15, 10]} intensity={0.3} />
            {structure?.atoms && (
              <group>
                {structure.atoms.map((atom, i) => (
                  <AtomSphere
                    key={`${atom.symbol}-${i}`}
                    atom={atom}
                    index={i}
                    color={getAtomColor(atom.symbol)}
                    customRadiusScale={customRadii[atom.symbol] ?? 1.0}
                    viewMode={viewMode}
                    isSelected={i === selectedAtomIndex}
                    isFixed={!!(atom.if_pos && atom.if_pos[0] === 0)}
                    outlineColor={contrastColor}
                    detail={sphereDetail}
                    onClick={handleAtomClick}
                    onContextMenu={handleAtomContextMenu}
                  />
                ))}
                {bondGeometries.map((bond) => (
                  <Bond
                    key={bond.key}
                    start={bond.start}
                    end={bond.end}
                    startColor={getAtomColor(bond.startSym)}
                    endColor={getAtomColor(bond.endSym)}
                    radius={bond.radius}
                  />
                ))}
                {showLattice && structure.lattice && <LatticeBox lattice={structure.lattice} color={contrastColor} />}

                {showKPoints && kPoints.length > 0 && (
                  <group>
                    {kPoints.map((kp, i) => (
                      <mesh
                        key={`kp-${i}`}
                        position={[kp[0], kp[1], kp[2]]}
                        geometry={SHARED_KPOINT_GEO}
                        material={SHARED_KPOINT_MAT}
                        raycast={() => null}
                      />
                    ))}
                    {reciprocalLattice && <LatticeBox lattice={reciprocalLattice} color="#308695" />}
                  </group>
                )}
              </group>
            )}
            {showAxes && (
              <GizmoHelper alignment="bottom-right" margin={isCompactToolbar ? [52, 52] : [72, 72]}>
                <ArrowGizmo labelColor={contrastColor} labels={['a', 'b', 'c']} scale={isCompactToolbar ? 44 : 52} />
              </GizmoHelper>
            )}
          </Canvas>
        </CanvasErrorBoundary>
      </div>
    </div>
  );
};

export default React.memo(StructureViewer);
