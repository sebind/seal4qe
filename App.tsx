import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { CrystalStructure, QEParams, QESpecies, Atom, KPoint, RightPanelView, CalculationResult } from './types';
import { DEFAULT_QE_PARAMS, ELEMENT_MASSES } from './constants';
import StructureViewer from './components/StructureViewer';
import BrillouinZoneViewer from './components/BrillouinZoneViewer';
import SettingsPanel from './components/SettingsPanel';
import ModellingPanel from './components/ModellingPanel';
import RightPanel from './components/RightPanel';
import {
  generateQEInput,
  generatePPInput,
  generatePHInput,
  generateConvergenceInputs,
} from './utils/qeGenerator';
import { tryLocalParse, suggestKPoints } from './utils/localParsers';
import { detectBravaisLattice } from './utils/latticeUtils';
import { getDefaultPseudopotential } from './utils/pseudopotentials';
import { createRunDirectoryZip } from './utils/qeRunner';
import {
  isFileSystemAccessSupported,
  LoadedLocalProject,
  StoredProjectEntry,
} from './utils/nativeFileSystem';
import { useProjectWorkspace } from './hooks/useProjectWorkspace';
import { WINDOWS_INSTALLER_RELEASE_URL } from './utils/desktopBridge';
import {
  FileUp, FileCode, Loader2, Box,
  SlidersHorizontal, X, Eye, Settings, Compass,
  BarChart3, Play, Save, FolderOpen, FolderPlus, FolderCheck,
  CheckCircle2, HardDrive, ExternalLink, ChevronDown, Radio,
  RefreshCw, Trash2, AlertCircle, MonitorDown
} from 'lucide-react';

// Preset sample structures for instant 1-click loading
const PRESET_STRUCTURES: Record<string, { label: string; structure: CrystalStructure }> = {
  si: {
    label: 'Silicon (Diamond Si8)',
    structure: {
      lattice: [
        [5.4307, 0, 0],
        [0, 5.4307, 0],
        [0, 0, 5.4307],
      ],
      atoms: [
        { symbol: 'Si', x: 0, y: 0, z: 0 },
        { symbol: 'Si', x: 2.71535, y: 2.71535, z: 0 },
        { symbol: 'Si', x: 0, y: 2.71535, z: 2.71535 },
        { symbol: 'Si', x: 2.71535, y: 0, z: 2.71535 },
        { symbol: 'Si', x: 1.357675, y: 1.357675, z: 1.357675 },
        { symbol: 'Si', x: 4.073025, y: 4.073025, z: 1.357675 },
        { symbol: 'Si', x: 1.357675, y: 4.073025, z: 4.073025 },
        { symbol: 'Si', x: 4.073025, y: 1.357675, z: 4.073025 },
      ],
      formula: 'Si8',
      detectedInfo: { ibrav: 0, a: 5.4307, b: 5.4307, c: 5.4307, alpha: 90, beta: 90, gamma: 90 },
    },
  },
  graphene: {
    label: 'Graphene (C2 Monolayer)',
    structure: {
      lattice: [
        [2.46, 0, 0],
        [-1.23, 2.1304, 0],
        [0, 0, 12.0],
      ],
      atoms: [
        { symbol: 'C', x: 0, y: 0, z: 6.0 },
        { symbol: 'C', x: 0, y: 1.4202, z: 6.0 },
      ],
      formula: 'C2',
      detectedInfo: { ibrav: 0, a: 2.46, b: 2.46, c: 12.0, alpha: 90, beta: 90, gamma: 120 },
    },
  },
  tio2: {
    label: 'TiO2 (Rutile)',
    structure: {
      lattice: [
        [4.5937, 0, 0],
        [0, 4.5937, 0],
        [0, 0, 2.9587],
      ],
      atoms: [
        { symbol: 'Ti', x: 0, y: 0, z: 0 },
        { symbol: 'Ti', x: 2.29685, y: 2.29685, z: 1.47935 },
        { symbol: 'O', x: 1.3965, y: 1.3965, z: 0 },
        { symbol: 'O', x: 3.1972, y: 3.1972, z: 0 },
        { symbol: 'O', x: 3.69335, y: 0.89985, z: 1.47935 },
        { symbol: 'O', x: 0.89985, y: 3.69335, z: 1.47935 },
      ],
      formula: 'Ti2O4',
      detectedInfo: { ibrav: 0, a: 4.5937, b: 4.5937, c: 2.9587, alpha: 90, beta: 90, gamma: 90 },
    },
  },
  srtio3: {
    label: 'SrTiO3 (Perovskite)',
    structure: {
      lattice: [
        [3.905, 0, 0],
        [0, 3.905, 0],
        [0, 0, 3.905],
      ],
      atoms: [
        { symbol: 'Sr', x: 0, y: 0, z: 0 },
        { symbol: 'Ti', x: 1.9525, y: 1.9525, z: 1.9525 },
        { symbol: 'O', x: 1.9525, y: 1.9525, z: 0 },
        { symbol: 'O', x: 1.9525, y: 0, z: 1.9525 },
        { symbol: 'O', x: 0, y: 1.9525, z: 1.9525 },
      ],
      formula: 'SrTiO3',
      detectedInfo: { ibrav: 0, bravaisName: 'Cubic P (sc)', a: 3.905, b: 3.905, c: 3.905, alpha: 90, beta: 90, gamma: 90 },
    },
  },
  gaas: {
    label: 'GaAs (Zincblende)',
    structure: {
      lattice: [
        [5.6533, 0, 0],
        [0, 5.6533, 0],
        [0, 0, 5.6533],
      ],
      atoms: [
        { symbol: 'Ga', x: 0, y: 0, z: 0 },
        { symbol: 'Ga', x: 2.82665, y: 2.82665, z: 0 },
        { symbol: 'Ga', x: 0, y: 2.82665, z: 2.82665 },
        { symbol: 'Ga', x: 2.82665, y: 0, z: 2.82665 },
        { symbol: 'As', x: 1.413325, y: 1.413325, z: 1.413325 },
        { symbol: 'As', x: 4.239975, y: 4.239975, z: 1.413325 },
        { symbol: 'As', x: 1.413325, y: 4.239975, z: 4.239975 },
        { symbol: 'As', x: 4.239975, y: 1.413325, z: 4.239975 },
      ],
      formula: 'As4Ga4',
      detectedInfo: { ibrav: 0, bravaisName: 'Cubic F (fcc)', a: 5.6533, b: 5.6533, c: 5.6533, alpha: 90, beta: 90, gamma: 90 },
    },
  },
  fe: {
    label: 'Iron (BCC Fe2)',
    structure: {
      lattice: [
        [2.8665, 0, 0],
        [0, 2.8665, 0],
        [0, 0, 2.8665],
      ],
      atoms: [
        { symbol: 'Fe', x: 0, y: 0, z: 0 },
        { symbol: 'Fe', x: 1.43325, y: 1.43325, z: 1.43325 },
      ],
      formula: 'Fe2',
      detectedInfo: { ibrav: 0, bravaisName: 'Cubic I (bcc)', a: 2.8665, b: 2.8665, c: 2.8665, alpha: 90, beta: 90, gamma: 90 },
    },
  },
};

