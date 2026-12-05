import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X, FileCode, Play, Square, BarChart3, Download, Copy, Check, Terminal,
  Cpu, RotateCw, CheckCircle2, Layers, FileText, ChevronRight, ChevronDown,
  FolderOpen, FolderCheck, HardDrive, FolderDown, FileArchive, RefreshCw,
  Activity, MonitorDown, ExternalLink, AlertTriangle, Trash2
} from 'lucide-react';
import JSZip from 'jszip';
import { CrystalStructure, QEParams, RightPanelView, CalculationResult } from '../types';
import {
  generateCompleteCalculationResult,
  generateLocalMPIScript,
  createRunDirectoryZip,
} from '../utils/qeRunner';
import {
  generateConvergenceInputs,
  generateConvergenceBatchScript,
  ConvergenceFileInfo,
} from '../utils/qeGenerator';
import { ParsedQELogData } from '../utils/qeParser';
import { LocalOutFileEntry } from '../utils/nativeFileSystem';
import { FolderPermissionState } from '../hooks/useProjectWorkspace';
import {
  getDesktopAPI,
  ExecutionShell,
  DesktopEnvironmentInfo,
  WINDOWS_INSTALLER_RELEASE_URL,
} from '../utils/desktopBridge';
import ResultsDashboard from './ResultsDashboard';

