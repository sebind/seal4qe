import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  FolderOpen,
  FileUp,
  RefreshCw,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Radio,
  CheckCircle2,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  Atom,
  CalculationResult,
  CrystalStructure,
  QEParams,
} from '../types';
import { ParsedQELogData } from '../utils/qeParser';
import { LocalOutFileEntry } from '../utils/nativeFileSystem';
import { FolderPermissionState } from '../hooks/useProjectWorkspace';

interface ResultsDashboardProps {
  structure: CrystalStructure | null;
  params: QEParams;
  onParamsChange: (updater: (prev: QEParams) => QEParams) => void;
  calculationResult: CalculationResult | null;
  onCalculationComplete: (result: CalculationResult) => void;
  onTrajectoryFramePreview?: (previewStructure: CrystalStructure | null) => void;
  onApplyStructureToEditor?: (newStructure: CrystalStructure) => void;
  workDir: string;
  mpiCores: number;
  ompThreads: number;
  // Centralized project folder & live watcher props
  activeFolderLabel: string | null;
  permissionState: FolderPermissionState;
  isLiveWatching: boolean;
  onToggleLiveWatching: () => void;
  isScanning: boolean;
  lastSyncedAt: number | null;
  folderFiles: LocalOutFileEntry[];
  parsedMap: Map<string, ParsedQELogData>;
  selectedFilePath: string;
  onSelectFilePath: (path: string) => void;
  onOpenProjectFolder: () => Promise<boolean>;
  onReconnectFolder: () => Promise<boolean>;
  onRefreshFolder: () => void;
  onFallbackFolderFiles: (files: FileList) => void;
  onManualOutFiles: (entries: LocalOutFileEntry[]) => void;
}

type GraphToggleMode = 'scf' | 'relax' | 'trj' | 'band' | 'dos';

