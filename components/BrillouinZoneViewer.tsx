import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { CrystalStructure, QEParams, KPoint } from '../types';
import {
  computeBrillouinZone,
  buildQEKPointsFromPath,
  formatQEKPointsBlock,
  countTotalPathKPoints,
  BRAVAIS_PRESET_OPTIONS,
  ExtendedBravaisCode,
  BZHighSymPoint,
  BZFace,
  BZEdge,
} from '../utils/brillouinZone';
import {
  ArrowLeft,
  Hexagon,
  Compass,
  Sun,
  Moon,
  RotateCcw,
  Sparkles,
  Plus,
  Undo2,
  Trash2,
  Copy,
  Check,
  Send,
  Eye,
  EyeOff,
  SlidersHorizontal,
  X,
  Route,
  Info,
} from 'lucide-react';

interface BrillouinZoneViewerProps {
  structure: CrystalStructure | null;
  params: QEParams;
  onApplyBandPath: (kPoints: KPoint[], switchToBands: boolean, openInputPanel?: boolean) => void;
  onBackToCrystal: () => void;
}

const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Translucent Wigner-Seitz polyhedron faces + crisp wireframe edges
const BZPolyhedronMesh: React.FC<{
  faces: BZFace[];
  edges: BZEdge[];
  showFaces: boolean;
  isDarkMode: boolean;
}> = React.memo(({ faces, edges, showFaces, isDarkMode }) => {
  const { faceGeo, edgeGeo } = useMemo(() => {
    const triPositions: number[] = [];
    const triNormals: number[] = [];

    for (const f of faces) {
      if (f.vertices.length < 3) continue;
      const v0 = f.vertices[0];
      for (let i = 1; i < f.vertices.length - 1; i++) {
        const v1 = f.vertices[i];
        const v2 = f.vertices[i + 1];
        triPositions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
        triNormals.push(
          f.normal[0], f.normal[1], f.normal[2],
          f.normal[0], f.normal[1], f.normal[2],
          f.normal[0], f.normal[1], f.normal[2]
        );
      }
    }

    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute('position', new THREE.Float32BufferAttribute(triPositions, 3));
    fGeo.setAttribute('normal', new THREE.Float32BufferAttribute(triNormals, 3));

    const edgePositions: number[] = [];
    for (const e of edges) {
      edgePositions.push(e.start[0], e.start[1], e.start[2], e.end[0], e.end[1], e.end[2]);
    }
    const eGeo = new THREE.BufferGeometry();
    eGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));

    return { faceGeo: fGeo, edgeGeo: eGeo };
  }, [faces, edges]);

  useEffect(() => {
    return () => {
      faceGeo.dispose();
      edgeGeo.dispose();
    };
  }, [faceGeo, edgeGeo]);

  return (
    <group>
      {showFaces && (
        <mesh geometry={faceGeo} raycast={() => null}>
          <meshPhysicalMaterial
            color={isDarkMode ? '#14b8a6' : '#0d9488'}
            transparent
            opacity={isDarkMode ? 0.18 : 0.16}
            roughness={0.25}
            metalness={0.05}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      )}
      <lineSegments geometry={edgeGeo} raycast={() => null}>
        <lineBasicMaterial color={isDarkMode ? '#5eead4' : '#0f172a'} transparent opacity={isDarkMode ? 0.85 : 0.78} />
      </lineSegments>
    </group>
  );
});
BZPolyhedronMesh.displayName = 'BZPolyhedronMesh';

// Crisp floating label sprite for k-points and reciprocal vectors
const LabelSprite: React.FC<{
  position: [number, number, number];
  text: string;
  bgColor: string;
  textColor?: string;
  scale: number;
  onClick?: () => void;
}> = React.memo(({ position, text, bgColor, textColor = '#ffffff', scale, onClick }) => {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 128, 64);
      const pillW = Math.min(118, Math.max(58, text.length * 28 + 30));
      const pillH = 44;
      const x = (128 - pillW) / 2;
      const y = (64 - pillH) / 2;
      const r = 14;

      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + pillW - r, y);
      ctx.quadraticCurveTo(x + pillW, y, x + pillW, y + r);
      ctx.lineTo(x + pillW, y + pillH - r);
      ctx.quadraticCurveTo(x + pillW, y + pillH, x + pillW - r, y + pillH);
      ctx.lineTo(x + r, y + pillH);
      ctx.quadraticCurveTo(x, y + pillH, x, y + pillH - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();

      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.stroke();

      ctx.font = 'bold 28px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = textColor;
      ctx.fillText(text, 64, 34);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }, [text, bgColor, textColor]);

  useEffect(() => {
    return () => texture.dispose();
  }, [texture]);

  return (
    <sprite
      position={position}
      scale={[scale * 1.9, scale * 0.95, 1]}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick();
            }
          : undefined
      }
    >
      <spriteMaterial map={texture} transparent depthTest={false} toneMapped={false} />
    </sprite>
  );
});
LabelSprite.displayName = 'LabelSprite';