interface RightPanelProps {
  isOpen: boolean;
  onClose: () => void;
  activeView: RightPanelView;
  onViewChange: (view: RightPanelView) => void;
  structure: CrystalStructure | null;
  params: QEParams;
  onParamsChange: (updater: (prev: QEParams) => QEParams) => void;
  pwOutput: string;
  ppOutput: string;
  phOutput: string;
  onDownloadInput: (text: string, type: string, customFilename?: string) => void;
  onCopyText: (text: string, section: string) => void;
  copiedSection: string | null;
  calculationResult: CalculationResult | null;
  onCalculationComplete: (result: CalculationResult) => void;
  onTrajectoryFramePreview?: (previewStructure: CrystalStructure | null) => void;
  onApplyStructureToEditor?: (newStructure: CrystalStructure) => void;
  onSaveAs?: () => void;
  onSave?: () => void;
  activeInputTab?: 'pw' | 'pp' | 'ph' | 'convergence';
  onActiveInputTabChange?: (tab: 'pw' | 'pp' | 'ph' | 'convergence') => void;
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
  isDesktop?: boolean;
  onEnsureProjectSavedForRun?: (execOpts?: {
    mpiCores?: number;
    ompThreads?: number;
    pwPath?: string;
    mpiExecutable?: string;
  }) => Promise<string | null>;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  isOpen,
  onClose,
  activeView,
  onViewChange,
  structure,
  params,
  onParamsChange,
  pwOutput,
  ppOutput,
  phOutput,
  onDownloadInput,
  onCopyText,
  copiedSection,
  calculationResult,
  onCalculationComplete,
  onTrajectoryFramePreview,
  onApplyStructureToEditor,
  onSaveAs,
  onSave,
  activeInputTab: propActiveInputTab,
  onActiveInputTabChange,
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
  isDesktop = false,
  onEnsureProjectSavedForRun,
}) => {
  const desktopAPI = getDesktopAPI();
  const formula = structure?.formula || 'pwscf';
  const prefix = params?.control?.prefix || formula;

  // Input tab selection: pw, pp, ph, convergence
  const [internalInputTab, setInternalInputTab] = useState<'pw' | 'pp' | 'ph' | 'convergence'>('pw');
  const activeInputTab = propActiveInputTab !== undefined ? propActiveInputTab : internalInputTab;
  const setActiveInputTab = (tab: 'pw' | 'pp' | 'ph' | 'convergence') => {
    setInternalInputTab(tab);
    onActiveInputTabChange?.(tab);
  };

  const [selectedConvIndex, setSelectedConvIndex] = useState(0);
  const [isDownloadingConvergenceZip, setIsDownloadingConvergenceZip] = useState(false);
  const [convToast, setConvToast] = useState<string | null>(null);

  const convergenceFiles = useMemo(() => generateConvergenceInputs(structure, params), [structure, params]);

  useEffect(() => {
    if (selectedConvIndex >= convergenceFiles.length && convergenceFiles.length > 0) {
      setSelectedConvIndex(0);
    }
  }, [convergenceFiles.length, selectedConvIndex]);

  const prevConvEnabledRef = useRef(params?.system?.convergence_test?.enabled);
  useEffect(() => {
    if (params?.system?.convergence_test?.enabled && !prevConvEnabledRef.current) {
      setActiveInputTab('convergence');
    } else if (!params?.system?.convergence_test?.enabled && activeInputTab === 'convergence') {
      setActiveInputTab('pw');
    }
    prevConvEnabledRef.current = params?.system?.convergence_test?.enabled;
  }, [params?.system?.convergence_test?.enabled, activeInputTab]);

  // Run panel configuration state
  const [envInfo, setEnvInfo] = useState<DesktopEnvironmentInfo | null>(null);
  const [execShell, setExecShell] = useState<ExecutionShell>('wsl');
  const [mpiCores, setMpiCores] = useState(4);
  const [ompThreads, setOmpThreads] = useState(2);
  const [mpiExecutable, setMpiExecutable] = useState<'mpirun' | 'mpiexec' | 'srun' | 'serial'>('mpirun');
  const [pwPath, setPwPath] = useState('pw.x');
  const [openmpPath, setOpenmpPath] = useState('');
  const [showAdvancedPaths, setShowAdvancedPaths] = useState(false);
  const [calcMode, setCalcMode] = useState<'scf' | 'relax' | 'vc-relax' | 'bands' | 'nscf'>(
    (params?.control?.calculation as any) || 'scf'
  );
  const [workDir, setWorkDir] = useState(activeFolderLabel || `qe_${prefix}_${calcMode}`);
  const [workDirUserEdited, setWorkDirUserEdited] = useState(false);

  // Command prompt modal & real process execution state
  const [showRunPromptModal, setShowRunPromptModal] = useState(false);
  const [customCommandOverride, setCustomCommandOverride] = useState<string | null>(null);
  const [promptCommand, setPromptCommand] = useState('');
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [lastExitCode, setLastExitCode] = useState<number | null>(null);
  const [execLogs, setExecLogs] = useState<{ stream: 'stdout' | 'stderr' | 'system'; text: string }[]>([]);

  // Modals & Copy feedback
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);

  const logsEndRef = useRef<HTMLDivElement>(null);

  // Auto-detect Quantum ESPRESSO & MPI binaries when running in Windows Desktop App
  useEffect(() => {
    if (!desktopAPI) return;
    let cancelled = false;
    desktopAPI
      .detectEnvironment()
      .then((info) => {
        if (cancelled) return;
        setEnvInfo(info);
        setExecShell(info.defaultShell);
        if (info.defaultShell === 'wsl') {
          setPwPath(info.wslPwPath || 'pw.x');
          setMpiExecutable(info.hasWslMpi ? 'mpirun' : 'serial');
        } else {
          setPwPath(info.windowsPwPath || 'pw.x.exe');
          setMpiExecutable(info.hasWindowsMpi ? 'mpiexec' : 'serial');
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [desktopAPI]);

  // Subscribe to real-time process stdout/stderr & exit events in Desktop mode
  useEffect(() => {
    if (!desktopAPI) return;
    const unsubOut = desktopAPI.onCommandOutput(({ runId, stream, text }) => {
      setActiveRunId((curr) => {
        if (curr && curr !== runId) return curr;
        const lines = text.replace(/\r\n/g, '\n').split('\n');
        setExecLogs((prev) => {
          const appended = lines
            .filter((l, idx) => idx < lines.length - 1 || l.length > 0)
            .map((l) => ({ stream, text: l }));
          return [...prev, ...appended].slice(-500);
        });
        return curr;
      });
    });

    const unsubExit = desktopAPI.onCommandExit(({ runId, code }) => {
      setActiveRunId((curr) => {
        if (curr && curr !== runId) return curr;
        setIsExecuting(false);
        setLastExitCode(code ?? 0);
        setExecLogs((prev) => [
          ...prev,
          {
            stream: 'system',
            text:
              code === 0
                ? '[DONE] Quantum ESPRESSO exited cleanly (code 0). Results tab updated.'
                : `[EXIT] Process finished with exit code ${code ?? 'terminated'}.`,
          },
        ]);
        onRefreshFolder();
        return null;
      });
    });

    return () => {
      unsubOut();
      unsubExit();
    };
  }, [desktopAPI, onRefreshFolder]);

  useEffect(() => {
    if (isExecuting && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [execLogs, isExecuting]);

  useEffect(() => {
    if (activeFolderLabel) {
      setWorkDir(activeFolderLabel);
      setWorkDirUserEdited(true);
    } else if (!workDirUserEdited) {
      setWorkDir(`qe_${prefix}_${calcMode}`);
    }
  }, [prefix, calcMode, activeFolderLabel, workDirUserEdited]);

  useEffect(() => {
    if (params?.control?.calculation) {
      setCalcMode(params.control.calculation as any);
    }
  }, [params?.control?.calculation]);

  // Adjust default executable / launcher when user switches shell between WSL and PowerShell/CMD
  const handleShellChange = (nextShell: ExecutionShell) => {
    setExecShell(nextShell);
    setCustomCommandOverride(null);
    if (nextShell === 'powershell' || nextShell === 'cmd') {
      if (pwPath === 'pw.x' || pwPath.startsWith('/')) {
        setPwPath(envInfo?.windowsPwPath || 'pw.x.exe');
      }
      if (mpiExecutable === 'mpirun') setMpiExecutable('mpiexec');
    } else {
      if (pwPath === 'pw.x.exe' || pwPath.includes('\\')) {
        setPwPath(envInfo?.wslPwPath || 'pw.x');
      }
      if (mpiExecutable === 'mpiexec') setMpiExecutable('mpirun');
    }
  };

  const inputFileName = `${calcMode}.${prefix}.in`;
  const outputFileName = `${calcMode}.${prefix}.out`;

  // Clean, shell-accurate generated CLI command (executed directly inside workDir)
  const generatedCoreCommand = useMemo(() => {
    const cleanPw = pwPath.trim() || (execShell === 'wsl' || execShell === 'bash' ? 'pw.x' : 'pw.x.exe');
    const quotedPw = cleanPw.includes(' ') ? `"${cleanPw}"` : cleanPw;

    if (execShell === 'powershell') {
      const envPrefix = `$env:OMP_NUM_THREADS=${ompThreads}; `;
      const runner =
        mpiExecutable === 'serial'
          ? `& ${quotedPw} -in ${inputFileName}`
          : `mpiexec -n ${mpiCores} ${quotedPw} -in ${inputFileName}`;
      // In Desktop app, Electron streams clean UTF-8 stdout directly to both console & outputFileName.
      // In external PowerShell terminal, explicitly force UTF-8 to avoid PS 5.1 UTF-16LE encoding issues.
      return isDesktop
        ? `${envPrefix}${runner}`
        : `${envPrefix}${runner} | Out-File -FilePath ${outputFileName} -Encoding utf8`;
    }

    if (execShell === 'cmd') {
      const runner =
        mpiExecutable === 'serial'
          ? `${quotedPw} -in ${inputFileName}`
          : `mpiexec -n ${mpiCores} ${quotedPw} -in ${inputFileName}`;
      return isDesktop
        ? `set OMP_NUM_THREADS=${ompThreads} && ${runner}`
        : `set OMP_NUM_THREADS=${ompThreads} && ${runner} > ${outputFileName}`;
    }

    // WSL / Linux Bash
    const ldExport = openmpPath.trim() ? `LD_LIBRARY_PATH="${openmpPath.trim()}:$LD_LIBRARY_PATH" ` : '';
    const runner =
      mpiExecutable === 'serial'
        ? `${quotedPw} -in ${inputFileName}`
        : `${mpiExecutable} -np ${mpiCores} ${quotedPw} -in ${inputFileName}`;
    return isDesktop
      ? `OMP_NUM_THREADS=${ompThreads} ${ldExport}${runner}`
      : `OMP_NUM_THREADS=${ompThreads} ${ldExport}${runner} | tee ${outputFileName}`;
  }, [execShell, pwPath, ompThreads, mpiExecutable, mpiCores, inputFileName, outputFileName, openmpPath, isDesktop]);

  const activeCommand = customCommandOverride ?? generatedCoreCommand;

  // Full copyable terminal one-liner (with cd to project folder for external terminal paste)
  const copyableTerminalCommand = useMemo(() => {
    const dir = workDir.trim() || '.';
    if (execShell === 'powershell') {
      return `Set-Location -LiteralPath "${dir}"; ${activeCommand}`;
    }
    if (execShell === 'cmd') {
      return `cd /d "${dir}" && ${activeCommand}`;
    }
    return `cd "${dir}" && ${activeCommand}`;
  }, [workDir, execShell, activeCommand]);

  const currentBashScript = useMemo(
    () =>
      generateLocalMPIScript({
        workDir,
        pwPath,
        openmpPath,
        mpiCores,
        ompThreads,
        prefix,
        calculation: calcMode,
        mpiExecutable: mpiExecutable === 'serial' ? 'mpirun' : mpiExecutable,
      }),
    [workDir, pwPath, openmpPath, mpiCores, ompThreads, prefix, calcMode, mpiExecutable]
  );

  const currentWindowsBatScript = useMemo(() => {
    const cleanPw = pwPath.trim() || 'pw.x.exe';
    const cmdLine =
      mpiExecutable === 'serial'
        ? `"${cleanPw}" -in ${inputFileName} > ${outputFileName}`
        : `mpiexec -n ${mpiCores} "${cleanPw}" -in ${inputFileName} > ${outputFileName}`;
    return `@echo off\r\nREM Seal - Quantum ESPRESSO Windows Runner Script\r\nset OMP_NUM_THREADS=${ompThreads}\r\necho Running ${inputFileName}...\r\n${cmdLine}\r\necho Finished with exit code %ERRORLEVEL%\r\npause\r\n`;
  }, [pwPath, mpiExecutable, mpiCores, ompThreads, inputFileName, outputFileName]);

  // Open the Run Command Prompt modal when clicking Execute
  const handleOpenExecutePrompt = () => {
    if (!structure || structure.atoms.length === 0) return;
    setPromptCommand(isDesktop ? activeCommand : copyableTerminalCommand);
    setShowRunPromptModal(true);
  };

  // Actually execute QE from OS command line (Desktop App)
  const handleConfirmDesktopExecute = async () => {
    if (!desktopAPI || !structure) return;
    const cmdToRun = promptCommand.trim();
    if (!cmdToRun) return;

    setShowRunPromptModal(false);
    setLastExitCode(null);

    // Ensure project folder exists and latest input files + pseudopotentials are written first
    let targetDir = activeFolderLabel;
    if (onEnsureProjectSavedForRun) {
      targetDir = await onEnsureProjectSavedForRun({
        mpiCores,
        ompThreads,
        pwPath,
        mpiExecutable: mpiExecutable === 'serial' ? 'mpirun' : mpiExecutable,
      });
    }

    if (!targetDir) {
      setExecLogs([
        { stream: 'stderr', text: '[ABORTED] Please select or create a local project folder first.' },
      ]);
      return;
    }

    setWorkDir(targetDir);
    setIsExecuting(true);
    setExecLogs([
      { stream: 'system', text: `[DIR] ${targetDir}` },
      { stream: 'system', text: `[SHELL] ${execShell.toUpperCase()} | Synced ${inputFileName}, pw.in & pseudo/*.UPF` },
      { stream: 'system', text: `$ ${cmdToRun}` },
      { stream: 'system', text: '----------------------------------------------------------------' },
    ]);

    const env: Record<string, string> = {
      OMP_NUM_THREADS: String(ompThreads),
    };
    if (openmpPath.trim()) {
      env.LD_LIBRARY_PATH = openmpPath.trim();
    }

    const res = await desktopAPI.runCommand({
      command: cmdToRun,
      workDir: targetDir,
      shell: execShell,
      outputFileName,
      env,
    });

    if (!res.ok || !res.runId) {
      setIsExecuting(false);
      setExecLogs((prev) => [
        ...prev,
        { stream: 'stderr', text: `[ERROR] Could not start command: ${res.error || 'Unknown error'}` },
      ]);
      return;
    }

    setActiveRunId(res.runId);
  };

  const handleStopCalculation = async () => {
    if (!desktopAPI || !activeRunId) return;
    await desktopAPI.stopCommand(activeRunId);
    setIsExecuting(false);
    setActiveRunId(null);
    setExecLogs((prev) => [...prev, { stream: 'stderr', text: '[STOPPED] Calculation terminated by user.' }]);
  };

  const handleOpenExternalTerminal = async () => {
    if (!desktopAPI) return;
    let targetDir = activeFolderLabel;
    if (!targetDir && onEnsureProjectSavedForRun) {
      targetDir = await onEnsureProjectSavedForRun({
        mpiCores,
        ompThreads,
        pwPath,
        mpiExecutable: mpiExecutable === 'serial' ? 'mpirun' : mpiExecutable,
      });
    }
    if (!targetDir) return;
    await desktopAPI.openTerminal({
      workDir: targetDir,
      shell: execShell,
      command: promptCommand || activeCommand,
    });
  };

  // Download .bat or .sh runner script directly (Web convenience)
  const handleDownloadRunnerScript = () => {
    const isWinScript = execShell === 'powershell' || execShell === 'cmd';
    const content = isWinScript ? currentWindowsBatScript : currentBashScript;
    const filename = isWinScript ? 'run_qe.bat' : 'run_mpi.sh';
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Optional sample demo output preview (clearly labelled for testing Results charts without QE installed)
  const handleLoadSamplePreview = () => {
    if (!structure || structure.atoms.length === 0) return;
    const result = generateCompleteCalculationResult({
      structure,
      params,
      calculationType: calcMode,
      mpiCores,
      ompThreads,
      pwPath,
      openmpPath,
      workDir,
    });
    onManualOutFiles([
      {
        name: `sample_${outputFileName}`,
        path: `sample_${outputFileName}`,
        content: result.outputLog,
        lastModified: Date.now(),
        size: result.outputLog.length,
      },
    ]);
    onCalculationComplete(result);
    setShowRunPromptModal(false);
    onViewChange('results');
  };

  const handleDownloadRunDirectoryZip = async () => {
    setIsDownloadingZip(true);
    try {
      const outputLog = calculationResult?.outputLog || '';
      const zipBlob = await createRunDirectoryZip({
        prefix,
        workDir: workDir.trim() || `qe_${prefix}_${calcMode}`,
        pwInContent: pwOutput,
        pwOutContent: outputLog,
        bashScriptContent: currentBashScript,
        calculationType: calcMode,
        totalEnergyRy: calculationResult?.totalEnergyRy,
        mpiCores,
        ompThreads,
      });

      const url = URL.createObjectURL(zipBlob);
      const link = document.createElement('a');
      link.download = `qe_${prefix}_run_directory.zip`;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to create run directory zip:', err);
    } finally {
      setIsDownloadingZip(false);
    }
  };

  const handleDownloadSingleConvergenceFile = (file: ConvergenceFileInfo) => {
    const blob = new Blob([file.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = file.filename;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setConvToast(`Downloaded ${file.filename}`);
    window.setTimeout(() => setConvToast(null), 3000);
  };

  const handleDownloadConvergenceIndividually = () => {
    if (convergenceFiles.length === 0) return;
    convergenceFiles.forEach((f, idx) => {
      window.setTimeout(() => {
        const blob = new Blob([f.content], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = f.filename;
        link.href = url;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, idx * 150);
    });
    setConvToast(`Downloading ${convergenceFiles.length} convergence input files...`);
    window.setTimeout(() => setConvToast(null), 4000);
  };

  const handleDownloadAllConvergenceZip = async () => {
    if (convergenceFiles.length === 0) return;
    setIsDownloadingConvergenceZip(true);
    try {
      const zip = new JSZip();
      const folder = zip.folder('convergence_tests');
      if (folder) {
        convergenceFiles.forEach((cf) => {
          folder.file(cf.filename, cf.content);
        });
        folder.file(
          'run_convergence.sh',
          generateConvergenceBatchScript(convergenceFiles, {
            pwPath,
            mpiCores,
            mpiExecutable: mpiExecutable === 'serial' ? 'mpirun' : mpiExecutable,
          })
        );
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `convergence_tests_${prefix}.zip`;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setConvToast(`Downloaded ${convergenceFiles.length} files + run_convergence.sh as ZIP!`);
      window.setTimeout(() => setConvToast(null), 4000);
    } catch (err) {
      console.error('Failed to create convergence zip:', err);
    } finally {
      setIsDownloadingConvergenceZip(false);
    }
  };

  const handleCopyCommand = (text = copyableTerminalCommand) => {
    navigator.clipboard.writeText(text);
    setCopiedCommand(true);
    window.setTimeout(() => setCopiedCommand(false), 2000);
  };

  const handleCopyScript = () => {
    const isWinScript = execShell === 'powershell' || execShell === 'cmd';
    navigator.clipboard.writeText(isWinScript ? currentWindowsBatScript : currentBashScript);
    setCopiedScript(true);
    window.setTimeout(() => setCopiedScript(false), 2000);
  };

  if (!isOpen) return null;

  return (
    <aside className="w-full md:w-96 lg:w-[440px] xl:w-[480px] flex-shrink-0 flex flex-col bg-white border-l border-slate-200 shadow-2xl z-20 h-full overflow-hidden">
      {/* Clean Contextual Header Bar (Zero duplicate navigation tabs) */}
      <div className="flex-none border-b border-slate-200 bg-white px-3 py-2.5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-600 flex items-center justify-center shrink-0 border border-teal-100">
              {activeView === 'input' && <FileCode size={16} />}
              {activeView === 'run' && <Play size={16} />}
              {activeView === 'results' && <BarChart3 size={16} />}
            </div>
            <div className="min-w-0">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 leading-tight truncate">
                {activeView === 'input' && 'Quantum ESPRESSO Input Files'}
                {activeView === 'run' && 'Run Calculation (CLI & MPI)'}
                {activeView === 'results' && 'Calculation Results'}
              </h2>
              <div className="flex items-center gap-1.5 text-[10px] text-slate-500 font-medium mt-0.5">
                {activeView === 'input' && (
                  <span className="font-mono text-teal-700 bg-teal-50 px-1.5 py-0.2 rounded border border-teal-200/50 truncate">
                    {activeInputTab === 'convergence'
                      ? `convergence (${convergenceFiles.length} files)`
                      : activeInputTab === 'pw'
                      ? inputFileName
                      : `${activeInputTab}.${prefix}.in`}
                  </span>
                )}
                {activeView === 'run' && (
                  <span className="font-mono text-teal-700 bg-teal-50 px-1.5 py-0.2 rounded border border-teal-200/50">
                    {mpiExecutable === 'serial' ? `Serial × ${ompThreads} OMP` : `${mpiCores} MPI × ${ompThreads} OMP`}
                  </span>
                )}
                {activeView === 'results' && (
                  <span className="font-mono px-1.5 py-0.2 rounded border text-slate-600 bg-slate-100 border-slate-200 truncate">
                    {activeFolderLabel || calculationResult?.timestamp || 'Live .out Tracker'}
                  </span>
                )}
                {isExecuting && activeView === 'run' && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-amber-600 font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping" />
                    Running
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 border border-slate-200/60 transition-colors shrink-0 cursor-pointer"
            title="Close Panel"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto custom-scrollbar flex flex-col">
        {/* ======================================================== */}
        {/* VIEW 1: INPUT FILES                                      */}
        {/* ======================================================== */}
        {activeView === 'input' && (
          <div className="flex-1 flex flex-col min-h-0 bg-slate-900">
            <div className="flex items-center justify-between px-3 py-2 bg-slate-800 border-b border-slate-700 text-xs">
              <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar">
                <button
                  onClick={() => setActiveInputTab('pw')}
                  className={`px-2.5 py-1 rounded-md font-mono text-xs transition-colors shrink-0 ${
                    activeInputTab === 'pw' ? 'bg-teal-600 text-white font-bold' : 'text-slate-300 hover:bg-slate-700'
                  }`}
                  title={inputFileName}
                >
                  pw.x ({calcMode.toUpperCase()})
                </button>
                <button
                  onClick={() => setActiveInputTab('pp')}
                  className={`px-2.5 py-1 rounded-md font-mono text-xs transition-colors flex items-center gap-1 shrink-0 ${
                    activeInputTab === 'pp' ? 'bg-teal-600 text-white font-bold' : 'text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <span>pp.x</span>
                  {params.pp.enabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                </button>
                <button
                  onClick={() => setActiveInputTab('ph')}
                  className={`px-2.5 py-1 rounded-md font-mono text-xs transition-colors flex items-center gap-1 shrink-0 ${
                    activeInputTab === 'ph' ? 'bg-teal-600 text-white font-bold' : 'text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <span>ph.x</span>
                  {params.ph.enabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                </button>

                {params.system?.convergence_test?.enabled && (
                  <button
                    onClick={() => setActiveInputTab('convergence')}
                    className={`px-2.5 py-1 rounded-md font-mono text-xs transition-colors flex items-center gap-1.5 shrink-0 ${
                      activeInputTab === 'convergence'
                        ? 'bg-amber-600 text-white font-bold shadow-xs'
                        : 'text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30'
                    }`}
                  >
                    <Activity size={12} className={activeInputTab === 'convergence' ? 'text-white' : 'text-amber-400'} />
                    <span>Convergence ({convergenceFiles.length})</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-1">
                {activeInputTab === 'pp' && (
                  <button
                    onClick={() => onParamsChange((p) => ({ ...p, pp: { ...p.pp, enabled: !p.pp.enabled } }))}
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded border transition-colors ${
                      params.pp.enabled
                        ? 'bg-teal-500/20 border-teal-500 text-teal-300'
                        : 'bg-slate-700 border-slate-600 text-slate-400'
                    }`}
                  >
                    {params.pp.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                )}
                {activeInputTab === 'ph' && (
                  <button
                    onClick={() => onParamsChange((p) => ({ ...p, ph: { ...p.ph, enabled: !p.ph.enabled } }))}
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded border transition-colors ${
                      params.ph.enabled
                        ? 'bg-teal-500/20 border-teal-500 text-teal-300'
                        : 'bg-slate-700 border-slate-600 text-slate-400'
                    }`}
                  >
                    {params.ph.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                )}

                {activeInputTab === 'convergence' ? (
                  <>
                    <button
                      onClick={handleDownloadAllConvergenceZip}
                      disabled={isDownloadingConvergenceZip || convergenceFiles.length === 0}
                      className="p-1.5 hover:bg-slate-700 rounded text-amber-300 hover:text-white transition-colors"
                      title="Download all convergence files as .ZIP"
                    >
                      <Download size={14} />
                    </button>
                    <button
                      onClick={() => {
                        const activeF = convergenceFiles[selectedConvIndex];
                        if (activeF) onCopyText(activeF.content, 'convergence');
                      }}
                      className="p-1.5 hover:bg-slate-700 rounded text-slate-300 hover:text-white transition-colors"
                      title="Copy previewed convergence file"
                    >
                      {copiedSection === 'convergence' ? <Check size={14} className="text-teal-400" /> : <Copy size={14} />}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() =>
                        onDownloadInput(
                          activeInputTab === 'pw' ? pwOutput : activeInputTab === 'pp' ? ppOutput : phOutput,
                          activeInputTab,
                          activeInputTab === 'pw' ? inputFileName : undefined
                        )
                      }
                      className="p-1.5 hover:bg-slate-700 rounded text-slate-300 hover:text-white transition-colors"
                      title={`Download ${activeInputTab === 'pw' ? inputFileName : `${activeInputTab}.${prefix}.in`}`}
                    >
                      <Download size={14} />
                    </button>
                    <button
                      onClick={() =>
                        onCopyText(
                          activeInputTab === 'pw' ? pwOutput : activeInputTab === 'pp' ? ppOutput : phOutput,
                          activeInputTab
                        )
                      }
                      className="p-1.5 hover:bg-slate-700 rounded text-slate-300 hover:text-white transition-colors"
                      title="Copy to clipboard"
                    >
                      {copiedSection === activeInputTab ? <Check size={14} className="text-teal-400" /> : <Copy size={14} />}
                    </button>
                  </>
                )}
              </div>
            </div>

            {params.system?.convergence_test?.enabled && activeInputTab !== 'convergence' && (
              <div className="bg-amber-950/60 border-b border-amber-600/30 px-3 py-1.5 flex items-center justify-between text-[11px] text-amber-200">
                <div className="flex items-center gap-1.5 truncate">
                  <Activity size={13} className="text-amber-400 shrink-0" />
                  <span className="truncate">
                    <strong>Convergence testing:</strong> {convergenceFiles.length} files generated (
                    {params.system.convergence_test.testType === 'ecutwfc' ? 'ECUTWFC' : 'K-points'})
                  </span>
                </div>
                <button
                  onClick={() => setActiveInputTab('convergence')}
                  className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[10px] shrink-0 transition-colors ml-2"
                >
                  Open Panel
                </button>
              </div>
            )}

            {activeInputTab !== 'convergence' && (
              <div className="bg-slate-800/80 px-3 py-2 border-b border-slate-700 flex items-center justify-between text-[11px] text-slate-300">
                <span className="font-mono text-teal-400">
                  {activeInputTab === 'pw' ? inputFileName : `${activeInputTab}.${prefix}.in`}
                </span>
                <button
                  onClick={() => onViewChange('run')}
                  className="flex items-center gap-1 text-teal-400 hover:text-teal-300 font-semibold transition-colors cursor-pointer"
                >
                  <span>Run this calculation</span>
                  <ChevronRight size={12} />
                </button>
              </div>
            )}

            {activeInputTab === 'convergence' ? (
              <div className="flex-1 flex flex-col min-h-0 bg-slate-900 overflow-y-auto custom-scrollbar p-3 space-y-3">
                <div className="bg-slate-800/90 rounded-xl p-3 border border-amber-500/30 shadow-md space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center border border-amber-500/30">
                        <Activity size={15} />
                      </div>
                      <div>
                        <h3 className="text-xs font-bold text-white uppercase tracking-wider">Convergence Testing Files</h3>
                        <p className="text-[10px] text-amber-300 font-medium">
                          {params.system?.convergence_test?.testType === 'ecutwfc'
                            ? 'Wavefunction Cutoff (ECUTWFC & ECUTRHO = 5 × ECUTWFC)'
                            : 'Monkhorst-Pack K-Point Grid (n × n × n)'}
                        </p>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full border border-amber-500/30 shrink-0">
                      {convergenceFiles.length} Files
                    </span>
                  </div>

                  <div className="space-y-1.5 pt-1">
                    <button
                      onClick={handleDownloadAllConvergenceZip}
                      disabled={isDownloadingConvergenceZip || convergenceFiles.length === 0}
                      className="w-full h-9 flex items-center justify-center gap-2 bg-gradient-to-r from-amber-600 to-teal-600 hover:from-amber-500 hover:to-teal-500 text-white rounded-lg font-bold text-xs shadow-md transition-all disabled:opacity-50 cursor-pointer"
                    >
                      {isDownloadingConvergenceZip ? (
                        <>
                          <RotateCw size={14} className="animate-spin" />
                          <span>Generating ZIP...</span>
                        </>
                      ) : (
                        <>
                          <Download size={14} />
                          <span>Download All ({convergenceFiles.length} files as .ZIP)</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={handleDownloadConvergenceIndividually}
                      disabled={convergenceFiles.length === 0}
                      className="w-full h-8 flex items-center justify-center gap-1.5 bg-slate-700/80 hover:bg-slate-700 text-slate-200 rounded-lg text-[11px] font-semibold border border-slate-600 transition-colors cursor-pointer"
                    >
                      <Layers size={13} className="text-amber-400" />
                      <span>Download Individually (.in)</span>
                    </button>
                  </div>
                </div>

                {convToast && (
                  <div className="p-2.5 rounded-lg bg-emerald-950/90 border border-emerald-500/50 text-emerald-200 text-xs flex items-center gap-2">
                    <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                    <span className="font-medium text-[11px]">{convToast}</span>
                  </div>
                )}

                <div className="bg-slate-800/80 rounded-xl p-3 border border-slate-700/80 space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                    <span className="uppercase tracking-wider text-[10px]">Generated Files ({convergenceFiles.length})</span>
                    <span className="text-[10px] text-slate-400 font-normal">Click to preview</span>
                  </div>
                  <div className="space-y-1 max-h-44 overflow-y-auto custom-scrollbar pr-1">
                    {convergenceFiles.map((f, idx) => (
                      <div
                        key={f.filename}
                        onClick={() => setSelectedConvIndex(idx)}
                        className={`flex items-center justify-between p-2 rounded-lg cursor-pointer transition-all border ${
                          selectedConvIndex === idx
                            ? 'bg-teal-950/90 border-teal-500/80 shadow-xs'
                            : 'bg-slate-900/60 border-slate-700/50 hover:bg-slate-700/40'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileCode size={13} className={selectedConvIndex === idx ? 'text-teal-400 shrink-0' : 'text-slate-400 shrink-0'} />
                          <div className="min-w-0">
                            <div className="text-[11px] font-mono font-bold text-slate-100 truncate">{f.filename}</div>
                            <div className="text-[10px] font-mono text-teal-300/80 truncate">{f.label}</div>
                          </div>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDownloadSingleConvergenceFile(f);
                          }}
                          className="p-1 rounded hover:bg-slate-700 text-slate-300 hover:text-white shrink-0 ml-1.5"
                          title={`Download ${f.filename}`}
                        >
                          <Download size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {convergenceFiles[selectedConvIndex] && (
                  <div className="bg-slate-800/80 rounded-xl border border-slate-700/80 flex flex-col overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-1.5 bg-slate-900 border-b border-slate-700/80">
                      <span className="text-xs font-mono font-bold text-slate-200 truncate">
                        {convergenceFiles[selectedConvIndex].filename}
                      </span>
                      <button
                        onClick={() => onCopyText(convergenceFiles[selectedConvIndex].content, 'conv-preview')}
                        className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white"
                      >
                        {copiedSection === 'conv-preview' ? <Check size={13} className="text-teal-400" /> : <Copy size={13} />}
                      </button>
                    </div>
                    <textarea
                      className="w-full h-52 bg-slate-950 text-teal-300 font-mono text-[11px] p-3 resize-none focus:outline-none leading-relaxed overflow-y-auto custom-scrollbar"
                      value={convergenceFiles[selectedConvIndex].content}
                      readOnly
                      spellCheck={false}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 relative flex">
                <textarea
                  className="w-full h-full bg-slate-900 text-teal-300 font-mono text-[11px] p-3 resize-none focus:outline-none leading-relaxed overflow-y-auto custom-scrollbar selection:bg-teal-700 selection:text-white"
                  value={activeInputTab === 'pw' ? pwOutput : activeInputTab === 'pp' ? ppOutput : phOutput}
                  readOnly
                  spellCheck={false}
                />
              </div>
            )}
          </div>
        )}

        {/* ======================================================== */}
        {/* VIEW 2: EFFICIENT RUN PANEL (REAL CLI + WINDOWS DESKTOP) */}
        {/* ======================================================== */}
        {activeView === 'run' && (
          <div className="flex-1 flex flex-col p-3 space-y-3 bg-slate-50/70">
            {/* Execution Mode Banner (Desktop Native CLI vs Web Browser) */}
            {isDesktop ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-bold text-emerald-900">Desktop CLI Execution Ready</div>
                    <div className="text-[10px] text-emerald-700 truncate font-mono">
                      {envInfo
                        ? envInfo.hasWslPw
                          ? `WSL pw.x detected (${envInfo.wslPwPath})`
                          : envInfo.hasWindowsPw
                          ? `Windows pw.x detected (${envInfo.windowsPwPath})`
                          : 'Set pw.x path or run via WSL/PowerShell'
                        : 'Checking installed QE environment...'}
                    </div>
                  </div>
                </div>
                <button
                  onClick={handleOpenExternalTerminal}
                  className="px-2 py-1 rounded-lg bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold text-[10px] flex items-center gap-1 shrink-0 cursor-pointer"
                  title="Open system terminal inside the active project folder"
                >
                  <Terminal size={11} />
                  <span>Terminal</span>
                </button>
              </div>
            ) : (
              <div className="bg-slate-900 text-white rounded-xl p-3 flex items-center justify-between gap-2.5 shadow-sm">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold flex items-center gap-1.5">
                    <MonitorDown size={14} className="text-teal-400 shrink-0" />
                    <span>Run QE Directly on Windows</span>
                  </div>
                  <p className="text-[10px] text-slate-300 mt-0.5 leading-snug">
                    Browsers block direct CLI execution. Install the Windows Desktop App to run <code className="font-mono text-teal-300">pw.x</code> directly with live output streaming.
                  </p>
                </div>
                <a
                  href={WINDOWS_INSTALLER_RELEASE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[10px] font-bold shrink-0 flex items-center gap-1 transition-colors"
                >
                  <Download size={12} />
                  <span>.EXE</span>
                </a>
              </div>
            )}

            {/* Compact Execution Settings Card */}
            <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-xs space-y-2.5">
              {/* Shell Selector */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                  <Cpu size={14} className="text-teal-600" />
                  <span>Execution Setup</span>
                </div>
                <div className="flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200 text-[10px] font-bold">
                  {(
                    [
                      { id: 'wsl', label: 'WSL / Linux' },
                      { id: 'powershell', label: 'PowerShell' },
                      { id: 'cmd', label: 'CMD' },
                    ] as const
                  ).map((sh) => (
                    <button
                      key={sh.id}
                      onClick={() => handleShellChange(sh.id)}
                      className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                        execShell === sh.id ? 'bg-teal-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {sh.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 2x2 Compact Parallelism & Mode Grid */}
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Calculation
                  </label>
                  <select
                    value={calcMode}
                    onChange={(e) => {
                      const newMode = e.target.value as any;
                      setCalcMode(newMode);
                      setCustomCommandOverride(null);
                      onParamsChange((prev) => ({
                        ...prev,
                        control: { ...prev.control, calculation: newMode },
                      }));
                    }}
                    className="w-full h-8 bg-slate-50 border border-slate-200 rounded-lg px-2 text-xs text-slate-800 font-semibold focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                  >
                    <option value="scf">SCF</option>
                    <option value="relax">Relax (Ionic)</option>
                    <option value="vc-relax">VC-Relax (Cell)</option>
                    <option value="bands">Bands</option>
                    <option value="nscf">NSCF / DOS</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    MPI Launcher
                  </label>
                  <select
                    value={mpiExecutable}
                    onChange={(e) => {
                      setMpiExecutable(e.target.value as any);
                      setCustomCommandOverride(null);
                    }}
                    className="w-full h-8 bg-slate-50 border border-slate-200 rounded-lg px-2 text-xs text-slate-800 font-semibold focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                  >
                    <option value="mpirun">mpirun (OpenMPI)</option>
                    <option value="mpiexec">mpiexec (MS-MPI)</option>
                    <option value="srun">srun (Slurm)</option>
                    <option value="serial">Serial (No MPI)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    MPI Cores (-np)
                  </label>
                  <select
                    value={mpiCores}
                    disabled={mpiExecutable === 'serial'}
                    onChange={(e) => {
                      setMpiCores(Number(e.target.value));
                      setCustomCommandOverride(null);
                    }}
                    className="w-full h-8 bg-slate-50 border border-slate-200 rounded-lg px-2 text-xs text-slate-800 font-semibold disabled:opacity-50 focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                  >
                    {[1, 2, 4, 8, 12, 16, 32, 64].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'Core' : 'Cores'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    OpenMP Threads
                  </label>
                  <select
                    value={ompThreads}
                    onChange={(e) => {
                      setOmpThreads(Number(e.target.value));
                      setCustomCommandOverride(null);
                    }}
                    className="w-full h-8 bg-slate-50 border border-slate-200 rounded-lg px-2 text-xs text-slate-800 font-semibold focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                  >
                    {[1, 2, 4, 8, 16].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'Thread' : 'Threads'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Collapsible Executable Paths */}
              <div className="pt-1 border-t border-slate-100">
                <button
                  onClick={() => setShowAdvancedPaths((v) => !v)}
                  className="w-full flex items-center justify-between text-[11px] font-semibold text-slate-500 hover:text-slate-800 py-0.5 cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Terminal size={12} className="text-teal-600" />
                    <span>Executable Path ({pwPath})</span>
                  </span>
                  {showAdvancedPaths ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>

                {showAdvancedPaths && (
                  <div className="mt-2 space-y-2">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 uppercase">pw.x Binary Path</label>
                      <input
                        type="text"
                        value={pwPath}
                        onChange={(e) => {
                          setPwPath(e.target.value);
                          setCustomCommandOverride(null);
                        }}
                        placeholder={execShell === 'wsl' ? 'pw.x or /usr/bin/pw.x' : 'pw.x.exe or C:\\qe\\bin\\pw.x.exe'}
                        className="mt-0.5 w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 font-mono focus:ring-1 focus:ring-teal-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 uppercase">OpenMP / Library Path (optional)</label>
                      <input
                        type="text"
                        value={openmpPath}
                        onChange={(e) => {
                          setOpenmpPath(e.target.value);
                          setCustomCommandOverride(null);
                        }}
                        placeholder="Optional LD_LIBRARY_PATH"
                        className="mt-0.5 w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 font-mono focus:ring-1 focus:ring-teal-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Project Working Folder Bar */}
            <div className="bg-white rounded-xl p-2.5 border border-slate-200 shadow-xs space-y-2">
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 min-w-0">
                  <HardDrive size={13} className="text-teal-600 shrink-0" />
                  <span className="truncate">{activeFolderLabel ? 'Project Folder' : 'Working Directory'}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={onOpenProjectFolder}
                    className="text-[10px] px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded border border-slate-200 flex items-center gap-1 cursor-pointer"
                    title="Open an existing local project folder"
                  >
                    <FolderOpen size={11} className="text-teal-600" />
                    <span>Open</span>
                  </button>
                  {onSaveAs && (
                    <button
                      onClick={onSaveAs}
                      className="text-[10px] px-2 py-0.5 bg-teal-50 hover:bg-teal-100 text-teal-700 font-semibold rounded border border-teal-200 flex items-center gap-1 cursor-pointer"
                      title="Create new project folder and write inputs"
                    >
                      <FolderDown size={11} />
                      <span>New</span>
                    </button>
                  )}
                  {onSave && activeFolderLabel && (
                    <button
                      onClick={onSave}
                      className="text-[10px] px-2 py-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold rounded border border-emerald-200 flex items-center gap-1 cursor-pointer"
                      title="Sync input files to folder"
                    >
                      <FolderCheck size={11} />
                      <span>Sync</span>
                    </button>
                  )}
                  {desktopAPI && activeFolderLabel && (
                    <button
                      onClick={() => desktopAPI.openFolderInExplorer(activeFolderLabel)}
                      className="text-[10px] px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded border border-slate-200 cursor-pointer"
                      title="Open in Windows Explorer"
                    >
                      <ExternalLink size={11} />
                    </button>
                  )}
                </div>
              </div>

              <input
                type="text"
                value={workDir}
                onChange={(e) => {
                  setWorkDir(e.target.value);
                  setWorkDirUserEdited(true);
                }}
                placeholder="C:\qe_projects\Si8_scf or ~/qe_runs/Si8"
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-800 font-mono focus:ring-1 focus:ring-teal-500 focus:outline-none"
              />

              <div className="flex items-center gap-1.5">
                <button
                  onClick={handleDownloadRunDirectoryZip}
                  disabled={isDownloadingZip}
                  className="flex-1 py-1.5 px-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-[10px] font-semibold text-slate-700 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {isDownloadingZip ? <RotateCw size={11} className="animate-spin text-teal-600" /> : <FileArchive size={11} className="text-teal-600" />}
                  <span>Download Folder (.zip)</span>
                </button>
                <button
                  onClick={() => setShowScriptModal(true)}
                  className="py-1.5 px-2.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-[10px] font-semibold text-slate-700 flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <FileText size={11} className="text-teal-600" />
                  <span>Script</span>
                </button>
              </div>
            </div>

            {/* Editable Command-Line Preview Card */}
            <div className="bg-slate-900 rounded-xl p-3 text-slate-200 space-y-2 border border-slate-800 shadow-inner">
              <div className="flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-1.5 font-bold font-mono text-teal-400">
                  <Terminal size={12} />
                  <span>Command Line</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {customCommandOverride !== null && (
                    <button
                      onClick={() => setCustomCommandOverride(null)}
                      className="text-[10px] text-amber-300 hover:text-amber-200 flex items-center gap-0.5 cursor-pointer"
                      title="Reset to auto-generated command"
                    >
                      <RefreshCw size={10} />
                      <span>Reset</span>
                    </button>
                  )}
                  <button
                    onClick={() => handleCopyCommand()}
                    className="flex items-center gap-1 text-[10px] text-slate-300 hover:text-white px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 transition-colors cursor-pointer"
                  >
                    {copiedCommand ? <Check size={11} className="text-teal-400" /> : <Copy size={11} />}
                    <span>{copiedCommand ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <textarea
                rows={2}
                value={activeCommand}
                onChange={(e) => setCustomCommandOverride(e.target.value)}
                spellCheck={false}
                className="w-full p-2 bg-slate-950 rounded-lg font-mono text-[10px] text-teal-300 leading-relaxed border border-slate-800 focus:outline-none focus:border-teal-500 resize-none"
              />
            </div>

            {/* Primary Execute / Stop Action Button */}
            <div className="flex items-center gap-2">
              {isExecuting ? (
                <button
                  onClick={handleStopCalculation}
                  className="w-full py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white shadow-md transition-all cursor-pointer"
                >
                  <Square size={14} fill="currentColor" />
                  <span>Stop QE Process</span>
                </button>
              ) : (
                <button
                  onClick={handleOpenExecutePrompt}
                  disabled={!structure || structure.atoms.length === 0}
                  className="w-full py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white shadow-md shadow-teal-600/20 active:scale-[0.99] transition-all cursor-pointer"
                >
                  <Play size={14} />
                  <span>
                    {isDesktop
                      ? `Execute QE Calculation (${execShell.toUpperCase()})`
                      : 'Execute / Prompt QE Command'}
                  </span>
                </button>
              )}
            </div>

            {/* Live Command Output Console */}
            <div className="flex-1 flex flex-col min-h-[190px] bg-slate-900 rounded-xl border border-slate-800 overflow-hidden shadow-inner">
              <div className="flex items-center justify-between px-3 py-1.5 bg-slate-950 border-b border-slate-800 text-[11px] text-slate-400">
                <div className="flex items-center gap-1.5 font-mono">
                  <Terminal size={12} className="text-teal-400" />
                  <span>Console Output</span>
                </div>
                <div className="flex items-center gap-2">
                  {isExecuting && (
                    <span className="flex items-center gap-1 text-[10px] text-amber-400 font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                      Running
                    </span>
                  )}
                  {!isExecuting && lastExitCode !== null && (
                    <span
                      className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded ${
                        lastExitCode === 0 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      exit {lastExitCode}
                    </span>
                  )}
                  {execLogs.length > 0 && !isExecuting && (
                    <button
                      onClick={() => {
                        setExecLogs([]);
                        setLastExitCode(null);
                      }}
                      className="text-slate-500 hover:text-slate-200 cursor-pointer"
                      title="Clear console"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 p-2.5 font-mono text-[10px] space-y-0.5 overflow-y-auto custom-scrollbar select-text">
                {execLogs.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-slate-500 text-center p-4">
                    <Terminal size={22} className="mb-1.5 opacity-40 text-teal-400" />
                    <p className="font-sans text-xs text-slate-400">
                      {isDesktop ? 'Ready to run Quantum ESPRESSO locally' : 'Ready to generate CLI execution command'}
                    </p>
                    <p className="font-sans text-[10px] text-slate-500 mt-0.5">
                      Output written to <span className="font-mono text-teal-400">{outputFileName}</span> automatically updates the Results tab.
                    </p>
                  </div>
                ) : (
                  execLogs.map((log, index) => (
                    <div
                      key={index}
                      className={
                        log.stream === 'stderr'
                          ? 'text-rose-400'
                          : log.stream === 'system'
                          ? 'text-sky-300 font-semibold'
                          : log.text.includes('!    total energy') || log.text.includes('JOB DONE')
                          ? 'text-emerald-400 font-bold'
                          : 'text-slate-300'
                      }
                    >
                      {log.text}
                    </div>
                  ))
                )}
                <div ref={logsEndRef} />
              </div>
            </div>

            {calculationResult && !isExecuting && (
              <button
                onClick={() => onViewChange('results')}
                className="w-full py-2 px-3 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl text-xs font-bold flex items-center justify-between transition-colors shadow-xs cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 size={15} className="text-teal-600 shrink-0" />
                  <span className="truncate">Latest Energy: {calculationResult.totalEnergyRy.toFixed(6)} Ry</span>
                </div>
                <div className="flex items-center gap-1 text-teal-700 shrink-0">
                  <span>Results</span>
                  <ChevronRight size={14} />
                </div>
              </button>
            )}
          </div>
        )}

        {/* ======================================================== */}
        {/* VIEW 3: RESULTS DASHBOARD                                */}
        {/* ======================================================== */}
        {activeView === 'results' && (
          <div className="flex-1 flex flex-col min-h-0">
            <ResultsDashboard
              structure={structure}
              params={params}
              onParamsChange={onParamsChange}
              calculationResult={calculationResult}
              onCalculationComplete={onCalculationComplete}
              onTrajectoryFramePreview={onTrajectoryFramePreview}
              onApplyStructureToEditor={onApplyStructureToEditor}
              workDir={workDir}
              mpiCores={mpiCores}
              ompThreads={ompThreads}
              activeFolderLabel={activeFolderLabel}
              permissionState={permissionState}
              isLiveWatching={isLiveWatching}
              onToggleLiveWatching={onToggleLiveWatching}
              isScanning={isScanning}
              lastSyncedAt={lastSyncedAt}
              folderFiles={folderFiles}
              parsedMap={parsedMap}
              selectedFilePath={selectedFilePath}
              onSelectFilePath={onSelectFilePath}
              onOpenProjectFolder={onOpenProjectFolder}
              onReconnectFolder={onReconnectFolder}
              onRefreshFolder={onRefreshFolder}
              onFallbackFolderFiles={onFallbackFolderFiles}
              onManualOutFiles={onManualOutFiles}
            />
          </div>
        )}
      </div>

      {/* ======================================================== */}
      {/* RUN COMMAND PROMPT MODAL                                 */}
      {/* ======================================================== */}
      {showRunPromptModal && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          onClick={() => setShowRunPromptModal(false)}
        >
          <div
            className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2">
                <Terminal size={18} className="text-teal-600" />
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    {isDesktop ? 'Execute Quantum ESPRESSO Command' : 'Run Quantum ESPRESSO from Command Line'}
                  </h3>
                  <p className="text-[10px] text-slate-500">
                    {isDesktop
                      ? `Will sync ${inputFileName} & execute directly via ${execShell.toUpperCase()}`
                      : 'Copy & run in your terminal, or install the Windows Desktop App for 1-click CLI execution'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowRunPromptModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 space-y-3">
              {/* Target Folder Info */}
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Project Folder</span>
                  <span className="font-mono font-bold text-slate-800 truncate block">
                    {activeFolderLabel || workDir || '(Will prompt to choose folder)'}
                  </span>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200 shrink-0">
                  {execShell.toUpperCase()}
                </span>
              </div>

              {/* Editable Command Prompt Input */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                    Command to Execute
                  </label>
                  <button
                    onClick={() => handleCopyCommand(promptCommand)}
                    className="text-[10px] font-bold text-teal-700 hover:text-teal-800 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCommand ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedCommand ? 'Copied!' : 'Copy Command'}</span>
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={promptCommand}
                  onChange={(e) => {
                    setPromptCommand(e.target.value);
                    if (isDesktop) setCustomCommandOverride(e.target.value);
                  }}
                  spellCheck={false}
                  className="w-full bg-slate-900 text-teal-300 font-mono text-xs p-3 rounded-xl border border-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500 resize-none"
                />
              </div>

              {isDesktop ? (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    onClick={handleOpenExternalTerminal}
                    className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Terminal size={13} />
                    <span>Open Terminal</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setShowRunPromptModal(false)}
                      className="px-3 py-2 text-xs text-slate-600 hover:bg-slate-100 rounded-xl font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleConfirmDesktopExecute}
                      className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      <Play size={13} />
                      <span>Run Now</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2 text-[11px] text-amber-900">
                    <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                    <div className="leading-snug">
                      Web browsers cannot spawn local executables (<code className="font-mono">pw.x</code>). Paste the command above in your terminal, or install <strong>Seal Desktop for Windows</strong> to execute directly with live console &amp; Results tracking.
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={async () => {
                        if (onSave) await onSave();
                        handleCopyCommand(promptCommand);
                      }}
                      className="py-2 px-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Copy size={13} />
                      <span>Save &amp; Copy Command</span>
                    </button>
                    <button
                      onClick={handleDownloadRunnerScript}
                      className="py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download size={13} className="text-teal-600" />
                      <span>
                        Download {execShell === 'powershell' || execShell === 'cmd' ? 'run_qe.bat' : 'run_mpi.sh'}
                      </span>
                    </button>
                  </div>

                  <a
                    href={WINDOWS_INSTALLER_RELEASE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 shadow-sm transition-colors"
                  >
                    <MonitorDown size={15} className="text-teal-400" />
                    <span>Download Seal Desktop Installer for Windows (.exe)</span>
                  </a>

                  <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                    <button
                      onClick={handleLoadSamplePreview}
                      className="text-[11px] text-slate-500 hover:text-teal-700 font-semibold underline cursor-pointer"
                    >
                      Preview sample output in Results tab
                    </button>
                    <button
                      onClick={() => setShowRunPromptModal(false)}
                      className="px-3 py-1 text-xs text-slate-500 hover:text-slate-800 font-semibold cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Runner Script Preview Modal */}
      {showScriptModal && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          onClick={() => setShowScriptModal(false)}
        >
          <div
            className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2">
                <Terminal size={18} className="text-teal-600" />
                <h3 className="font-bold text-slate-900 text-sm">
                  Runner Script ({execShell === 'powershell' || execShell === 'cmd' ? 'run_qe.bat' : 'run_mpi.sh'})
                </h3>
              </div>
              <button
                onClick={() => setShowScriptModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <textarea
                className="w-full h-60 bg-slate-900 text-teal-300 font-mono text-[11px] p-3 rounded-xl resize-none focus:outline-none leading-relaxed"
                value={execShell === 'powershell' || execShell === 'cmd' ? currentWindowsBatScript : currentBashScript}
                readOnly
                spellCheck={false}
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={handleDownloadRunnerScript}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} />
                  <span>Download</span>
                </button>
                <button
                  onClick={handleCopyScript}
                  className="px-4 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedScript ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedScript ? 'Copied!' : 'Copy Script'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};

export default React.memo(RightPanel);