function calculateFormula(atoms: Atom[]): string {
  if (!atoms || atoms.length === 0) return 'pwscf';
  const counts: Record<string, number> = {};
  atoms.forEach((a) => {
    if (a && a.symbol) {
      counts[a.symbol] = (counts[a.symbol] || 0) + 1;
    }
  });
  return (
    Object.entries(counts)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([sym, count]) => (count > 1 ? `${sym}${count}` : sym))
      .join('') || 'pwscf'
  );
}

const App: React.FC = () => {
  const [structure, setStructure] = useState<CrystalStructure | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<string>('si');
  const [params, setParams] = useState<QEParams>(DEFAULT_QE_PARAMS);
  const [isLoading, setIsLoading] = useState(false);
  const [copiedSection, setCopiedSection] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Responsive sidebar and mobile drawer state
  const [isLeftPanelOpen, setIsLeftPanelOpen] = useState(true);
  const [activeLeftTab, setActiveLeftTab] = useState<'settings' | 'model'>('settings');
  const [activeCenterView, setActiveCenterView] = useState<'crystal' | 'bz'>('crystal');
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(false);
  const [activeRightView, setActiveRightView] = useState<RightPanelView>('input');
  const [activeInputTab, setActiveInputTab] = useState<'pw' | 'pp' | 'ph' | 'convergence'>('pw');
  const [calculationResult, setCalculationResult] = useState<CalculationResult | null>(null);
  const [trajectoryPreviewStructure, setTrajectoryPreviewStructure] = useState<CrystalStructure | null>(null);
  const [activeMobileDrawer, setActiveMobileDrawer] = useState<'model' | 'settings' | 'input' | null>(null);

  // Project workspace popover & notifications
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [showIframeNotice, setShowIframeNotice] = useState(false);
  const [saveStatusNotification, setSaveStatusNotification] = useState<{
    message: string;
    detail?: string;
    type: 'success' | 'info' | 'error';
  } | null>(null);
  const notifTimerRef = useRef<number | null>(null);

  const showNotification = useCallback(
    (notif: { message: string; detail?: string; type: 'success' | 'info' | 'error' }, durationMs = 4500) => {
      setSaveStatusNotification(notif);
      if (notifTimerRef.current !== null) window.clearTimeout(notifTimerRef.current);
      notifTimerRef.current = window.setTimeout(() => {
        setSaveStatusNotification(null);
      }, durationMs);
    },
    []
  );

  // Stable structure change handler (zero dependency churn)
  const handleStructureChange = useCallback((newStructure: CrystalStructure) => {
    if (!newStructure) return;

    const newAtoms = newStructure.atoms || [];
    const newFormula = calculateFormula(newAtoms);
    const activeSymbols = Array.from(new Set(newAtoms.map((a) => a.symbol)));

    const detected = detectBravaisLattice(newStructure.lattice, newStructure.detectedInfo?.ibrav);
    const toRad = (deg: number) => (deg * Math.PI) / 180;

    setStructure({
      ...newStructure,
      atoms: newAtoms,
      formula: newFormula,
      detectedInfo: {
        ibrav: newStructure.detectedInfo?.ibrav ?? 0,
        bravaisName: detected.bravaisName,
        a: detected.a,
        b: detected.b,
        c: detected.c,
        alpha: detected.alpha,
        beta: detected.beta,
        gamma: detected.gamma,
      },
    });

    setParams((prev) => {
      if (!prev) return DEFAULT_QE_PARAMS;

      const nextSpecies: Record<string, QESpecies> = {};
      const currentSpecies = prev.atomic_species || {};

      activeSymbols.forEach((sym) => {
        if (currentSpecies[sym]) {
          nextSpecies[sym] = currentSpecies[sym];
        } else {
          nextSpecies[sym] = {
            symbol: sym,
            mass: ELEMENT_MASSES[sym] || 1.0,
            pseudo: getDefaultPseudopotential(sym),
            magnetization: 0,
            hubbard_u: 0,
            hubbard_manifold: '',
          };
        }
      });

      const nextIbrav = prev.system?.ibrav ?? 0;

      return {
        ...prev,
        atomic_species: nextSpecies,
        control: {
          ...(prev.control || {}),
          prefix: newFormula,
        } as any,
        system: {
          ...(prev.system || {}),
          ibrav: nextIbrav,
          nat: newAtoms.length,
          ntyp: activeSymbols.length,
          a: detected.a,
          b: detected.b,
          c: detected.c,
          celldm: detected.celldm,
          cosab: parseFloat(Math.cos(toRad(detected.gamma)).toFixed(6)),
          cosac: parseFloat(Math.cos(toRad(detected.beta)).toFixed(6)),
          cosbc: parseFloat(Math.cos(toRad(detected.alpha)).toFixed(6)),
        } as any,
      };
    });
  }, []);

  // Handle restoring structure & params when user opens/switches a local project folder
  const handleProjectLoaded = useCallback(
    (loaded: LoadedLocalProject, project: StoredProjectEntry) => {
      if (loaded.structure && loaded.structure.atoms.length > 0) {
        if (loaded.params) {
          const detected = detectBravaisLattice(loaded.structure.lattice, loaded.structure.detectedInfo?.ibrav);
          setStructure({
            ...loaded.structure,
            formula: loaded.structure.formula || calculateFormula(loaded.structure.atoms),
            detectedInfo: loaded.structure.detectedInfo || {
              ibrav: 0,
              bravaisName: detected.bravaisName,
              a: detected.a,
              b: detected.b,
              c: detected.c,
              alpha: detected.alpha,
              beta: detected.beta,
              gamma: detected.gamma,
            },
          });
          setParams(loaded.params);
        } else {
          handleStructureChange(loaded.structure);
        }
        setCalculationResult(null);
        setSelectedPreset('custom');
        showNotification({
          message: `Loaded project "${project.name}"`,
          detail: loaded.sourceFile ? `Restored from ${loaded.sourceFile}` : undefined,
          type: 'info',
        });
      }
    },
    [handleStructureChange, showNotification]
  );

  // Centralized Per-Project Local Folder & Continuous Live QE Output Watcher
  const workspace = useProjectWorkspace({
    onProjectLoaded: handleProjectLoaded,
    onNotify: showNotification,
    onIframeBlocked: () => setShowIframeNotice(true),
  });

  // Derive QE inputs with useMemo (eliminates double-render from useState+useEffect)
  const pwOutput = useMemo(() => generateQEInput(structure, params), [structure, params]);
  const ppOutput = useMemo(() => generatePPInput(params), [params]);
  const phOutput = useMemo(() => generatePHInput(params), [params]);
  const convergenceFiles = useMemo(() => generateConvergenceInputs(structure, params), [structure, params]);

  // Debounced Auto-Save to active local project folder when Auto-Save is enabled
  const autoSaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!workspace.autoSaveInputs || workspace.permissionState !== 'granted' || !structure) return;
    if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = window.setTimeout(() => {
      workspace.saveToActiveProject(structure, params, { silent: true });
    }, 1500);
    return () => {
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, [structure, params, workspace.autoSaveInputs, workspace.permissionState, workspace.saveToActiveProject]);

  // Load default silicon structure on startup if no structure loaded
  const loadPresetStructure = useCallback((presetKey: string) => {
    const preset = PRESET_STRUCTURES[presetKey];
    if (!preset) return;
    setSelectedPreset(presetKey);
    const { structure: newStruct } = preset;

    const uniqueSymbols = Array.from(new Set(newStruct.atoms.map((a) => a.symbol)));
    const newSpecies: Record<string, QESpecies> = {};
    uniqueSymbols.forEach((sym) => {
      newSpecies[sym] = {
        symbol: sym,
        mass: ELEMENT_MASSES[sym] || 1.0,
        pseudo: getDefaultPseudopotential(sym),
        magnetization: 0,
        hubbard_u: 0,
        hubbard_manifold: '',
      };
    });

    const detected = detectBravaisLattice(newStruct.lattice, newStruct.detectedInfo?.ibrav);
    const toRad = (deg: number) => (deg * Math.PI) / 180;

    const detectedSystem = {
      ibrav: 0,
      a: detected.a,
      b: detected.b,
      c: detected.c,
      celldm: detected.celldm,
      cosab: parseFloat(Math.cos(toRad(detected.gamma || 90)).toFixed(6)),
      cosac: parseFloat(Math.cos(toRad(detected.beta || 90)).toFixed(6)),
      cosbc: parseFloat(Math.cos(toRad(detected.alpha || 90)).toFixed(6)),
    };

    setStructure({
      ...newStruct,
      detectedInfo: {
        ibrav: 0,
        bravaisName: detected.bravaisName,
        a: detected.a,
        b: detected.b,
        c: detected.c,
        alpha: detected.alpha,
        beta: detected.beta,
        gamma: detected.gamma,
      },
    });
    setParams((prev) => ({
      ...(prev || DEFAULT_QE_PARAMS),
      control: { ...((prev || DEFAULT_QE_PARAMS).control || {}), prefix: newStruct.formula } as any,
      system: {
        ...((prev || DEFAULT_QE_PARAMS).system || {}),
        ...detectedSystem,
      } as any,
      k_points: {
        ...((prev || DEFAULT_QE_PARAMS).k_points || {}),
        values: suggestKPoints(newStruct),
      } as any,
      atomic_species: newSpecies,
      lattice_entry_mode: 'abc',
    }));
    setCalculationResult(null);
  }, []);

  useEffect(() => {
    if (!structure) {
      loadPresetStructure('si');
    }
  }, [structure, loadPresetStructure]);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('File is too large (max 5MB). Please upload a smaller structure file.');
      event.target.value = '';
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsedStructure = tryLocalParse(text, file.name);

      if (!parsedStructure || !parsedStructure.atoms || parsedStructure.atoms.length === 0) {
        const ext = file.name.split('.').pop()?.toLowerCase();
        let hint = 'Supported formats: CIF (.cif), XYZ (.xyz), VASP (POSCAR/CONTCAR/.vasp), XCrySDen (.xsf), PDB (.pdb), or Quantum ESPRESSO (.in/.pw).';
        if (ext === 'cif') hint = 'Ensure this is a valid .cif file with _cell_length and _atom_site sections.';
        else if (ext === 'vasp' || file.name.toLowerCase().includes('poscar')) hint = 'Ensure the POSCAR/CONTCAR file has valid lattice vectors and atomic coordinates.';
        else if (ext === 'xsf') hint = 'Ensure the XSF file contains PRIMVEC/PRIMCOORD or ATOMS sections.';
        throw new Error(`Could not parse structure file. ${hint}`);
      }

      const suggestedK = suggestKPoints(parsedStructure);
      const uniqueSymbols = Array.from(new Set(parsedStructure.atoms.map((a) => a.symbol)));
      const newSpecies: Record<string, QESpecies> = {};
      uniqueSymbols.forEach((sym) => {
        newSpecies[sym] = {
          symbol: sym,
          mass: ELEMENT_MASSES[sym] || 1.0,
          pseudo: getDefaultPseudopotential(sym),
          magnetization: 0,
          hubbard_u: 0,
          hubbard_manifold: '',
        };
      });

      const detected = detectBravaisLattice(parsedStructure.lattice, parsedStructure.detectedInfo?.ibrav);
      const toRad = (deg: number) => (deg * Math.PI) / 180;

      setStructure({
        ...parsedStructure,
        detectedInfo: {
          ibrav: 0,
          bravaisName: detected.bravaisName,
          a: detected.a,
          b: detected.b,
          c: detected.c,
          alpha: detected.alpha,
          beta: detected.beta,
          gamma: detected.gamma,
        },
      });
      setParams((prev) => ({
        ...(prev || DEFAULT_QE_PARAMS),
        control: { ...((prev || DEFAULT_QE_PARAMS).control || {}), prefix: parsedStructure.formula } as any,
        system: {
          ...((prev || DEFAULT_QE_PARAMS).system || {}),
          ibrav: 0,
          a: detected.a,
          b: detected.b,
          c: detected.c,
          celldm: detected.celldm,
          cosab: parseFloat(Math.cos(toRad(detected.gamma || 90)).toFixed(6)),
          cosac: parseFloat(Math.cos(toRad(detected.beta || 90)).toFixed(6)),
          cosbc: parseFloat(Math.cos(toRad(detected.alpha || 90)).toFixed(6)),
        } as any,
        k_points: {
          ...((prev || DEFAULT_QE_PARAMS).k_points || {}),
          values: suggestedK,
        } as any,
        atomic_species: newSpecies,
        lattice_entry_mode: 'abc',
      }));
      setCalculationResult(null);
      setSelectedPreset('custom');
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to parse file.');
    } finally {
      setIsLoading(false);
      event.target.value = '';
    }
  };

  const copyToClipboard = useCallback((text: string, section: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedSection(section);
    window.setTimeout(() => setCopiedSection(null), 2000);
  }, []);

  // Apply selected high-symmetry k-path from the 3D Brillouin Zone (SeeK-path) studio
  const handleApplyBandPath = useCallback(
    (kPoints: KPoint[], switchToBands: boolean, openInputPanel = true) => {
      if (!kPoints || kPoints.length === 0) return;
      setParams((prev) => ({
        ...prev,
        control: {
          ...prev.control,
          ...(switchToBands ? { calculation: 'bands' as const } : {}),
        },
        k_points: {
          ...prev.k_points,
          type: 'crystal_b',
          points: kPoints,
        },
      }));
      if (openInputPanel) {
        setActiveInputTab('pw');
        setActiveRightView('input');
        setIsRightPanelOpen(true);
      }
      const pathLabels = kPoints.map((p) => p.label).filter(Boolean).join('→');
      showNotification({
        message: 'Band structure k-path applied to QE Input!',
        detail: `${switchToBands ? "calculation = 'bands', " : ''}K_POINTS crystal_b (${kPoints.length} nodes${pathLabels ? `: ${pathLabels}` : ''})`,
        type: 'success',
      });
    },
    [showNotification]
  );

  const handleDownloadInput = useCallback(
    (text: string, type: string, customFilename?: string) => {
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const prefix = params?.control?.prefix || structure?.formula || 'pwscf';
      const calculation = params?.control?.calculation || 'scf';
      const filename = customFilename || (type === 'pw' ? `${calculation}.${prefix}.in` : `${type}.${prefix}.in`);
      link.download = filename;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    },
    [params?.control?.prefix, params?.control?.calculation, structure?.formula]
  );

  const executeWebDownloadSave = useCallback(
    async (
      activeStruct: CrystalStructure,
      prefix: string,
      calculation: string,
      chosenDir: string,
      updatedParams: QEParams,
      inputContent: string,
      ppContent: string,
      phContent: string
    ) => {
      const inputFileName = `${calculation}.${prefix}.in`;
      const projectData = {
        app: 'SEAL Quantum ESPRESSO Studio',
        version: '1.2',
        savedAt: new Date().toISOString(),
        projectFolder: chosenDir,
        directoryName: chosenDir,
        calculation,
        prefix,
        outdir: './',
        formula: activeStruct.formula || prefix,
        structure: activeStruct,
        params: updatedParams,
        inputFileName,
      };
      const projectJson = JSON.stringify(projectData, null, 2);
      const bashScriptContent = `#!/bin/bash\n# Quantum ESPRESSO MPI execution script\n# Working directory: ${chosenDir}\n# Output directory (outdir): ./\n# Calculation type: ${calculation}\n\nexport OMP_NUM_THREADS=2\nmpirun -np 4 pw.x -in ${inputFileName} > ${calculation}.${prefix}.out\n\necho "Finished QE ${calculation} calculation for ${prefix}."\n`;

      try {
        const zipBlob = await createRunDirectoryZip({
          prefix,
          workDir: chosenDir,
          pwInContent: inputContent,
          bashScriptContent,
          calculationType: calculation,
          projectJsonContent: projectJson,
          ppContent,
          phContent,
          convergenceFiles: params?.system?.convergence_test?.enabled ? convergenceFiles : undefined,
        });

        const zipUrl = URL.createObjectURL(zipBlob);
        const zipLink = document.createElement('a');
        zipLink.download = `${chosenDir}.zip`;
        zipLink.href = zipUrl;
        document.body.appendChild(zipLink);
        zipLink.click();
        document.body.removeChild(zipLink);
        URL.revokeObjectURL(zipUrl);
      } catch (zipErr) {
        console.warn('Could not generate zip bundle:', zipErr);
      }

      setParams(updatedParams);
      showNotification({
        message: `Project archive downloaded ("${chosenDir}.zip")`,
        detail: `Contains ${inputFileName}, pw.in, pp.in, ph.in, run_mpi.sh & seal_project.json.`,
        type: 'success',
      });
    },
    [params?.system?.convergence_test?.enabled, convergenceFiles, showNotification]
  );

  const handleSaveAs = useCallback(async () => {
    const activeStructure = structure || PRESET_STRUCTURES['si'].structure;
    if (!structure) setStructure(activeStructure);

    const prefix = params?.control?.prefix || activeStructure.formula || 'pwscf';
    const calculation = params?.control?.calculation || 'scf';
    const targetProjectFolderName = `qe_${prefix}_${calculation}`;

    if (isFileSystemAccessSupported()) {
      const res = await workspace.createNewProjectFolder(activeStructure, params);
      if (res.success) {
        if (res.updatedParams) setParams(res.updatedParams);
        return;
      }
    }

    const fallbackParams: QEParams = {
      ...params,
      control: {
        ...(params.control || {}),
        calculation,
        outdir: './',
        prefix,
      } as any,
    };
    await executeWebDownloadSave(
      activeStructure,
      prefix,
      calculation,
      targetProjectFolderName,
      fallbackParams,
      generateQEInput(activeStructure, fallbackParams),
      generatePPInput(fallbackParams),
      generatePHInput(fallbackParams)
    );
  }, [structure, params, workspace, executeWebDownloadSave]);

  const handleSave = useCallback(async () => {
    const activeStructure = structure || PRESET_STRUCTURES['si'].structure;
    if (!structure) setStructure(activeStructure);

    if (workspace.activeProject?.dirHandle) {
      const res = await workspace.saveToActiveProject(activeStructure, params);
      if (res.saved) {
        if (res.updatedParams) setParams(res.updatedParams);
        return;
      }
    }

    await handleSaveAs();
  }, [structure, params, workspace, handleSaveAs]);

  // Keyboard shortcuts: Ctrl+S / Cmd+S to save, Escape to close dialogs
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        handleSave();
      }
      if (e.key === 'Escape') {
        if (showIframeNotice) setShowIframeNotice(false);
        if (showProjectMenu) setShowProjectMenu(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, showIframeNotice, showProjectMenu]);

  // Check if any watched .out file is actively running
  const hasLiveRunningCalc = useMemo(() => {
    for (const p of workspace.parsedMap.values()) {
      if (p.isRunning) return true;
    }
    return false;
  }, [workspace.parsedMap]);

  const rightPanelCommonProps = {
    activeView: activeRightView,
    onViewChange: setActiveRightView,
    activeInputTab,
    onActiveInputTabChange: setActiveInputTab,
    structure,
    params,
    onParamsChange: setParams,
    pwOutput,
    ppOutput,
    phOutput,
    onDownloadInput: handleDownloadInput,
    onCopyText: copyToClipboard,
    copiedSection,
    calculationResult,
    onCalculationComplete: setCalculationResult,
    onTrajectoryFramePreview: setTrajectoryPreviewStructure,
    onApplyStructureToEditor: handleStructureChange,
    onSaveAs: handleSaveAs,
    onSave: handleSave,
    activeFolderLabel: workspace.activeFolderLabel,
    permissionState: workspace.permissionState,
    isLiveWatching: workspace.isLiveWatching,
    onToggleLiveWatching: () => workspace.setIsLiveWatching((v) => !v),
    isScanning: workspace.isScanning,
    lastSyncedAt: workspace.lastSyncedAt,
    folderFiles: workspace.folderFiles,
    parsedMap: workspace.parsedMap,
    selectedFilePath: workspace.selectedFilePath,
    onSelectFilePath: workspace.setSelectedFilePath,
    onOpenProjectFolder: workspace.openLocalProjectFolder,
    onReconnectFolder: workspace.reconnectActiveFolder,
    onRefreshFolder: () => workspace.scanActiveFolder({ forceFull: true }),
    onFallbackFolderFiles: workspace.loadFallbackFolderFiles,
    onManualOutFiles: workspace.addManualOutFiles,
    isDesktop: workspace.isDesktop,
    onEnsureProjectSavedForRun: async (execOpts?: {
      mpiCores?: number;
      ompThreads?: number;
      pwPath?: string;
      mpiExecutable?: string;
    }) => {
      const activeStructure = structure || PRESET_STRUCTURES['si'].structure;
      if (!structure) setStructure(activeStructure);
      if (workspace.activeProject) {
        const res = await workspace.saveToActiveProject(activeStructure, params, {
          silent: true,
          ...execOpts,
        });
        if (res.updatedParams) setParams(res.updatedParams);
        return workspace.activeProject.fullPath;
      }
      const created = await workspace.createNewProjectFolder(activeStructure, params, execOpts);
      if (created.updatedParams) setParams(created.updatedParams);
      return created.folderPath || null;
    },
  };

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-full bg-primary-dark text-slate-900 font-sans overflow-hidden">
      {/* Top Header - Fixed left Brand + Model/Settings group (zero overlap with left panel) */}
      <header className="h-14 md:h-16 flex-none border-b border-slate-200/80 bg-white flex items-center justify-between gap-2 px-2.5 sm:px-3 md:px-4 z-30 shadow-sm relative">
        {/* Left Zone: Compact Brand + Model/Settings Toolbar Toggle (Never overlaps left panel) */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 md:w-9 md:h-9 bg-teal-600 rounded-lg flex items-center justify-center text-white font-bold text-sm sm:text-base md:text-lg shadow-md shadow-teal-600/20 shrink-0">
              S
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="font-extrabold text-sm sm:text-base lg:text-lg tracking-tight text-slate-900 leading-none">
                  Seal
                </h1>
                {workspace.isDesktop && (
                  <span className="hidden sm:inline text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200">
                    Desktop
                  </span>
                )}
              </div>
              <span className="hidden xl:block text-[10px] text-slate-500 font-medium leading-none mt-0.5">
                Quantum ESPRESSO Studio
              </span>
            </div>
          </div>

          <div className="h-6 w-px bg-slate-200 hidden md:block shrink-0" />

          {/* Desktop Model & Settings Segmented Toggle — anchored cleanly in the top toolbar */}
          <div
            className="hidden md:flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200 shrink-0"
            role="group"
            aria-label="Left workspace panel"
          >
            <button
              onClick={() => {
                if (isLeftPanelOpen && activeLeftTab === 'model') {
                  setIsLeftPanelOpen(false);
                } else {
                  setIsLeftPanelOpen(true);
                  setActiveLeftTab('model');
                }
              }}
              className={`h-8 flex items-center gap-1.5 px-2.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                isLeftPanelOpen && activeLeftTab === 'model'
                  ? 'bg-white text-teal-700 shadow-xs ring-1 ring-slate-200/80 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
              title="Toggle Structure Modelling Panel"
            >
              <Compass size={14} className="text-teal-600 shrink-0" />
              <span>Model</span>
            </button>

            <button
              onClick={() => {
                if (isLeftPanelOpen && activeLeftTab === 'settings') {
                  setIsLeftPanelOpen(false);
                } else {
                  setIsLeftPanelOpen(true);
                  setActiveLeftTab('settings');
                }
              }}
              className={`h-8 flex items-center gap-1.5 px-2.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                isLeftPanelOpen && activeLeftTab === 'settings'
                  ? 'bg-white text-teal-700 shadow-xs ring-1 ring-slate-200/80 font-bold'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
              title="Toggle QE Settings & Configuration Panel"
            >
              <SlidersHorizontal size={14} className="text-teal-600 shrink-0" />
              <span>Settings</span>
            </button>
          </div>
        </div>

        {/* Right Zone: Scroll-safe flex container (ml-auto inside justify-start never clips left items) */}
        <div className="flex-1 min-w-0 flex items-center overflow-x-auto custom-scrollbar">
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0 py-0.5">

          {/* Group 2: Structure Source */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="h-8 sm:h-9 flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200/80 px-2 sm:px-2.5 rounded-lg border border-slate-200 transition-colors">
              <Box size={14} className="text-teal-600 shrink-0" />
              <select
                className="bg-transparent text-xs font-semibold text-slate-800 focus:outline-none cursor-pointer pr-1 max-w-[95px] sm:max-w-[130px] lg:max-w-[165px] xl:max-w-none"
                onChange={(e) => {
                  if (e.target.value !== 'custom') loadPresetStructure(e.target.value);
                }}
                value={selectedPreset}
                aria-label="Select preset structure"
              >
                {selectedPreset === 'custom' && (
                  <option value="custom" disabled>
                    Custom ({structure?.formula || 'Loaded'})
                  </option>
                )}
                {Object.entries(PRESET_STRUCTURES).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <label
              className={`h-8 sm:h-9 cursor-pointer flex items-center justify-center gap-1.5 px-2.5 sm:px-3 rounded-lg font-semibold text-xs transition-all shadow-xs shrink-0 ${
                isLoading
                  ? 'bg-slate-200 cursor-not-allowed text-slate-400'
                  : 'bg-teal-600 hover:bg-teal-700 text-white shadow-teal-600/20 active:scale-95'
              }`}
            >
              {isLoading ? <Loader2 className="animate-spin" size={14} /> : <FileUp size={14} />}
              <span className="hidden xl:inline">{isLoading ? 'Analyzing...' : 'Import (.cif, .xyz)'}</span>
              <span className="inline xl:hidden">{isLoading ? '...' : 'Import'}</span>
              <input
                type="file"
                accept=".cif,.xsf,.xyz,.vasp,.poscar,.contcar,.in,.pw,.pwi,.pdb,.json,.txt"
                className="hidden"
                onChange={handleFileUpload}
                disabled={isLoading}
              />
            </label>
          </div>

          <div className="h-5 w-px bg-slate-200 hidden md:block shrink-0" />

          {/* Group 3: Right Panel Views (Desktop) + Project Folder + Save */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => {
                if (isRightPanelOpen && activeRightView === 'input') {
                  setIsRightPanelOpen(false);
                } else {
                  setIsRightPanelOpen(true);
                  setActiveRightView('input');
                }
              }}
              className={`h-9 hidden md:flex items-center gap-1.5 px-2.5 lg:px-3 rounded-lg text-xs font-semibold transition-all border cursor-pointer ${
                isRightPanelOpen && activeRightView === 'input'
                  ? 'bg-teal-50 border-teal-500/50 text-teal-700 shadow-xs ring-1 ring-teal-500/20'
                  : 'bg-slate-100 hover:bg-slate-200/80 border-slate-200 text-slate-700'
              }`}
              title="Toggle Input Files Panel (pw.x, pp.x, ph.x, convergence)"
            >
              <FileCode size={15} className="text-teal-600 shrink-0" />
              <span className="hidden xl:inline">Input Files</span>
              <span className="inline xl:hidden">Input</span>
              {params?.system?.convergence_test?.enabled && convergenceFiles.length > 0 && (
                <span className="text-[10px] font-mono text-amber-800 bg-amber-100 border border-amber-300 px-1.5 rounded font-bold uppercase hidden xl:inline-flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  {convergenceFiles.length}
                </span>
              )}
            </button>

            <button
              onClick={() => {
                if (isRightPanelOpen && activeRightView === 'run') {
                  setIsRightPanelOpen(false);
                } else {
                  setIsRightPanelOpen(true);
                  setActiveRightView('run');
                }
              }}
              className={`h-9 hidden md:flex items-center gap-1.5 px-2.5 lg:px-3 rounded-lg text-xs font-semibold transition-all border cursor-pointer ${
                isRightPanelOpen && activeRightView === 'run'
                  ? 'bg-teal-50 border-teal-500/50 text-teal-700 shadow-xs ring-1 ring-teal-500/20'
                  : 'bg-slate-100 hover:bg-slate-200/80 border-slate-200 text-slate-700'
              }`}
              title="Open MPI & OpenMP Calculation Runner"
            >
              <Play size={14} className="text-teal-600 shrink-0" />
              <span>Run</span>
            </button>

            <button
              onClick={() => {
                if (isRightPanelOpen && activeRightView === 'results') {
                  setIsRightPanelOpen(false);
                } else {
                  setIsRightPanelOpen(true);
                  setActiveRightView('results');
                }
              }}
              className={`h-9 hidden md:flex items-center gap-1.5 px-2.5 lg:px-3 rounded-lg text-xs font-semibold transition-all border cursor-pointer ${
                isRightPanelOpen && activeRightView === 'results'
                  ? 'bg-teal-50 border-teal-500/50 text-teal-700 shadow-xs ring-1 ring-teal-500/20'
                  : 'bg-slate-100 hover:bg-slate-200/80 border-slate-200 text-slate-700'
              }`}
              title="Open Live Calculation Results Dashboard"
            >
              <BarChart3 size={14} className="text-teal-600 shrink-0" />
              <span>Results</span>
              {hasLiveRunningCalc ? (
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
              ) : calculationResult || workspace.folderFiles.length > 0 ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              ) : null}
            </button>

            {/* Per-Project Local Folder Switcher Button */}
            <button
              onClick={() => setShowProjectMenu((v) => !v)}
              className={`h-8 sm:h-9 flex items-center gap-1.5 px-2 sm:px-2.5 rounded-lg text-xs font-semibold transition-all border cursor-pointer ${
                workspace.permissionState === 'granted' || workspace.permissionState === 'readonly'
                  ? 'bg-emerald-50 hover:bg-emerald-100/80 border-emerald-300 text-emerald-800'
                  : workspace.permissionState === 'prompt'
                  ? 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-800'
                  : 'bg-slate-100 hover:bg-slate-200/80 border-slate-200 text-slate-700'
              }`}
              title={
                workspace.activeFolderLabel
                  ? `Active Project Folder: ${workspace.activeFolderLabel}`
                  : 'Link or create a local project folder (Read/Write & Live .out Sync)'
              }
            >
              {workspace.permissionState === 'granted' || workspace.permissionState === 'readonly' ? (
                <FolderCheck size={14} className="text-emerald-600 shrink-0" />
              ) : (
                <FolderOpen size={14} className="text-teal-600 shrink-0" />
              )}
              <span className="hidden lg:inline max-w-[115px] truncate">
                {workspace.activeProject?.name || 'Project Folder'}
              </span>
              {(workspace.permissionState === 'granted' || workspace.permissionState === 'readonly') &&
                workspace.isLiveWatching && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                )}
              <ChevronDown size={12} className="opacity-60 shrink-0" />
            </button>

            {/* Quick Save Button */}
            <button
              onClick={handleSave}
              className="h-8 sm:h-9 flex items-center gap-1.5 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all border bg-slate-100 hover:bg-slate-200/80 border-slate-200 text-slate-700 cursor-pointer"
              title={
                workspace.activeFolderLabel
                  ? `Quick Save to ${workspace.activeFolderLabel} (Ctrl+S)`
                  : 'Save Project Folder to PC (Ctrl+S)'
              }
            >
              <Save size={14} className="text-teal-600 shrink-0" />
              <span className="hidden lg:inline">Save</span>
            </button>

            {/* Download Windows Desktop App CTA (shown only in Web Browser mode) */}
            {!workspace.isDesktop && (
              <a
                href={WINDOWS_INSTALLER_RELEASE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden xl:flex h-9 items-center gap-1.5 px-2.5 rounded-lg text-xs font-semibold transition-all border bg-slate-900 hover:bg-slate-800 border-slate-900 text-white shadow-xs shrink-0"
                title="Download Seal Desktop for Windows (.exe) to execute Quantum ESPRESSO directly from the command line"
              >
                <MonitorDown size={14} className="text-teal-400 shrink-0" />
                <span>Windows App</span>
              </a>
            )}
          </div>

          {errorMsg && (
            <div className="flex flex-col items-end gap-0.5 max-w-xs shrink-0">
              <div className="text-red-700 text-[10px] bg-red-50 px-2 py-1 rounded border border-red-200 shadow-sm leading-tight">
                {errorMsg}
              </div>
              <button onClick={() => setErrorMsg(null)} className="text-[9px] text-slate-500 hover:text-slate-700">
                Dismiss
              </button>
            </div>
          )}
          </div>
        </div>

        {/* Per-Project Local Folder Workspace Popover */}
        {showProjectMenu && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowProjectMenu(false)} />
            <div className="fixed top-14 md:top-16 right-2 sm:right-4 z-50 w-[calc(100vw-1rem)] max-w-sm bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden text-xs">
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <HardDrive size={15} className="text-teal-600" />
                  <span className="font-extrabold text-slate-900">Local Project Folder</span>
                </div>
                <button
                  onClick={() => setShowProjectMenu(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="p-3 space-y-3">
                {/* Active Project Banner */}
                {workspace.activeProject ? (
                  <div
                    className={`p-2.5 rounded-xl border space-y-2 ${
                      workspace.permissionState === 'prompt'
                        ? 'bg-amber-50 border-amber-200'
                        : 'bg-emerald-50/70 border-emerald-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-slate-900 truncate">
                          {workspace.activeProject.fullPath}
                        </div>
                        <div className="text-[10px] text-slate-600 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>
                            {workspace.permissionState === 'granted'
                              ? 'Read & Write active'
                              : workspace.permissionState === 'readonly'
                              ? 'Read-only active'
                              : 'Permission needed after reload'}
                          </span>
                          {workspace.folderFiles.length > 0 && (
                            <span className="font-mono bg-white px-1.5 py-0.2 rounded border border-slate-200 text-teal-700">
                              {workspace.folderFiles.length} .out
                            </span>
                          )}
                        </div>
                      </div>
                      {workspace.permissionState === 'prompt' && (
                        <button
                          onClick={async () => {
                            await workspace.reconnectActiveFolder();
                          }}
                          className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[10px] font-bold shrink-0 cursor-pointer"
                        >
                          Reconnect
                        </button>
                      )}
                    </div>

                    {/* Live Watch & Auto-Save Switches */}
                    <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-black/5">
                      <button
                        onClick={() => workspace.setIsLiveWatching((v) => !v)}
                        className={`px-2 py-1.5 rounded-lg border text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          workspace.isLiveWatching
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-600 border-slate-200'
                        }`}
                      >
                        <Radio size={11} />
                        <span>Live .out: {workspace.isLiveWatching ? 'ON' : 'OFF'}</span>
                      </button>

                      <button
                        onClick={() => workspace.setAutoSaveInputs((v) => !v)}
                        className={`px-2 py-1.5 rounded-lg border text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          workspace.autoSaveInputs
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'bg-white text-slate-600 border-slate-200'
                        }`}
                      >
                        <Save size={11} />
                        <span>Auto-Save: {workspace.autoSaveInputs ? 'ON' : 'OFF'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 leading-relaxed">
                    Link a local folder for each QE project to read/write input files directly and live-track energy &amp; optimization steps as <code className="font-mono text-teal-700">.out</code> files are generated.
                  </div>
                )}

                {/* Primary Folder Actions */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={async () => {
                      setShowProjectMenu(false);
                      await workspace.openLocalProjectFolder();
                    }}
                    className="py-2 px-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-[11px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderOpen size={13} />
                    <span>Open Folder</span>
                  </button>

                  <button
                    onClick={async () => {
                      setShowProjectMenu(false);
                      await handleSaveAs();
                    }}
                    className="py-2 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-xl font-bold text-[11px] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderPlus size={13} className="text-teal-600" />
                    <span>New Project</span>
                  </button>
                </div>

                {workspace.activeProject && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={async () => {
                        await handleSave();
                      }}
                      className="flex-1 py-1.5 px-2.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-semibold text-slate-700 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Save size={12} className="text-teal-600" />
                      <span>Write Inputs Now</span>
                    </button>
                    <button
                      onClick={() => workspace.scanActiveFolder({ forceFull: true })}
                      className="py-1.5 px-2.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-semibold text-slate-700 flex items-center justify-center gap-1 cursor-pointer"
                      title="Rescan .out files now"
                    >
                      <RefreshCw size={12} className={workspace.isScanning ? 'animate-spin text-teal-600' : 'text-teal-600'} />
                      <span>Scan</span>
                    </button>
                  </div>
                )}

                {/* Recent Per-Project Local Folders */}
                {workspace.recentProjects.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-100">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                      Project Folders ({workspace.recentProjects.length})
                    </div>
                    <div className="max-h-40 overflow-y-auto custom-scrollbar space-y-1">
                      {workspace.recentProjects.map((proj) => {
                        const isActive = workspace.activeProject?.id === proj.id;
                        return (
                          <div
                            key={proj.id}
                            className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border transition-colors ${
                              isActive
                                ? 'bg-teal-50 border-teal-200 text-teal-900'
                                : 'bg-white border-slate-100 hover:bg-slate-50 text-slate-700'
                            }`}
                          >
                            <button
                              onClick={async () => {
                                setShowProjectMenu(false);
                                if (!isActive) {
                                  await workspace.switchToRecentProject(proj.id);
                                } else if (workspace.permissionState === 'prompt') {
                                  await workspace.reconnectActiveFolder();
                                }
                              }}
                              className="flex-1 text-left min-w-0 flex items-center gap-1.5 cursor-pointer"
                            >
                              <FolderCheck
                                size={13}
                                className={isActive ? 'text-teal-600 shrink-0' : 'text-slate-400 shrink-0'}
                              />
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-[11px] truncate">{proj.name}</div>
                                <div className="text-[9px] text-slate-400 truncate">
                                  {[proj.formula, proj.calculation?.toUpperCase(), proj.parentName]
                                    .filter(Boolean)
                                    .join(' · ') || proj.fullPath}
                                </div>
                              </div>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                workspace.unlinkProject(proj.id);
                              }}
                              className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 shrink-0 cursor-pointer"
                              title="Remove from list (does not delete files on disk)"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </header>

      {/* Main Full-Height Workspace Area */}
      <div className="flex-1 flex flex-row min-h-0 overflow-hidden relative">
        {/* Desktop Left Sidebar */}
        {isLeftPanelOpen && (
          <div className="hidden md:flex w-56 lg:w-64 xl:w-72 2xl:w-80 flex-shrink-0 z-20 shadow-xl border-r border-slate-200">
            {activeLeftTab === 'model' ? (
              <ModellingPanel structure={structure} onStructureChange={handleStructureChange} />
            ) : (
              <SettingsPanel
                params={params}
                onChange={setParams}
                structure={structure}
                onStructureChange={handleStructureChange}
                onOpenBrillouinZone={() => setActiveCenterView('bz')}
              />
            )}
          </div>
        )}

        {/* Main Center Canvas (Real-Space Crystal 3D OR Interactive 3D Brillouin Zone / SeeK-path) */}
        <div className="flex-1 relative w-full h-full min-w-0">
          {activeCenterView === 'bz' ? (
            <BrillouinZoneViewer
              structure={structure}
              params={params}
              onApplyBandPath={handleApplyBandPath}
              onBackToCrystal={() => setActiveCenterView('crystal')}
            />
          ) : (
            <StructureViewer
              structure={
                trajectoryPreviewStructure && isRightPanelOpen && activeRightView === 'results'
                  ? trajectoryPreviewStructure
                  : structure
              }
              params={params}
              onStructureChange={handleStructureChange}
              onOpenBrillouinZone={() => setActiveCenterView('bz')}
            />
          )}
        </div>

        {/* Desktop Right Sidebar */}
        {isRightPanelOpen && (
          <div className="hidden md:flex flex-shrink-0 z-20 h-full">
            <RightPanel
              isOpen={isRightPanelOpen}
              onClose={() => setIsRightPanelOpen(false)}
              {...rightPanelCommonProps}
            />
          </div>
        )}
      </div>

      {/* Floating Notification Toast */}
      {saveStatusNotification && (
        <div className="fixed top-16 right-4 z-50 flex items-start gap-2.5 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-2xl border border-teal-500/40 text-xs max-w-sm">
          {saveStatusNotification.type === 'error' ? (
            <AlertCircle size={18} className="text-rose-400 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 size={18} className="text-teal-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <div className="font-bold text-white text-xs">{saveStatusNotification.message}</div>
            {saveStatusNotification.detail && (
              <div className="text-[11px] text-teal-200/90 font-mono mt-0.5 leading-snug">
                {saveStatusNotification.detail}
              </div>
            )}
          </div>
          <button
            onClick={() => setSaveStatusNotification(null)}
            className="text-slate-400 hover:text-white p-0.5 -mr-1"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Mobile Navigation Bottom Bar (Always reachable above/below drawers so zero duplicate tabs are needed) */}
      <div className="md:hidden grid grid-cols-6 gap-0.5 bg-white border-t border-slate-200 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] px-1.5 z-50 shadow-lg flex-shrink-0">
        <button
          onClick={() => setActiveMobileDrawer(null)}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === null ? 'text-teal-600 bg-teal-50' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Eye size={17} />
          <span className="truncate">3D View</span>
        </button>

        <button
          onClick={() => setActiveMobileDrawer(activeMobileDrawer === 'model' ? null : 'model')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === 'model' ? 'text-teal-600 bg-teal-50' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Compass size={17} />
          <span className="truncate">Model</span>
        </button>

        <button
          onClick={() => setActiveMobileDrawer(activeMobileDrawer === 'settings' ? null : 'settings')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === 'settings' ? 'text-teal-600 bg-teal-50' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <SlidersHorizontal size={17} />
          <span className="truncate">Config</span>
        </button>

        <button
          onClick={() => {
            if (activeMobileDrawer === 'input' && activeRightView === 'input') {
              setActiveMobileDrawer(null);
            } else {
              setActiveMobileDrawer('input');
              setActiveRightView('input');
            }
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === 'input' && activeRightView === 'input'
              ? 'text-teal-600 bg-teal-50'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileCode size={17} />
          <span className="truncate">Input</span>
        </button>

        <button
          onClick={() => {
            if (activeMobileDrawer === 'input' && activeRightView === 'run') {
              setActiveMobileDrawer(null);
            } else {
              setActiveMobileDrawer('input');
              setActiveRightView('run');
            }
          }}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === 'input' && activeRightView === 'run'
              ? 'text-teal-600 bg-teal-50'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Play size={17} />
          <span className="truncate">Run</span>
        </button>

        <button
          onClick={() => {
            if (activeMobileDrawer === 'input' && activeRightView === 'results') {
              setActiveMobileDrawer(null);
            } else {
              setActiveMobileDrawer('input');
              setActiveRightView('results');
            }
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold py-1 rounded-lg transition-colors ${
            activeMobileDrawer === 'input' && activeRightView === 'results'
              ? 'text-teal-600 bg-teal-50'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BarChart3 size={17} />
          <span className="truncate">Results</span>
          {hasLiveRunningCalc && (
            <span className="absolute top-1 right-2 w-2 h-2 rounded-full bg-amber-500 animate-ping" />
          )}
        </button>
      </div>

      {/* Mobile Model Drawer Overlay (Positioned above bottom nav bar) */}
      {activeMobileDrawer === 'model' && (
        <div
          className="md:hidden fixed inset-x-0 top-0 bottom-[58px] z-40 bg-black/50 backdrop-blur-xs flex flex-col justify-end"
          onClick={() => setActiveMobileDrawer(null)}
        >
          <div
            className="bg-white rounded-t-2xl max-h-[85%] h-[85%] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2">
                <Compass size={18} className="text-teal-600" />
                <h3 className="font-bold text-slate-900 text-sm">Structure Modelling</h3>
              </div>
              <button
                onClick={() => setActiveMobileDrawer(null)}
                className="p-1 rounded-full hover:bg-slate-200 text-slate-500 hover:text-slate-800 transition-colors"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <ModellingPanel structure={structure} onStructureChange={handleStructureChange} />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Settings Drawer Overlay */}
      {activeMobileDrawer === 'settings' && (
        <div
          className="md:hidden fixed inset-x-0 top-0 bottom-[58px] z-40 bg-black/50 backdrop-blur-xs flex flex-col justify-end"
          onClick={() => setActiveMobileDrawer(null)}
        >
          <div
            className="bg-white rounded-t-2xl max-h-[85%] h-[85%] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2">
                <Settings size={18} className="text-teal-600" />
                <h3 className="font-bold text-slate-900 text-sm">QE Settings &amp; Parameters</h3>
              </div>
              <button
                onClick={() => setActiveMobileDrawer(null)}
                className="p-1 rounded-full hover:bg-slate-200 text-slate-500 hover:text-slate-800 transition-colors"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <SettingsPanel
                params={params}
                onChange={setParams}
                structure={structure}
                onStructureChange={handleStructureChange}
                onOpenBrillouinZone={() => {
                  setActiveCenterView('bz');
                  setActiveMobileDrawer(null);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Input / Run / Results Drawer Overlay */}
      {activeMobileDrawer === 'input' && (
        <div
          className="md:hidden fixed inset-x-0 top-0 bottom-[58px] z-40 bg-black/50 backdrop-blur-xs flex flex-col justify-end"
          onClick={() => setActiveMobileDrawer(null)}
        >
          <div
            className="bg-white rounded-t-2xl max-h-[88%] h-[88%] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <RightPanel
              isOpen={true}
              onClose={() => setActiveMobileDrawer(null)}
              {...rightPanelCommonProps}
            />
          </div>
        </div>
      )}

      {/* Native Directory Standalone Access Dialog */}
      {showIframeNotice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIframeNotice(false);
          }}
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center border border-teal-100 shrink-0">
                  <HardDrive size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-base text-slate-900">Native Directory Access</h3>
                  <span className="text-[11px] text-slate-500">Browser Permissions Notice</span>
                </div>
              </div>
              <button
                onClick={() => setShowIframeNotice(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Modern browsers allow web applications to directly pick a directory and read/write project files on your PC disk, but require running in a top-level browser tab rather than an embedded preview frame.
            </p>

            <div className="bg-teal-50/80 border border-teal-200 rounded-xl p-3 text-xs text-teal-950 space-y-1.5">
              <div className="font-bold flex items-center gap-1.5 text-teal-800">
                <FolderCheck size={14} />
                <span>Direct PC Folder Read/Write &amp; Live Tracking</span>
              </div>
              <p className="text-[11px] text-teal-700 leading-snug">
                Opening Seal in a standalone tab allows you to link a local folder per project, write input files directly, and live-monitor QE <code className="font-mono">.out</code> files as they run.
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 px-4 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 shadow-sm transition-all"
              >
                <ExternalLink size={15} />
                <span>Open in Standalone Tab</span>
              </a>
              <button
                onClick={() => setShowIframeNotice(false)}
                className="w-full py-2 px-3 text-xs text-slate-500 hover:text-slate-800 font-semibold text-center"
              >
                Continue with Direct File Downloads
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