// 3D Vector Arrow (used for b1, b2, b3 reciprocal lattice axes)
const ReciprocalAxisArrow: React.FC<{
  vec: [number, number, number];
  color: string;
  label: string;
  radius: number;
  labelScale: number;
}> = React.memo(({ vec, color, label, radius, labelScale }) => {
  const { length, mid, tip, quat } = useMemo(() => {
    const v = new THREE.Vector3(vec[0], vec[1], vec[2]);
    const len = v.length();
    if (len < 1e-6) {
      return { length: 0, mid: [0, 0, 0] as [number, number, number], tip: [0, 0, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number] };
    }
    // Render axis at 0.58x reciprocal vector length so it emerges cleanly through the BZ face
    const scaled = v.clone().multiplyScalar(0.58);
    const sLen = scaled.length();
    const dir = scaled.clone().normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(UP_AXIS, dir);
    const m = scaled.clone().multiplyScalar(0.5);
    const t = scaled.clone().multiplyScalar(1.12);
    return {
      length: sLen,
      mid: [m.x, m.y, m.z] as [number, number, number],
      tip: [t.x, t.y, t.z] as [number, number, number],
      quat: [q.x, q.y, q.z, q.w] as [number, number, number, number],
    };
  }, [vec]);

  if (length < 1e-6) return null;

  const headLen = Math.min(length * 0.22, radius * 8);
  const shaftLen = Math.max(0.01, length - headLen);

  return (
    <group>
      <mesh position={mid} quaternion={quat} raycast={() => null}>
        <cylinderGeometry args={[radius, radius, shaftLen, 10]} />
        <meshStandardMaterial color={color} roughness={0.3} />
      </mesh>
      <mesh
        position={[
          (vec[0] * 0.58) * (1 - headLen / (2 * length)),
          (vec[1] * 0.58) * (1 - headLen / (2 * length)),
          (vec[2] * 0.58) * (1 - headLen / (2 * length)),
        ]}
        quaternion={quat}
        raycast={() => null}
      >
        <coneGeometry args={[radius * 2.6, headLen, 12]} />
        <meshStandardMaterial color={color} roughness={0.3} />
      </mesh>
      <LabelSprite position={tip} text={label} bgColor={color} scale={labelScale * 0.82} />
    </group>
  );
});
ReciprocalAxisArrow.displayName = 'ReciprocalAxisArrow';

// 3D Band Path Segment Tube with directional arrow
const BandPathSegment3D: React.FC<{
  start: [number, number, number];
  end: [number, number, number];
  radius: number;
  color: string;
}> = React.memo(({ start, end, radius, color }) => {
  const geom = useMemo(() => {
    const s = new THREE.Vector3(start[0], start[1], start[2]);
    const e = new THREE.Vector3(end[0], end[1], end[2]);
    const dist = s.distanceTo(e);
    if (dist < 1e-6) return null;
    const mid = s.clone().add(e).multiplyScalar(0.5);
    const dir = e.clone().sub(s).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(UP_AXIS, dir);
    return {
      dist,
      mid: [mid.x, mid.y, mid.z] as [number, number, number],
      quat: [quat.x, quat.y, quat.z, quat.w] as [number, number, number, number],
    };
  }, [start, end]);

  if (!geom) return null;

  return (
    <group>
      <mesh position={geom.mid} quaternion={geom.quat} raycast={() => null}>
        <cylinderGeometry args={[radius, radius, geom.dist, 12]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.25} roughness={0.2} />
      </mesh>
      <mesh position={geom.mid} quaternion={geom.quat} raycast={() => null}>
        <coneGeometry args={[radius * 2.3, radius * 5.2, 12]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.3} roughness={0.2} />
      </mesh>
    </group>
  );
});
BandPathSegment3D.displayName = 'BandPathSegment3D';