function getStructureSignature(s: CrystalStructure | null): string {
  if (!s || !s.atoms?.length) return '';
  const lat = (s.lattice || []).map((r) => r.map((v) => v.toFixed(4)).join(',')).join(';');
  const first = s.atoms[0];
  const last = s.atoms[s.atoms.length - 1];
  return `${s.formula}|${s.atoms.length}|${lat}|${first.symbol}:${first.x.toFixed(4)},${first.y.toFixed(4)},${first.z.toFixed(4)}|${last.symbol}:${last.x.toFixed(4)},${last.y.toFixed(4)},${last.z.toFixed(4)}`;
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const ResultsDashboard: React.FC<ResultsDashboardProps> = ({
  onParamsChange,
  onCalculationComplete,
  onTrajectoryFramePreview,
  onApplyStructureToEditor,
  workDir,
  mpiCores,
  ompThreads,
  activeFolderLabel,
  permissionState,
  isLiveWatching,
  onToggleLiveWatching,
  isScanning,
  lastSyncedAt,
  folderFiles,
  parsedMap,
  selectedFilePath,
  onSelectFilePath,
  onOpenProjectFolder,
  onReconnectFolder,
  onRefreshFolder,
  onFallbackFolderFiles,
  onManualOutFiles,
}) => {
  const [activeToggle, setActiveToggle] = useState<GraphToggleMode | null>('scf');
  const [hoveredPoint, setHoveredPoint] = useState<{ label: string; value: string } | null>(null);
  const [currentFrameIndex, setCurrentFrameIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [showStepTable, setShowStepTable] = useState<boolean>(true);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSyncedFilePathRef = useRef<string>('');
  const prevTotalFramesRef = useRef<number>(0);
  const lastAppliedSigRef = useRef<string>('');
  const lastEmittedResultSigRef = useRef<string>('');

  const handleSelectLocalFolderClick = async () => {
    const handled = await onOpenProjectFolder();
    if (!handled) {
      folderInputRef.current?.click();
    }
  };

  const handleFolderInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      onFallbackFolderFiles(fileList);
    }
    e.target.value = '';
  };

  const handleOutFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    try {
      const newEntries: LocalOutFileEntry[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        const content = await file.text();
        newEntries.push({
          name: file.name,
          path: file.name,
          content,
          lastModified: file.lastModified || Date.now(),
          size: file.size || content.length,
        });
      }
      onManualOutFiles(newEntries);
    } catch (err) {
      console.error('Error loading .out file:', err);
    } finally {
      e.target.value = '';
    }
  };

  const activeFileEntry = useMemo(() => {
    return folderFiles.find((f) => f.path === selectedFilePath) || folderFiles[0] || null;
  }, [folderFiles, selectedFilePath]);

  const activeParsed = useMemo<ParsedQELogData | null>(() => {
    if (!activeFileEntry) return null;
    return parsedMap.get(activeFileEntry.path) || null;
  }, [activeFileEntry, parsedMap]);

  // Identify band and dos files in the project folder
  const bandFileEntry = useMemo(() => {
    if (
      activeFileEntry &&
      (activeFileEntry.name.toLowerCase().startsWith('band') ||
        activeFileEntry.name.toLowerCase().endsWith('.gnu') ||
        activeFileEntry.name.toLowerCase().endsWith('.bands'))
    ) {
      return activeFileEntry;
    }
    return (
      folderFiles.find((f) => {
        const l = f.name.toLowerCase();
        return (l.startsWith('band') && l.endsWith('.out')) || l.endsWith('.gnu') || l.endsWith('.bands');
      }) || null
    );
  }, [folderFiles, activeFileEntry]);

  const dosFileEntry = useMemo(() => {
    if (
      activeFileEntry &&
      (activeFileEntry.name.toLowerCase().startsWith('dos') || activeFileEntry.name.toLowerCase().endsWith('.dos'))
    ) {
      return activeFileEntry;
    }
    return (
      folderFiles.find((f) => {
        const l = f.name.toLowerCase();
        return (l.startsWith('dos') && l.endsWith('.out')) || l.endsWith('.dos');
      }) || null
    );
  }, [folderFiles, activeFileEntry]);

  const bandParsed = useMemo<ParsedQELogData | null>(() => {
    if (!bandFileEntry) return null;
    return parsedMap.get(bandFileEntry.path) || null;
  }, [bandFileEntry, parsedMap]);

  const dosParsed = useMemo<ParsedQELogData | null>(() => {
    if (!dosFileEntry) return null;
    return parsedMap.get(dosFileEntry.path) || null;
  }, [dosFileEntry, parsedMap]);

  // Notify parent when active file updates (deduplicated so live polling does not spam state)
  useEffect(() => {
    if (!activeParsed || !activeFileEntry) return;

    const resultSig = `${activeFileEntry.path}|${activeFileEntry.lastModified}|${activeFileEntry.size}|${activeParsed.allScfSteps.length}|${activeParsed.ionicSteps.length}|${activeParsed.totalEnergyRy}`;
    if (resultSig === lastEmittedResultSigRef.current) return;
    lastEmittedResultSigRef.current = resultSig;

    if (activeParsed.extractedParams) {
      const ep = activeParsed.extractedParams;
      if (
        ep.ecutwfc !== undefined ||
        ep.ecutrho !== undefined ||
        ep.conv_thr !== undefined ||
        ep.mixing_beta !== undefined
      ) {
        onParamsChange((prev) => ({
          ...prev,
          system: {
            ...prev.system,
            ...(ep.ecutwfc !== undefined ? { ecutwfc: ep.ecutwfc } : {}),
            ...(ep.ecutrho !== undefined ? { ecutrho: ep.ecutrho } : {}),
          },
          electrons: {
            ...prev.electrons,
            ...(ep.conv_thr !== undefined ? { conv_thr: ep.conv_thr } : {}),
            ...(ep.mixing_beta !== undefined ? { mixing_beta: ep.mixing_beta } : {}),
          },
        }));
      }
    }

    if (
      activeParsed.allScfSteps.length === 0 &&
      activeParsed.ionicSteps.length === 0 &&
      !activeParsed.bandStructure &&
      activeParsed.dosData.length === 0 &&
      !activeParsed.extractedStructure
    ) {
      return;
    }

    onCalculationComplete({
      calculationType: activeParsed.calculationType,
      converged: activeParsed.converged,
      totalEnergyRy: activeParsed.totalEnergyRy,
      totalEnergyEV: activeParsed.totalEnergyEV,
      fermiEnergyEV: activeParsed.fermiEnergyEV,
      bandGapEV: activeParsed.bandGapEV,
      isMetallic: activeParsed.isMetallic,
      maxForceRyBohr: activeParsed.maxForceRyBohr,
      stressKbar: activeParsed.stressKbar,
      iterations: activeParsed.allScfSteps.length,
      scfSteps: activeParsed.allScfSteps,
      ionicSteps: activeParsed.ionicSteps,
      tprnfor: activeParsed.hasForcesInLog,
      tstress: activeParsed.hasStressInLog,
      wallTimeSec: activeParsed.wallTimeSec,
      cpuTimeSec: activeParsed.cpuTimeSec,
      outputLog: activeFileEntry.content,
      timestamp: activeFileEntry.name,
      formula: activeParsed.formula,
      nat: activeParsed.nat,
      mpiCores,
      ompThreads,
      workDir,
    });
  }, [activeFileEntry, activeParsed, mpiCores, ompThreads, workDir, onParamsChange, onCalculationComplete]);

  // Resolve SCF and Relax data
  const scfSteps = useMemo(() => {
    if (activeParsed && activeParsed.allScfSteps.length > 0) return activeParsed.allScfSteps;
    for (const [path, p] of parsedMap.entries()) {
      const lower = path.split('/').pop()?.toLowerCase() || '';
      if (!lower.startsWith('band') && !lower.startsWith('dos') && p.allScfSteps.length > 0) {
        return p.allScfSteps;
      }
    }
    return [];
  }, [activeParsed, parsedMap]);

  const relaxSteps = useMemo(() => {
    if (activeParsed && activeParsed.ionicSteps.length > 0) return activeParsed.ionicSteps;
    for (const [path, p] of parsedMap.entries()) {
      const lower = path.split('/').pop()?.toLowerCase() || '';
      if (!lower.startsWith('band') && !lower.startsWith('dos') && p.ionicSteps.length > 1) {
        return p.ionicSteps;
      }
    }
    for (const [path, p] of parsedMap.entries()) {
      const lower = path.split('/').pop()?.toLowerCase() || '';
      if (!lower.startsWith('band') && !lower.startsWith('dos') && p.ionicSteps.length > 0) {
        return p.ionicSteps;
      }
    }
    return [];
  }, [activeParsed, parsedMap]);

  const bandStructure = useMemo(() => bandParsed?.bandStructure || null, [bandParsed]);
  const dosData = useMemo(() => dosParsed?.dosData || [], [dosParsed]);

  // Auto-follow latest frame when a new .out file is selected OR new live optimization steps stream in
  const totalFrames = relaxSteps.length;
  useEffect(() => {
    const currentPath = activeFileEntry?.path || '';
    if (currentPath !== lastSyncedFilePathRef.current) {
      lastSyncedFilePathRef.current = currentPath;
      prevTotalFramesRef.current = totalFrames;
      setCurrentFrameIndex(Math.max(0, totalFrames - 1));
    } else if (totalFrames > prevTotalFramesRef.current) {
      // New optimization steps arrived live! Auto-follow if user was on previous latest frame
      setCurrentFrameIndex((prev) =>
        prev >= Math.max(0, prevTotalFramesRef.current - 1) ? totalFrames - 1 : prev
      );
      prevTotalFramesRef.current = totalFrames;
    } else if (currentFrameIndex >= totalFrames) {
      setCurrentFrameIndex(Math.max(0, totalFrames - 1));
      prevTotalFramesRef.current = totalFrames;
    }
  }, [activeFileEntry?.path, totalFrames, currentFrameIndex]);

  // Trajectory movie playback interval
  useEffect(() => {
    if (!isPlaying || (activeToggle !== 'trj' && activeToggle !== 'relax') || totalFrames <= 1) return;
    const timer = window.setInterval(() => {
      setCurrentFrameIndex((prev) => (prev + 1) % totalFrames);
    }, 550);
    return () => window.clearInterval(timer);
  }, [isPlaying, activeToggle, totalFrames]);

  const fallbackFolderStructure = useMemo<CrystalStructure | null>(() => {
    if (activeParsed?.extractedStructure) return activeParsed.extractedStructure;
    for (const p of parsedMap.values()) {
      if (p.extractedStructure) return p.extractedStructure;
    }
    return null;
  }, [activeParsed, parsedMap]);

  // Sync 3D viewer structure ONLY when geometry signature actually changes (prevents poll loop churn)
  useEffect(() => {
    if (!activeFileEntry) return;

    let targetStructure: CrystalStructure | null = null;
    const isFrameMode = activeToggle === 'trj' || activeToggle === 'relax';

    if (isFrameMode && relaxSteps.length > 0) {
      const safeIdx = Math.min(Math.max(0, currentFrameIndex), relaxSteps.length - 1);
      const frame = relaxSteps[safeIdx];
      if (frame && frame.atoms && frame.atoms.length > 0) {
        targetStructure = {
          lattice: frame.lattice.map((r) => [...r]),
          atoms: frame.atoms.map((a) => ({ ...a })) as Atom[],
          formula: activeParsed?.formula || fallbackFolderStructure?.formula || 'pwscf',
        };
      }
    }

    if (!targetStructure && fallbackFolderStructure) {
      targetStructure = {
        lattice: fallbackFolderStructure.lattice.map((r) => [...r]),
        atoms: fallbackFolderStructure.atoms.map((a) => ({ ...a })),
        formula: fallbackFolderStructure.formula,
      };
    }

    if (targetStructure && targetStructure.atoms.length > 0) {
      const sig = getStructureSignature(targetStructure);
      if (sig !== lastAppliedSigRef.current) {
        lastAppliedSigRef.current = sig;
        onTrajectoryFramePreview?.(null);
        onApplyStructureToEditor?.(targetStructure);
      }
    }
  }, [
    activeFileEntry?.path,
    activeToggle,
    currentFrameIndex,
    relaxSteps,
    fallbackFolderStructure,
    activeParsed?.formula,
    onTrajectoryFramePreview,
    onApplyStructureToEditor,
  ]);

  const formatTick = useCallback((v: number, span: number) => {
    if (Math.abs(v) >= 1000) return v.toFixed(1);
    if (span < 0.005) return v.toFixed(5);
    if (span < 0.05) return v.toFixed(4);
    if (span < 1) return v.toFixed(3);
    return v.toFixed(2);
  }, []);

  // Memoize expensive SVG series & scale calculations so hovering never recomputes chart geometry
  const chartModel = useMemo(() => {
    if (!activeToggle) return null;

    const SIZE = 400;
    const padL = 74;
    const padR = 26;
    const padT = 30;
    const padB = 70;
    const plotW = SIZE - padL - padR;
    const plotH = SIZE - padT - padB;

    let xLabel = '';
    let yLabel = '';
    let xMin = 0;
    let xMax = 1;
    let yMin = 0;
    let yMax = 1;
    let seriesList: { points: { x: number; y: number; label: string; value: string; frameIdx?: number }[] }[] = [];
    let hasData = false;
    let refLineY: number | null = null;
    let finalEnergyLegend = '';

    if (activeToggle === 'scf') {
      xLabel = 'SCF Iteration';
      yLabel = 'Total Energy (Ry)';
      if (scfSteps.length > 0) {
        hasData = true;
        const pts = scfSteps.map((s, idx) => ({
          x: idx + 1,
          y: s.totalEnergyRy,
          label: `Iteration #${idx + 1}`,
          value: `${s.totalEnergyRy.toFixed(6)} Ry`,
        }));
        seriesList = [{ points: pts }];
        xMin = 1;
        xMax = Math.max(2, pts.length);
        const yVals = pts.map((p) => p.y);
        yMin = Math.min(...yVals);
        yMax = Math.max(...yVals);
        const finalE = scfSteps[scfSteps.length - 1].totalEnergyRy;
        finalEnergyLegend = `Latest Energy: ${finalE.toFixed(6)} Ry`;
      }
    } else if (activeToggle === 'relax') {
      xLabel = 'Ionic Step';
      yLabel = 'Total Energy (Ry)';
      if (relaxSteps.length > 0) {
        hasData = true;
        const pts = relaxSteps.map((s, idx) => ({
          x: idx + 1,
          y: s.totalEnergyRy,
          label: `Step #${idx + 1}`,
          value: `${s.totalEnergyRy.toFixed(6)} Ry`,
          frameIdx: idx,
        }));
        seriesList = [{ points: pts }];
        xMin = 1;
        xMax = Math.max(2, pts.length);
        const yVals = pts.map((p) => p.y);
        yMin = Math.min(...yVals);
        yMax = Math.max(...yVals);
        const finalE = relaxSteps[relaxSteps.length - 1].totalEnergyRy;
        finalEnergyLegend = `Latest Energy: ${finalE.toFixed(6)} Ry`;
      }
    } else if (activeToggle === 'trj') {
      xLabel = 'Trajectory Frame';
      yLabel = 'Total Energy (Ry)';
      if (relaxSteps.length > 0) {
        hasData = true;
        const pts = relaxSteps.map((s, idx) => ({
          x: idx + 1,
          y: s.totalEnergyRy,
          label: `Frame #${idx + 1}`,
          value: `${s.totalEnergyRy.toFixed(6)} Ry`,
          frameIdx: idx,
        }));
        seriesList = [{ points: pts }];
        xMin = 1;
        xMax = Math.max(2, pts.length);
        const yVals = pts.map((p) => p.y);
        yMin = Math.min(...yVals);
        yMax = Math.max(...yVals);
        const finalE = relaxSteps[relaxSteps.length - 1].totalEnergyRy;
        finalEnergyLegend = `Latest Energy: ${finalE.toFixed(6)} Ry`;
      }
    } else if (activeToggle === 'band') {
      xLabel = 'Wavevector k';
      yLabel = 'Energy (eV)';
      if (bandFileEntry && bandStructure && bandStructure.bands.length > 0) {
        hasData = true;
        const ef = bandStructure.fermiEnergyEV ?? 0;
        seriesList = bandStructure.bands.map((b) => ({
          points: b.points.map((pt) => ({
            x: pt.kDistance,
            y: pt.energyEV - ef,
            label: `Band ${b.bandIndex} (k=#${pt.kIndex})`,
            value: `${(pt.energyEV - ef).toFixed(3)} eV`,
          })),
        }));
        const allPts = seriesList.flatMap((s) => s.points);
        const xVals = allPts.map((p) => p.x);
        const yVals = allPts.map((p) => p.y);
        xMin = Math.min(...xVals);
        xMax = Math.max(...xVals);
        if (xMax <= xMin) xMax = xMin + 1;
        yMin = Math.min(...yVals);
        yMax = Math.max(...yVals);
        if (ef !== 0) {
          yLabel = 'E - Ef (eV)';
          refLineY = 0;
        }
        if (bandParsed && bandParsed.totalEnergyRy !== 0) {
          finalEnergyLegend = `Final Energy: ${bandParsed.totalEnergyRy.toFixed(6)} Ry`;
        } else if (bandStructure.fermiEnergyEV !== undefined) {
          finalEnergyLegend = `Fermi Energy: ${bandStructure.fermiEnergyEV.toFixed(4)} eV`;
        } else if (allPts.length > 0) {
          finalEnergyLegend = `Final Energy: ${allPts[allPts.length - 1].y.toFixed(4)} eV`;
        }
      }
    } else if (activeToggle === 'dos') {
      xLabel = 'Energy (eV)';
      yLabel = 'DOS (states/eV)';
      if (dosFileEntry && dosData.length > 0) {
        hasData = true;
        const pts = dosData.map((d) => ({
          x: d.energyEV,
          y: d.dos,
          label: `E = ${d.energyEV.toFixed(2)} eV`,
          value: `${d.dos.toFixed(3)} states/eV`,
        }));
        seriesList = [{ points: pts }];
        const xVals = pts.map((p) => p.x);
        const yVals = pts.map((p) => p.y);
        xMin = Math.min(...xVals);
        xMax = Math.max(...xVals);
        yMin = Math.min(0, ...yVals);
        yMax = Math.max(...yVals);
        if (dosParsed && dosParsed.totalEnergyRy !== 0) {
          finalEnergyLegend = `Final Energy: ${dosParsed.totalEnergyRy.toFixed(6)} Ry`;
        } else if (dosParsed && dosParsed.fermiEnergyEV !== 0) {
          finalEnergyLegend = `Fermi Energy: ${dosParsed.fermiEnergyEV.toFixed(4)} eV`;
        } else {
          finalEnergyLegend = `Max E: ${dosData[dosData.length - 1].energyEV.toFixed(2)} eV`;
        }
      }
    }

    if (!hasData) {
      return { hasData: false as const, activeToggle };
    }

    const rawYSpan = yMax - yMin;
    const yPadBottom = rawYSpan > 0 ? rawYSpan * 0.08 : Math.max(Math.abs(yMax) * 0.05, 0.1);
    const yPadTop = rawYSpan > 0 ? rawYSpan * 0.16 : Math.max(Math.abs(yMax) * 0.1, 0.2);
    const plotYMin = activeToggle === 'dos' ? Math.max(0, yMin) : yMin - yPadBottom;
    const plotYMax = yMax + yPadTop;
    const ySpan = Math.max(1e-9, plotYMax - plotYMin);
    const xSpan = Math.max(1e-9, xMax - xMin);

    const xToPx = (x: number) => {
      if (seriesList[0]?.points.length === 1 && xMax === xMin) return padL + plotW / 2;
      return padL + ((x - xMin) / xSpan) * plotW;
    };
    const yToPx = (y: number) => padT + plotH - ((y - plotYMin) / ySpan) * plotH;

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => plotYMax - t * ySpan);
    const isDiscreteSteps = activeToggle === 'scf' || activeToggle === 'relax' || activeToggle === 'trj';
    const totalDiscrete = seriesList[0]?.points.length || 1;
    const xTicks: number[] = isDiscreteSteps
      ? totalDiscrete <= 6
        ? Array.from({ length: totalDiscrete }, (_, i) => i + 1)
        : [
            1,
            Math.round(1 + (totalDiscrete - 1) * 0.25),
            Math.round(1 + (totalDiscrete - 1) * 0.5),
            Math.round(1 + (totalDiscrete - 1) * 0.75),
            totalDiscrete,
          ]
      : [0, 0.25, 0.5, 0.75, 1].map((t) => xMin + t * xSpan);

    const totalPointsCount = seriesList.reduce((acc, s) => acc + s.points.length, 0);
    const sphereRadius = totalPointsCount > 120 ? 3.2 : totalPointsCount > 40 ? 4.2 : 5.5;

    const legendWidth = Math.max(165, finalEnergyLegend.length * 6.5 + 26);
    const legendHeight = 24;
    const legendX = padL + plotW - legendWidth - 8;
    const legendY = padT + 8;

    const preparedSeries = seriesList.map((series) => {
      const coords = series.points.map((pt) => ({
        ...pt,
        px: xToPx(pt.x),
        py: yToPx(pt.y),
      }));
      const pathD = coords
        .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.px.toFixed(1)},${pt.py.toFixed(1)}`)
        .join(' ');
      return { coords, pathD };
    });

    return {
      hasData: true as const,
      activeToggle,
      SIZE,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      xLabel,
      yLabel,
      yTicks,
      xTicks,
      ySpan,
      xSpan,
      plotYMin,
      plotYMax,
      refLineY,
      yToPx,
      xToPx,
      isDiscreteSteps,
      sphereRadius,
      finalEnergyLegend,
      legendWidth,
      legendHeight,
      legendX,
      legendY,
      preparedSeries,
    };
  }, [activeToggle, scfSteps, relaxSteps, bandFileEntry, bandStructure, bandParsed, dosFileEntry, dosData, dosParsed]);

  // Live KPI metrics derived from the active .out file
  const latestIonic = relaxSteps.length > 0 ? relaxSteps[relaxSteps.length - 1] : null;
  const latestScf = scfSteps.length > 0 ? scfSteps[scfSteps.length - 1] : null;
  const latestEnergyRy = latestIonic?.totalEnergyRy ?? latestScf?.totalEnergyRy ?? activeParsed?.totalEnergyRy ?? null;
  const latestDeltaE =
    relaxSteps.length > 1
      ? latestIonic!.deIonicRy
      : scfSteps.length > 1
      ? latestScf!.totalEnergyRy - scfSteps[scfSteps.length - 2].totalEnergyRy
      : null;

  const fontStyle: React.CSSProperties = { fontFamily: 'Arial, sans-serif' };

  return (
    <div className="flex-1 flex flex-col bg-white p-3 space-y-3 overflow-y-auto custom-scrollbar">
      {/* Hidden Fallback Folder & File Pickers */}
      <input
        ref={folderInputRef}
        type="file"
        {...({ webkitdirectory: '', directory: '' } as any)}
        multiple
        onChange={handleFolderInputChange}
        className="hidden"
      />
      <input
        ref={fileInputRef}
        type="file"
        accept=".out,.dos,.gnu,.bands,.log"
        multiple
        onChange={handleOutFilesUpload}
        className="hidden"
      />

      {/* Local Project Folder & Live Sync Control Bar */}
      <div className="flex flex-col gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <button
            onClick={handleSelectLocalFolderClick}
            className="h-7 px-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors min-w-0"
            title="Select or switch local project folder (read/write + live .out tracking)"
          >
            <FolderOpen size={13} className="shrink-0" />
            <span className="truncate max-w-[140px]">
              {activeFolderLabel || 'Link Project Folder'}
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {/* Live Auto-Watch Toggle */}
            {(permissionState === 'granted' || permissionState === 'readonly') && (
              <button
                onClick={onToggleLiveWatching}
                className={`h-7 px-2 rounded-md text-[11px] font-bold flex items-center gap-1 border transition-colors cursor-pointer ${
                  isLiveWatching
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                    : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                }`}
                title={isLiveWatching ? 'Live watching active (polling every 2s). Click to pause.' : 'Live watching paused. Click to resume.'}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isLiveWatching ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                  }`}
                />
                <span>{isLiveWatching ? 'Live' : 'Paused'}</span>
              </button>
            )}

            {/* Manual Refresh */}
            {(permissionState === 'granted' || permissionState === 'readonly') && (
              <button
                onClick={onRefreshFolder}
                disabled={isScanning}
                className="h-7 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-md text-xs font-semibold flex items-center gap-1 cursor-pointer"
                title="Refresh QE output files now"
              >
                <RefreshCw size={12} className={isScanning ? 'animate-spin text-teal-600' : ''} />
              </button>
            )}

            {/* Single .out Upload */}
            <button
              onClick={() => fileInputRef.current?.click()}
              className="h-7 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-md text-xs font-semibold flex items-center gap-1 cursor-pointer"
              title="Load individual .out file(s)"
            >
              <FileUp size={12} className="text-teal-600" />
              <span>.out</span>
            </button>
          </div>
        </div>

        {/* Permission Reconnect Prompt (after browser reload) */}
        {permissionState === 'prompt' && activeFolderLabel && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900">
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircle size={14} className="text-amber-600 shrink-0" />
              <span className="truncate font-medium">Reconnect folder to resume live tracking</span>
            </div>
            <button
              onClick={onReconnectFolder}
              className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-bold text-[10px] shrink-0 cursor-pointer"
            >
              Reconnect
            </button>
          </div>
        )}

        {/* Active File Dropdown + Sync Timestamp */}
        {folderFiles.length > 0 ? (
          <div className="space-y-1">
            <select
              value={selectedFilePath}
              onChange={(e) => {
                onSelectFilePath(e.target.value);
                setIsPlaying(false);
              }}
              className="w-full h-7 px-2 bg-white border border-slate-200 rounded-md text-xs font-mono text-slate-800 focus:outline-none focus:border-teal-500 cursor-pointer"
            >
              {folderFiles.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
            </select>
            {lastSyncedAt && (
              <div className="flex items-center justify-between text-[10px] text-slate-500 px-0.5">
                <span className="flex items-center gap-1">
                  <Radio size={10} className={isLiveWatching ? 'text-emerald-500' : 'text-slate-400'} />
                  {folderFiles.length} output {folderFiles.length === 1 ? 'file' : 'files'}
                </span>
                <span className="font-mono">Synced {formatSyncTime(lastSyncedAt)}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="text-[11px] text-slate-500 px-0.5 leading-snug">
            {permissionState === 'granted' || permissionState === 'readonly'
              ? 'Watching project folder — QE .out files will appear and update automatically as soon as pw.x writes them.'
              : 'Link your local project folder to automatically track QE energy values & optimization steps as .out files are generated.'}
          </div>
        )}
      </div>

      {/* Live Energy & Optimization Status Summary */}
      {activeParsed && (latestEnergyRy !== null || relaxSteps.length > 0 || scfSteps.length > 0) && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                Live Tracker
              </span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 uppercase">
                {activeParsed.calculationType}
              </span>
            </div>

            {activeParsed.isJobDone || activeParsed.converged ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 size={11} />
                {activeParsed.isJobDone ? 'JOB DONE' : 'Converged'}
              </span>
            ) : activeParsed.isRunning ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                <Loader2 size={11} className="animate-spin" />
                Running...
              </span>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <div className="bg-white rounded-lg p-2 border border-slate-200/80">
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Latest Energy</div>
              <div className="text-xs font-mono font-extrabold text-slate-900 truncate">
                {latestEnergyRy !== null ? `${latestEnergyRy.toFixed(6)} Ry` : '—'}
              </div>
              {latestDeltaE !== null && (
                <div className={`text-[10px] font-mono ${latestDeltaE <= 0 ? 'text-emerald-600' : 'text-amber-600'}`}>
                  ΔE: {latestDeltaE >= 0 ? '+' : ''}{latestDeltaE.toFixed(6)} Ry
                </div>
              )}
            </div>

            <div className="bg-white rounded-lg p-2 border border-slate-200/80">
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Optimization Progress</div>
              <div className="text-xs font-mono font-extrabold text-slate-900">
                {relaxSteps.length} {relaxSteps.length === 1 ? 'Step' : 'Steps'}
              </div>
              <div className="text-[10px] font-mono text-slate-500">
                {scfSteps.length} SCF {scfSteps.length === 1 ? 'iter' : 'iters'}
              </div>
            </div>

            {activeParsed.hasForcesInLog && (
              <div className="bg-white rounded-lg p-2 border border-slate-200/80">
                <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Max Force</div>
                <div className="text-xs font-mono font-bold text-slate-800">
                  {activeParsed.maxForceRyBohr.toFixed(5)} <span className="text-[9px] text-slate-400">Ry/B</span>
                </div>
              </div>
            )}

            {(activeParsed.hasStressInLog || latestIonic?.cellVolumeAng3) && (
              <div className="bg-white rounded-lg p-2 border border-slate-200/80">
                <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                  {activeParsed.hasStressInLog ? 'Pressure' : 'Cell Volume'}
                </div>
                <div className="text-xs font-mono font-bold text-slate-800">
                  {activeParsed.hasStressInLog
                    ? `${activeParsed.stressKbar.toFixed(2)} kbar`
                    : `${latestIonic?.cellVolumeAng3.toFixed(2)} Å³`}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mode Toggles: SCF / Relax / Trj Movie / Band / DOS */}
      <div className="grid grid-cols-5 gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200">
        {(
          [
            { id: 'scf', label: 'SCF' },
            { id: 'relax', label: 'Relax' },
            { id: 'trj', label: 'Trj Movie' },
            { id: 'band', label: 'Band' },
            { id: 'dos', label: 'DOS' },
          ] as const
        ).map((item) => {
          const isOn = activeToggle === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                setIsPlaying(false);
                setHoveredPoint(null);
                setActiveToggle((prev) => (prev === item.id ? null : item.id));
              }}
              className={`h-7 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                isOn
                  ? 'bg-teal-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Simple Square Graph when Toggle is On */}
      {chartModel && !chartModel.hasData && (
        <div
          className="w-full max-w-[400px] mx-auto aspect-square bg-white border border-slate-300 rounded-lg flex flex-col items-center justify-center p-6 text-center"
          style={fontStyle}
        >
          {chartModel.activeToggle === 'band' || chartModel.activeToggle === 'dos' ? (
            <p className="text-xs font-semibold text-slate-700 leading-relaxed" style={fontStyle}>
              Data not available — provide band and dos data in band.prefix.out and dos.prefix.out files, respectively
            </p>
          ) : (
            <>
              <p className="text-xs font-bold text-slate-700" style={fontStyle}>
                {folderFiles.length === 0
                  ? 'No .out file loaded yet'
                  : `No ${chartModel.activeToggle.toUpperCase()} data found in ${activeFileEntry?.name || '.out file'}`}
              </p>
              <p className="text-[11px] text-slate-500 mt-1" style={fontStyle}>
                {folderFiles.length === 0
                  ? 'Link your local project folder or select a .out file above to track results live.'
                  : 'Waiting for QE iterations or select another .out file from the dropdown.'}
              </p>
            </>
          )}
        </div>
      )}

      {chartModel && chartModel.hasData && (
        <div className="w-full max-w-[400px] mx-auto aspect-square bg-white border border-slate-300 rounded-lg p-2 shadow-2xs">
          <svg
            viewBox={`0 0 ${chartModel.SIZE} ${chartModel.SIZE}`}
            className="w-full h-full select-none"
            style={fontStyle}
            onMouseLeave={() => setHoveredPoint(null)}
          >
            <defs>
              <radialGradient id="spherePointGrad" cx="50%" cy="50%" r="50%" fx="32%" fy="30%">
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="28%" stopColor="#93c5fd" />
                <stop offset="68%" stopColor="#1d4ed8" />
                <stop offset="100%" stopColor="#0f172a" />
              </radialGradient>
              <radialGradient id="spherePointActiveGrad" cx="50%" cy="50%" r="50%" fx="32%" fy="30%">
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="28%" stopColor="#fca5a5" />
                <stop offset="68%" stopColor="#dc2626" />
                <stop offset="100%" stopColor="#450a0a" />
              </radialGradient>
              <clipPath id="squarePlotClip">
                <rect x={chartModel.padL - 8} y={chartModel.padT - 8} width={chartModel.plotW + 16} height={chartModel.plotH + 16} />
              </clipPath>
            </defs>

            <rect x="0" y="0" width={chartModel.SIZE} height={chartModel.SIZE} fill="#ffffff" />

            {/* Grid lines */}
            {chartModel.yTicks.map((yv, idx) => {
              const py = chartModel.yToPx(yv);
              return (
                <line
                  key={`yg-${idx}`}
                  x1={chartModel.padL}
                  y1={py}
                  x2={chartModel.padL + chartModel.plotW}
                  y2={py}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />
              );
            })}
            {chartModel.xTicks.map((xv, idx) => {
              const px = chartModel.xToPx(xv);
              return (
                <line
                  key={`xg-${idx}`}
                  x1={px}
                  y1={chartModel.padT}
                  x2={px}
                  y2={chartModel.padT + chartModel.plotH}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />
              );
            })}

            {chartModel.refLineY !== null &&
              chartModel.refLineY >= chartModel.plotYMin &&
              chartModel.refLineY <= chartModel.plotYMax && (
                <line
                  x1={chartModel.padL}
                  y1={chartModel.yToPx(chartModel.refLineY)}
                  x2={chartModel.padL + chartModel.plotW}
                  y2={chartModel.yToPx(chartModel.refLineY)}
                  stroke="#64748b"
                  strokeWidth="1.2"
                  strokeDasharray="4 4"
                />
              )}

            <rect
              x={chartModel.padL}
              y={chartModel.padT}
              width={chartModel.plotW}
              height={chartModel.plotH}
              fill="none"
              stroke="#0f172a"
              strokeWidth="1.5"
            />

            {/* Y-axis ticks & labels */}
            {chartModel.yTicks.map((yv, idx) => {
              const py = chartModel.yToPx(yv);
              return (
                <g key={`yt-${idx}`}>
                  <line x1={chartModel.padL - 5} y1={py} x2={chartModel.padL} y2={py} stroke="#0f172a" strokeWidth="1.2" />
                  <text x={chartModel.padL - 8} y={py + 4} textAnchor="end" fill="#0f172a" fontSize="11" fontFamily="Arial, sans-serif" style={fontStyle}>
                    {formatTick(yv, chartModel.ySpan)}
                  </text>
                </g>
              );
            })}

            {/* X-axis ticks & labels */}
            {chartModel.xTicks.map((xv, idx) => {
              const px = chartModel.xToPx(xv);
              return (
                <g key={`xt-${idx}`}>
                  <line x1={px} y1={chartModel.padT + chartModel.plotH} x2={px} y2={chartModel.padT + chartModel.plotH + 5} stroke="#0f172a" strokeWidth="1.2" />
                  <text x={px} y={chartModel.padT + chartModel.plotH + 18} textAnchor="middle" fill="#0f172a" fontSize="11" fontFamily="Arial, sans-serif" style={fontStyle}>
                    {chartModel.isDiscreteSteps ? Math.round(xv) : formatTick(xv, chartModel.xSpan)}
                  </text>
                </g>
              );
            })}

            {/* Axis Titles */}
            <text x={chartModel.padL + chartModel.plotW / 2} y={chartModel.SIZE - 18} textAnchor="middle" fill="#0f172a" fontSize="13" fontWeight="bold" fontFamily="Arial, sans-serif" style={fontStyle}>
              {chartModel.xLabel}
            </text>
            <text
              x={18}
              y={chartModel.padT + chartModel.plotH / 2}
              textAnchor="middle"
              fill="#0f172a"
              fontSize="13"
              fontWeight="bold"
              fontFamily="Arial, sans-serif"
              style={fontStyle}
              transform={`rotate(-90, 18, ${chartModel.padT + chartModel.plotH / 2})`}
            >
              {chartModel.yLabel}
            </text>

            {/* Hovered point readout */}
            {hoveredPoint && (
              <text x={chartModel.padL + chartModel.plotW} y={chartModel.padT - 8} textAnchor="end" fill="#0f172a" fontSize="11" fontFamily="Arial, sans-serif" style={fontStyle}>
                {hoveredPoint.label}: {hoveredPoint.value}
              </text>
            )}

            {/* Series Lines & Spherical Points */}
            <g clipPath="url(#squarePlotClip)">
              {chartModel.preparedSeries.map((series, sIdx) => (
                <g key={`series-${sIdx}`}>
                  {series.coords.length > 1 && (
                    <path d={series.pathD} fill="none" stroke="#334155" strokeWidth="1.4" />
                  )}
                  {series.coords.map((pt, pIdx) => {
                    const isCurrentFrame =
                      (activeToggle === 'trj' || activeToggle === 'relax') &&
                      pt.frameIdx !== undefined &&
                      pt.frameIdx === currentFrameIndex;
                    const r = isCurrentFrame ? chartModel.sphereRadius + 2 : chartModel.sphereRadius;
                    return (
                      <circle
                        key={`pt-${sIdx}-${pIdx}`}
                        cx={pt.px}
                        cy={pt.py}
                        r={r}
                        fill={isCurrentFrame ? 'url(#spherePointActiveGrad)' : 'url(#spherePointGrad)'}
                        stroke="#0f172a"
                        strokeWidth="0.6"
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredPoint({ label: pt.label, value: pt.value })}
                        onClick={() => {
                          if ((activeToggle === 'trj' || activeToggle === 'relax') && pt.frameIdx !== undefined) {
                            setIsPlaying(false);
                            setCurrentFrameIndex(pt.frameIdx);
                          }
                        }}
                      />
                    );
                  })}
                </g>
              ))}
            </g>

            {/* Legend */}
            {chartModel.finalEnergyLegend && (
              <g>
                <rect
                  x={chartModel.legendX}
                  y={chartModel.legendY}
                  width={chartModel.legendWidth}
                  height={chartModel.legendHeight}
                  rx="3"
                  fill="#ffffff"
                  fillOpacity="0.95"
                  stroke="#0f172a"
                  strokeWidth="1"
                />
                <circle
                  cx={chartModel.legendX + 12}
                  cy={chartModel.legendY + chartModel.legendHeight / 2}
                  r={4.5}
                  fill="url(#spherePointGrad)"
                  stroke="#0f172a"
                  strokeWidth="0.6"
                />
                <text
                  x={chartModel.legendX + 22}
                  y={chartModel.legendY + chartModel.legendHeight / 2 + 4}
                  fill="#0f172a"
                  fontSize="11"
                  fontWeight="bold"
                  fontFamily="Arial, sans-serif"
                  style={fontStyle}
                >
                  {chartModel.finalEnergyLegend}
                </text>
              </g>
            )}
          </svg>
        </div>
      )}

      {/* Frame Controls when Relax or Trj Movie toggle is on */}
      {(activeToggle === 'trj' || activeToggle === 'relax') && totalFrames > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-mono text-slate-700">
            <span>
              Frame {currentFrameIndex + 1} / {totalFrames}
            </span>
            <span>{relaxSteps[currentFrameIndex]?.totalEnergyRy.toFixed(6)} Ry</span>
          </div>

          <input
            type="range"
            min={0}
            max={Math.max(0, totalFrames - 1)}
            step={1}
            value={currentFrameIndex}
            onChange={(e) => {
              setIsPlaying(false);
              setCurrentFrameIndex(Number(e.target.value));
            }}
            className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-teal-600"
          />

          <div className="flex items-center justify-center gap-1.5">
            <button onClick={() => { setIsPlaying(false); setCurrentFrameIndex(0); }} className="h-7 px-2 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 flex items-center cursor-pointer" title="First frame">
              <SkipBack size={13} />
            </button>
            <button onClick={() => { setIsPlaying(false); setCurrentFrameIndex((p) => Math.max(0, p - 1)); }} className="h-7 px-2 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 flex items-center cursor-pointer" title="Previous frame">
              <StepBack size={13} />
            </button>
            <button onClick={() => setIsPlaying((p) => !p)} disabled={totalFrames <= 1} className="h-7 px-3 rounded bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1 cursor-pointer">
              {isPlaying ? <Pause size={12} /> : <Play size={12} />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button onClick={() => { setIsPlaying(false); setCurrentFrameIndex((p) => Math.min(totalFrames - 1, p + 1)); }} className="h-7 px-2 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 flex items-center cursor-pointer" title="Next frame">
              <StepForward size={13} />
            </button>
            <button onClick={() => { setIsPlaying(false); setCurrentFrameIndex(Math.max(0, totalFrames - 1)); }} className="h-7 px-2 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 flex items-center cursor-pointer" title="Last frame">
              <SkipForward size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Live Energy & Optimization Steps History Table */}
      {(relaxSteps.length > 0 || scfSteps.length > 0) && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden">
          <button
            onClick={() => setShowStepTable((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-bold text-slate-700 hover:bg-slate-100/80 transition-colors cursor-pointer"
          >
            <span>
              {activeToggle === 'scf'
                ? `SCF Energy History (${scfSteps.length} iterations)`
                : `Optimization Steps & Energies (${relaxSteps.length} steps)`}
            </span>
            {showStepTable ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>

          {showStepTable && (
            <div className="max-h-48 overflow-y-auto custom-scrollbar border-t border-slate-200 bg-white">
              {activeToggle === 'scf' ? (
                <table className="w-full text-[10px] font-mono">
                  <thead className="bg-slate-50 text-slate-500 sticky top-0 border-b border-slate-200">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Iter</th>
                      <th className="py-1.5 px-2 text-right">Energy (Ry)</th>
                      <th className="py-1.5 px-2 text-right">ΔE (Ry)</th>
                      <th className="py-1.5 px-2 text-right">Acc.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {scfSteps.map((s, idx) => (
                      <tr key={`scf-row-${idx}`} className={idx === scfSteps.length - 1 ? 'bg-teal-50/50 font-bold' : ''}>
                        <td className="py-1 px-2 text-slate-600">#{idx + 1}</td>
                        <td className="py-1 px-2 text-right text-slate-900">{s.totalEnergyRy.toFixed(6)}</td>
                        <td className="py-1 px-2 text-right text-slate-500">{s.deRy.toExponential(1)}</td>
                        <td className="py-1 px-2 text-right text-slate-500">{s.accuracy.toExponential(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-[10px] font-mono">
                  <thead className="bg-slate-50 text-slate-500 sticky top-0 border-b border-slate-200">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Step</th>
                      <th className="py-1.5 px-2 text-center">SCF</th>
                      <th className="py-1.5 px-2 text-right">Energy (Ry)</th>
                      <th className="py-1.5 px-2 text-right">ΔE (Ry)</th>
                      <th className="py-1.5 px-2 text-right">Max F</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {relaxSteps.map((step, idx) => {
                      const isSelected = idx === currentFrameIndex;
                      return (
                        <tr
                          key={`opt-row-${step.stepNumber}`}
                          onClick={() => {
                            setIsPlaying(false);
                            setCurrentFrameIndex(idx);
                            if (activeToggle !== 'relax' && activeToggle !== 'trj') {
                              setActiveToggle('relax');
                            }
                          }}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-teal-50 font-bold text-teal-900' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-1 px-2">
                            #{step.stepNumber}
                            {!step.convergedScf && <span className="ml-1 text-amber-600">*</span>}
                          </td>
                          <td className="py-1 px-2 text-center text-slate-500">{step.scfSteps.length}</td>
                          <td className="py-1 px-2 text-right text-slate-900">{step.totalEnergyRy.toFixed(6)}</td>
                          <td className={`py-1 px-2 text-right ${step.deIonicRy <= 0 ? 'text-emerald-600' : 'text-amber-600'}`}>
                            {step.stepNumber === 1 ? '—' : `${step.deIonicRy >= 0 ? '+' : ''}${step.deIonicRy.toFixed(5)}`}
                          </td>
                          <td className="py-1 px-2 text-right text-slate-600">
                            {step.maxForceRyBohr !== undefined ? step.maxForceRyBohr.toFixed(4) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default React.memo(ResultsDashboard);