export const BrillouinZoneViewer: React.FC<BrillouinZoneViewerProps> = ({
  structure,
  params,
  onApplyBandPath,
  onBackToCrystal,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState<number>(960);

  const [overrideBravais, setOverrideBravais] = useState<ExtendedBravaisCode | null>(null);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);
  const [showFaces, setShowFaces] = useState<boolean>(true);
  const [showAxes, setShowAxes] = useState<boolean>(true);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showBuilderSidebar, setShowBuilderSidebar] = useState<boolean>(true);

  // Selected path state (segmented like SeeK-path: e.g. [['Γ','X','M','Γ','R','X'], ['M','R']])
  const [pathSegments, setPathSegments] = useState<string[][]>([]);
  const [pointsPerSegment, setPointsPerSegment] = useState<number>(20);
  const [switchToBands, setSwitchToBands] = useState<boolean>(true);
  const [hoveredPoint, setHoveredPoint] = useState<BZHighSymPoint | null>(null);
  const [copiedBlock, setCopiedBlock] = useState<boolean>(false);
  const [appliedToast, setAppliedToast] = useState<string | null>(null);
  const [showQEPreview, setShowQEPreview] = useState<boolean>(false);

  const controlsRef = useRef<any>(null);
  const cameraRef = useRef<any>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setPanelWidth(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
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

  const isCompact = panelWidth < 760;

  // Compute exact 3D First Brillouin Zone & SeeK-path catalog
  const bzData = useMemo(() => {
    return computeBrillouinZone(structure, params?.system?.ibrav, overrideBravais);
  }, [structure, params?.system?.ibrav, overrideBravais]);

  // Reset selected path to recommended SeeK-path whenever lattice / Bravais family changes
  const bzSignature = bzData
    ? `${bzData.bravaisCode}|${bzData.is2DSlab}|${bzData.reciprocalParams.bzVolume}`
    : '';

  useEffect(() => {
    if (bzData) {
      setPathSegments(bzData.recommendedPath.map((seg) => [...seg]));
    }
  }, [bzSignature]);

  // Compute BZ bounding radius for automatic camera & marker scaling
  const bzRadius = useMemo(() => {
    if (!bzData || bzData.vertices.length === 0) return 1.0;
    let maxR = 0.2;
    for (const v of bzData.vertices) {
      const r = Math.hypot(v[0], v[1], v[2]);
      if (r > maxR) maxR = r;
    }
    for (const pt of bzData.highSymPoints) {
      const r = Math.hypot(pt.cart[0], pt.cart[1], pt.cart[2]);
      if (r > maxR) maxR = r;
    }
    return maxR;
  }, [bzData]);

  const handleResetCamera = useCallback(() => {
    if (!cameraRef.current || !controlsRef.current) return;
    const dist = bzRadius * 2.85;
    cameraRef.current.position.set(dist * 0.72, dist * 0.56, dist * 0.8);
    controlsRef.current.target.set(0, 0, 0);
    cameraRef.current.lookAt(0, 0, 0);
    controlsRef.current.update();
  }, [bzRadius]);

  useEffect(() => {
    handleResetCamera();
  }, [bzRadius, handleResetCamera]);

  // Map high-symmetry labels to point objects
  const pointByLabel = useMemo(() => {
    const map = new Map<string, BZHighSymPoint>();
    bzData?.highSymPoints.forEach((p) => map.set(p.label, p));
    return map;
  }, [bzData]);

  // Set of labels currently used in path (for glowing highlight in 3D)
  const usedLabels = useMemo(() => {
    const s = new Set<string>();
    pathSegments.forEach((seg) => seg.forEach((lbl) => s.add(lbl)));
    return s;
  }, [pathSegments]);

  // 3D segment pairs to render as tubes
  const pathSegmentPairs = useMemo(() => {
    const pairs: { start: [number, number, number]; end: [number, number, number]; key: string }[] = [];
    pathSegments.forEach((seg, sIdx) => {
      for (let i = 0; i < seg.length - 1; i++) {
        const p1 = pointByLabel.get(seg[i]);
        const p2 = pointByLabel.get(seg[i + 1]);
        if (p1 && p2) {
          pairs.push({ start: p1.cart, end: p2.cart, key: `${sIdx}-${i}-${seg[i]}-${seg[i + 1]}` });
        }
      }
    });
    return pairs;
  }, [pathSegments, pointByLabel]);

  // QE K_POINTS crystal_b list & preview text
  const qeKPoints = useMemo(() => {
    if (!bzData) return [];
    return buildQEKPointsFromPath(pathSegments, bzData.highSymPoints, pointsPerSegment);
  }, [bzData, pathSegments, pointsPerSegment]);

  const qeKPointsText = useMemo(() => formatQEKPointsBlock(qeKPoints, 'crystal_b'), [qeKPoints]);
  const totalEvaluatedKPoints = useMemo(() => countTotalPathKPoints(qeKPoints), [qeKPoints]);

  // Path manipulation actions
  const handleAddPoint = useCallback((label: string) => {
    setPathSegments((prev) => {
      if (prev.length === 0) return [[label]];
      const copy = prev.map((seg) => [...seg]);
      const lastSeg = copy[copy.length - 1];
      if (lastSeg.length > 0 && lastSeg[lastSeg.length - 1] === label) {
        return prev; // prevent accidental duplicate consecutive identical point
      }
      lastSeg.push(label);
      return copy;
    });
  }, []);

  const handleAddBreak = useCallback(() => {
    setPathSegments((prev) => {
      if (prev.length === 0) return prev;
      const lastSeg = prev[prev.length - 1];
      if (lastSeg.length === 0) return prev;
      return [...prev.map((s) => [...s]), []];
    });
  }, []);

  const handleUndoPoint = useCallback(() => {
    setPathSegments((prev) => {
      if (prev.length === 0) return prev;
      const copy = prev.map((s) => [...s]);
      while (copy.length > 0 && copy[copy.length - 1].length === 0) {
        copy.pop();
      }
      if (copy.length === 0) return [];
      copy[copy.length - 1].pop();
      if (copy[copy.length - 1].length === 0 && copy.length > 1) {
        copy.pop();
      }
      return copy.filter((s, idx) => s.length > 0 || idx === copy.length - 1).filter((s) => s.length > 0);
    });
  }, []);

  const handleRemovePointAt = useCallback((segIdx: number, ptIdx: number) => {
    setPathSegments((prev) => {
      const copy = prev.map((s) => [...s]);
      if (!copy[segIdx]) return prev;
      copy[segIdx].splice(ptIdx, 1);
      return copy.filter((s) => s.length > 0);
    });
  }, []);

  const handleCopyKPoints = () => {
    if (!qeKPointsText) return;
    navigator.clipboard.writeText(qeKPointsText);
    setCopiedBlock(true);
    window.setTimeout(() => setCopiedBlock(false), 2000);
  };

  const handleApplyToQE = () => {
    if (qeKPoints.length === 0) return;
    onApplyBandPath(qeKPoints, switchToBands, true);
    setAppliedToast(
      `Applied ${qeKPoints.length} high-symmetry nodes (${totalEvaluatedKPoints} k-points) to QE Input!`
    );
    window.setTimeout(() => setAppliedToast(null), 4000);
  };

  if (!bzData) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-50 text-slate-600 p-6 gap-3">
        <Hexagon size={32} className="text-teal-500" />
        <p className="text-sm font-bold">No crystal lattice loaded</p>
        <button
          onClick={onBackToCrystal}
          className="px-3 py-1.5 bg-teal-600 text-white rounded-lg text-xs font-bold cursor-pointer"
        >
          Return to 3D Structure Viewer
        </button>
      </div>
    );
  }

  const sphereR = Math.max(0.028, bzRadius * 0.048);
  const tubeR = Math.max(0.012, bzRadius * 0.019);
  const labelScale = Math.max(0.14, bzRadius * 0.22);

  return (
    <div
      ref={containerRef}
      className={`w-full h-full flex flex-col relative overflow-hidden ${
        isDarkMode ? 'bg-slate-950 text-slate-100' : 'bg-slate-50 text-slate-800'
      }`}
    >
      {/* Top Toolbar */}
      <div
        className={`flex-none z-20 border-b px-2.5 sm:px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 select-none ${
          isDarkMode ? 'bg-slate-900/95 border-slate-800 text-slate-100' : 'bg-white/95 border-slate-200 text-slate-800'
        }`}
      >
        {/* Left: Back to Crystal 3D + BZ Badge */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            onClick={onBackToCrystal}
            className="h-7 sm:h-8 px-2.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors shrink-0 cursor-pointer"
            title="Switch back to real-space 3D crystal structure"
          >
            <ArrowLeft size={13} />
            <span>Crystal 3D</span>
          </button>

          <div className="flex items-center gap-1.5 min-w-0">
            <Hexagon size={15} className="text-teal-500 shrink-0" />
            <span className="font-extrabold text-xs truncate">Brillouin Zone</span>
            <span
              className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0 ${
                isDarkMode
                  ? 'bg-teal-950/70 text-teal-300 border-teal-800'
                  : 'bg-teal-50 text-teal-700 border-teal-200'
              }`}
            >
              {bzData.bravaisCode}
            </span>
          </div>
        </div>

        {/* Right: Bravais Override + Display Toggles */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={overrideBravais || 'auto'}
            onChange={(e) =>
              setOverrideBravais(e.target.value === 'auto' ? null : (e.target.value as ExtendedBravaisCode))
            }
            className={`h-7 sm:h-8 px-2 rounded-lg border text-[11px] font-semibold focus:outline-none cursor-pointer max-w-[175px] ${
              isDarkMode
                ? 'bg-slate-800 border-slate-700 text-slate-100'
                : 'bg-slate-100 border-slate-200 text-slate-800'
            }`}
            title="Select Loaded Crystal BZ (Auto) or inspect a standard Bravais lattice BZ"
          >
            <option value="auto">
              Auto ({bzData.bravaisCode}: {structure?.formula || 'Loaded'})
            </option>
            {BRAVAIS_PRESET_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.code} — {opt.name}
              </option>
            ))}
          </select>

          <div
            className={`h-7 sm:h-8 flex items-center p-0.5 rounded-lg border ${
              isDarkMode ? 'bg-slate-800 border-slate-700' : 'bg-slate-100 border-slate-200'
            }`}
          >
            <button
              onClick={() => setShowFaces((v) => !v)}
              className={`w-7 h-6 sm:h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                showFaces ? 'bg-teal-600/20 text-teal-500' : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Toggle translucent BZ faces"
            >
              <Hexagon size={13} />
            </button>
            <button
              onClick={() => setShowAxes((v) => !v)}
              className={`w-7 h-6 sm:h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                showAxes ? 'bg-teal-600/20 text-teal-500' : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Toggle reciprocal lattice vectors (b1, b2, b3)"
            >
              <Compass size={13} />
            </button>
            <button
              onClick={() => setShowLabels((v) => !v)}
              className={`w-7 h-6 sm:h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                showLabels ? 'bg-teal-600/20 text-teal-500' : 'text-slate-400 hover:text-slate-600'
              }`}
              title="Toggle high-symmetry k-point labels"
            >
              {showLabels ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
          </div>

          <button
            onClick={() => setIsDarkMode((v) => !v)}
            className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg border flex items-center justify-center cursor-pointer ${
              isDarkMode
                ? 'border-slate-700 text-slate-300 hover:bg-slate-800'
                : 'border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
            title="Toggle Dark / Light BZ Canvas"
          >
            {isDarkMode ? <Moon size={13} /> : <Sun size={13} />}
          </button>

          <button
            onClick={handleResetCamera}
            className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg border flex items-center justify-center cursor-pointer ${
              isDarkMode
                ? 'border-slate-700 text-slate-300 hover:bg-slate-800'
                : 'border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
            title="Reset BZ Camera"
          >
            <RotateCcw size={13} />
          </button>

          <button
            onClick={() => setShowBuilderSidebar((v) => !v)}
            className={`h-7 sm:h-8 px-2.5 rounded-lg border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer ${
              showBuilderSidebar
                ? 'bg-teal-50 border-teal-400 text-teal-800'
                : isDarkMode
                ? 'border-slate-700 text-slate-300 hover:bg-slate-800'
                : 'border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
            title="Toggle SeeK-path Band Path Builder"
          >
            <SlidersHorizontal size={12} className="text-teal-600" />
            <span>Path Builder</span>
          </button>
        </div>
      </div>

      {/* Main Split Area: 3D Brillouin Zone Canvas + SeeK-path Side Builder */}
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {/* 3D Interactive Brillouin Zone Canvas */}
        <div
          className="flex-1 relative min-w-0 h-full"
          style={{ backgroundColor: isDarkMode ? '#090d16' : '#f8fafc' }}
        >
          {/* Floating Interactive Hint & Hovered k-Point Readout */}
          <div className="absolute top-3 left-3 z-10 pointer-events-none flex flex-col gap-2 max-w-[260px]">
            <div
              className={`px-2.5 py-2 rounded-xl border shadow-md backdrop-blur-md text-[11px] ${
                isDarkMode
                  ? 'bg-slate-900/90 border-slate-700 text-slate-200'
                  : 'bg-white/90 border-slate-200 text-slate-700'
              }`}
            >
              <div className="font-extrabold text-[10px] uppercase tracking-wider text-teal-600 flex items-center gap-1">
                <Info size={11} />
                <span>{bzData.bravaisLabel}</span>
              </div>
              <div className="text-[10px] font-mono mt-1 opacity-80">
                {bzData.faces.length} faces · {bzData.edges.length} edges · V<sub>BZ</sub> ={' '}
                {bzData.reciprocalParams.bzVolume} Å⁻³
              </div>
              <div className="text-[10px] mt-1 opacity-70">
                Click any k-point sphere in 3D to add it to your band path.
              </div>
            </div>

            {hoveredPoint && (
              <div
                className={`px-2.5 py-2 rounded-xl border shadow-lg backdrop-blur-md text-[11px] font-mono ${
                  isDarkMode
                    ? 'bg-slate-900/95 border-teal-500/60 text-slate-100'
                    : 'bg-white/95 border-teal-400 text-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-sans">
                  <span className="font-extrabold text-sm text-teal-600">{hoveredPoint.label}</span>
                  <span className="text-[10px] text-slate-400">{hoveredPoint.description}</span>
                </div>
                <div className="text-[10px] mt-1">
                  frac: ({hoveredPoint.frac[0].toFixed(3)}, {hoveredPoint.frac[1].toFixed(3)},{' '}
                  {hoveredPoint.frac[2].toFixed(3)})
                </div>
                <div className="text-[10px] text-slate-500">
                  cart: ({hoveredPoint.cart[0].toFixed(3)}, {hoveredPoint.cart[1].toFixed(3)},{' '}
                  {hoveredPoint.cart[2].toFixed(3)}) Å⁻¹
                </div>
              </div>
            )}
          </div>

          <Canvas
            dpr={[1, 2]}
            gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
          >
            <PerspectiveCamera
              ref={cameraRef}
              makeDefault
              position={[bzRadius * 2.1, bzRadius * 1.6, bzRadius * 2.3]}
              fov={42}
              near={0.01}
              far={bzRadius * 60}
            />
            <OrbitControls ref={controlsRef} makeDefault enablePan={true} />
            <ambientLight intensity={0.65} />
            <hemisphereLight intensity={0.5} color="#ffffff" groundColor="#334155" />
            <directionalLight position={[10, 14, 10]} intensity={1.0} />
            <directionalLight position={[-10, -8, -10]} intensity={0.4} />

            {/* Exact 3D Wigner-Seitz Polyhedron */}
            <BZPolyhedronMesh
              faces={bzData.faces}
              edges={bzData.edges}
              showFaces={showFaces}
              isDarkMode={isDarkMode}
            />

            {/* Reciprocal Lattice Vectors b1, b2, b3 */}
            {showAxes && (
              <group>
                <ReciprocalAxisArrow
                  vec={bzData.reciprocalLattice[0] as [number, number, number]}
                  color="#ef4444"
                  label="b₁"
                  radius={tubeR * 0.55}
                  labelScale={labelScale}
                />
                <ReciprocalAxisArrow
                  vec={bzData.reciprocalLattice[1] as [number, number, number]}
                  color="#10b981"
                  label="b₂"
                  radius={tubeR * 0.55}
                  labelScale={labelScale}
                />
                <ReciprocalAxisArrow
                  vec={bzData.reciprocalLattice[2] as [number, number, number]}
                  color="#3b82f6"
                  label="b₃"
                  radius={tubeR * 0.55}
                  labelScale={labelScale}
                />
              </group>
            )}

            {/* Selected Band Path Tubes */}
            {pathSegmentPairs.map((seg) => (
              <BandPathSegment3D
                key={seg.key}
                start={seg.start}
                end={seg.end}
                radius={tubeR}
                color="#e11d48"
              />
            ))}

            {/* Interactive High-Symmetry k-Point Nodes */}
            {bzData.highSymPoints.map((pt) => {
              const isInPath = usedLabels.has(pt.label);
              const isHovered = hoveredPoint?.label === pt.label;
              const nodeColor = isHovered ? '#f97316' : isInPath ? '#e11d48' : '#0284c7';
              const r = isHovered ? sphereR * 1.35 : isInPath ? sphereR * 1.15 : sphereR * 0.92;
              const labelPos: [number, number, number] = [
                pt.cart[0] * 1.13 + (pt.label === 'Γ' ? 0 : 0),
                pt.cart[1] * 1.13 + sphereR * 2.1,
                pt.cart[2] * 1.13,
              ];

              return (
                <group key={pt.label}>
                  <mesh
                    position={pt.cart}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAddPoint(pt.label);
                    }}
                    onPointerOver={(e) => {
                      e.stopPropagation();
                      setHoveredPoint(pt);
                      document.body.style.cursor = 'pointer';
                    }}
                    onPointerOut={() => {
                      setHoveredPoint(null);
                      document.body.style.cursor = 'auto';
                    }}
                  >
                    <sphereGeometry args={[r, 20, 20]} />
                    <meshStandardMaterial
                      color={nodeColor}
                      emissive={nodeColor}
                      emissiveIntensity={isHovered ? 0.55 : isInPath ? 0.25 : 0.1}
                      roughness={0.2}
                    />
                  </mesh>

                  {showLabels && (
                    <LabelSprite
                      position={labelPos}
                      text={pt.label}
                      bgColor={isInPath ? '#be123c' : '#0f172a'}
                      scale={labelScale}
                      onClick={() => handleAddPoint(pt.label)}
                    />
                  )}
                </group>
              );
            })}
          </Canvas>
        </div>

        {/* SeeK-path Interactive Band Path Builder Panel */}
        {showBuilderSidebar && (
          <div
            className={`${
              isCompact
                ? 'absolute right-2 top-2 bottom-2 z-30 w-[calc(100%-1rem)] max-w-[330px] rounded-2xl shadow-2xl border'
                : 'w-80 lg:w-[340px] flex-shrink-0 border-l h-full'
            } flex flex-col overflow-hidden ${
              isDarkMode
                ? 'bg-slate-900 border-slate-800 text-slate-100'
                : 'bg-white border-slate-200 text-slate-800'
            }`}
          >
            {/* Sidebar Header */}
            <div
              className={`px-3 py-2.5 border-b flex items-center justify-between shrink-0 ${
                isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex items-center gap-2">
                <Route size={15} className="text-teal-500" />
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider leading-tight">
                    SeeK-path Band Builder
                  </h3>
                  <p className="text-[10px] text-slate-500">
                    Select k-points &amp; apply to QE bands
                  </p>
                </div>
              </div>
              {isCompact && (
                <button
                  onClick={() => setShowBuilderSidebar(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
                >
                  <X size={15} />
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-3 text-xs">
              {/* Reciprocal Lattice Summary */}
              <div
                className={`p-2.5 rounded-xl border space-y-1.5 ${
                  isDarkMode ? 'bg-slate-800/60 border-slate-700' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    Reciprocal Cell
                  </span>
                  <span className="font-mono text-[10px] font-bold text-teal-600">
                    {bzData.pearsonSymbol} ({bzData.bravaisCode})
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
                  <div>b₁ = {bzData.reciprocalParams.b1.toFixed(3)}</div>
                  <div>b₂ = {bzData.reciprocalParams.b2.toFixed(3)}</div>
                  <div>b₃ = {bzData.reciprocalParams.b3.toFixed(3)}</div>
                  <div className="text-slate-400">α* = {bzData.reciprocalParams.alphaStar.toFixed(1)}°</div>
                  <div className="text-slate-400">β* = {bzData.reciprocalParams.betaStar.toFixed(1)}°</div>
                  <div className="text-slate-400">γ* = {bzData.reciprocalParams.gammaStar.toFixed(1)}°</div>
                </div>
              </div>

              {/* Quick Suggested Path Presets */}
              <div className="space-y-1.5">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                  Recommended Paths
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => setPathSegments(bzData.recommendedPath.map((s) => [...s]))}
                    className="py-1.5 px-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <Sparkles size={12} />
                    <span>SeeK-path</span>
                  </button>
                  <button
                    onClick={() => setPathSegments(bzData.compactPath.map((s) => [...s]))}
                    className={`py-1.5 px-2 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer ${
                      isDarkMode
                        ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                        : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                    }`}
                  >
                    Compact Path
                  </button>
                </div>
              </div>

              {/* High-Symmetry k-Points Click Palette */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    High-Symmetry Points (Click to Add)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {bzData.highSymPoints.map((pt) => {
                    const active = usedLabels.has(pt.label);
                    return (
                      <button
                        key={pt.label}
                        onClick={() => handleAddPoint(pt.label)}
                        onMouseEnter={() => setHoveredPoint(pt)}
                        onMouseLeave={() => setHoveredPoint(null)}
                        className={`px-2.5 py-1 rounded-lg font-mono text-xs font-bold border transition-all cursor-pointer ${
                          active
                            ? 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100'
                            : isDarkMode
                            ? 'bg-slate-800 text-slate-200 border-slate-700 hover:border-teal-500'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-teal-500 hover:bg-teal-50'
                        }`}
                        title={`${pt.label}: (${pt.frac.map((v) => v.toFixed(3)).join(', ')}) — ${pt.description}`}
                      >
                        {pt.label}
                      </button>
                    );
                  })}
                </div>

                {/* Path Builder Controls: Jump (|), Undo, Clear */}
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    onClick={handleAddBreak}
                    className={`flex-1 py-1 px-2 rounded-lg border text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer ${
                      isDarkMode
                        ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                        : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                    }`}
                    title="Start a disconnected k-path segment (adds jump | with weight 1)"
                  >
                    <Plus size={11} />
                    <span>Jump (|)</span>
                  </button>
                  <button
                    onClick={handleUndoPoint}
                    disabled={pathSegments.length === 0}
                    className={`py-1 px-2 rounded-lg border text-[10px] font-bold flex items-center gap-1 disabled:opacity-40 cursor-pointer ${
                      isDarkMode
                        ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                        : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                    }`}
                    title="Undo last added point"
                  >
                    <Undo2 size={11} />
                    <span>Undo</span>
                  </button>
                  <button
                    onClick={() => setPathSegments([])}
                    disabled={pathSegments.length === 0}
                    className="py-1 px-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-600 text-[10px] font-bold flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                    title="Clear entire path"
                  >
                    <Trash2 size={11} />
                    <span>Clear</span>
                  </button>
                </div>
              </div>

              {/* Active Band Path Sequence Chain */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    Selected Band Path
                  </span>
                  <span className="text-[10px] font-mono text-teal-600 font-bold">
                    {totalEvaluatedKPoints} k-pts
                  </span>
                </div>

                <div
                  className={`p-2 rounded-xl border min-h-[48px] flex flex-wrap items-center gap-1 ${
                    isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  {pathSegments.length === 0 || pathSegments.every((s) => s.length === 0) ? (
                    <span className="text-[11px] text-slate-400 italic">
                      Click k-points in 3D or above to build a path...
                    </span>
                  ) : (
                    pathSegments.map((seg, sIdx) => (
                      <React.Fragment key={`seg-${sIdx}`}>
                        {sIdx > 0 && (
                          <span className="px-1 font-mono font-extrabold text-amber-500 text-xs" title="Path discontinuity (jump)">
                            |
                          </span>
                        )}
                        {seg.map((lbl, pIdx) => (
                          <React.Fragment key={`node-${sIdx}-${pIdx}`}>
                            {pIdx > 0 && <span className="text-slate-400 text-[10px]">→</span>}
                            <button
                              onClick={() => handleRemovePointAt(sIdx, pIdx)}
                              className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-mono text-[11px] font-bold transition-colors cursor-pointer"
                              title="Click to remove this point from path"
                            >
                              {lbl}
                            </button>
                          </React.Fragment>
                        ))}
                      </React.Fragment>
                    ))
                  )}
                </div>
              </div>

              {/* Points Per Segment Density Slider */}
              <div
                className={`p-2.5 rounded-xl border space-y-2 ${
                  isDarkMode ? 'bg-slate-800/60 border-slate-700' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold">Points per segment</span>
                  <span className="font-mono font-bold text-teal-600">{pointsPerSegment}</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={80}
                  step={5}
                  value={pointsPerSegment}
                  onChange={(e) => setPointsPerSegment(Number(e.target.value))}
                  className="w-full h-1.5 bg-slate-300 rounded-lg appearance-none cursor-pointer accent-teal-600"
                />

                <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={switchToBands}
                    onChange={(e) => setSwitchToBands(e.target.checked)}
                    className="rounded accent-teal-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-semibold">
                    Set QE calculation to <code className="font-mono text-teal-600">'bands'</code>
                  </span>
                </label>
              </div>

              {/* Coordinates Table & QE Preview Toggle */}
              {qeKPoints.length > 0 && (
                <div className="space-y-1.5">
                  <button
                    onClick={() => setShowQEPreview((v) => !v)}
                    className="text-[10px] font-bold text-teal-600 hover:underline cursor-pointer"
                  >
                    {showQEPreview ? 'Hide K_POINTS crystal_b preview' : 'Show K_POINTS crystal_b preview'}
                  </button>
                  {showQEPreview && (
                    <pre className="p-2.5 rounded-xl bg-slate-900 text-teal-300 font-mono text-[10px] overflow-x-auto custom-scrollbar leading-relaxed border border-slate-800">
                      {qeKPointsText}
                    </pre>
                  )}
                </div>
              )}

              {/* Applied confirmation toast */}
              {appliedToast && (
                <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold flex items-center gap-1.5">
                  <Check size={13} className="text-emerald-600 shrink-0" />
                  <span>{appliedToast}</span>
                </div>
              )}
            </div>

            {/* Footer Apply & Copy Buttons */}
            <div
              className={`p-3 border-t flex items-center gap-2 shrink-0 ${
                isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-slate-50 border-slate-200'
              }`}
            >
              <button
                onClick={handleCopyKPoints}
                disabled={qeKPoints.length === 0}
                className={`h-9 px-3 rounded-xl border text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer ${
                  isDarkMode
                    ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                    : 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
                }`}
                title="Copy Quantum ESPRESSO K_POINTS crystal_b card"
              >
                {copiedBlock ? <Check size={13} className="text-teal-500" /> : <Copy size={13} />}
                <span>{copiedBlock ? 'Copied' : 'Copy'}</span>
              </button>

              <button
                onClick={handleApplyToQE}
                disabled={qeKPoints.length === 0}
                className="flex-1 h-9 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <Send size={13} />
                <span>Apply Path to QE Input</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default React.memo(BrillouinZoneViewer);
