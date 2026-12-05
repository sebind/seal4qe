import { useState, useEffect, useCallback, useRef } from 'react';
import { CrystalStructure, QEParams } from '../types';
import { parseQEOutputLog, ParsedQELogData } from '../utils/qeParser';
import { tryLocalParse } from '../utils/localParsers';
import {
  generateQEInput,
  generatePPInput,
  generatePHInput,
  generateConvergenceInputs,
  generateConvergenceBatchScript,
} from '../utils/qeGenerator';
import { getDesktopAPI } from '../utils/desktopBridge';
import {
  StoredProjectEntry,
  LocalOutFileEntry,
  LoadedLocalProject,
  isFileSystemAccessSupported,
  isRunningInIframe,
  queryDirectoryPermission,
  getWritePermission,
  getReadPermission,
  getRecentProjects,
  saveRecentProject,
  removeRecentProject,
  getActiveProjectId,
  setActiveProjectId,
  retrieveHandle,
  readProjectFromDirectory,
  scanOutFilesIncremental,
  writeProjectInputFilesToDirectory,
  writeFileToDirectory,
} from '../utils/nativeFileSystem';

export type FolderPermissionState = 'none' | 'prompt' | 'granted' | 'readonly';

const DESKTOP_RECENT_KEY = 'seal_desktop_recent_projects_v1';
const DESKTOP_ACTIVE_KEY = 'seal_desktop_active_project_v1';

interface CachedParseEntry {
  lastModified: number;
  size: number;
  parsed: ParsedQELogData;
}

export interface ProjectWorkspaceOptions {
  onProjectLoaded?: (loaded: LoadedLocalProject, project: StoredProjectEntry) => void;
  onNotify?: (notification: { message: string; detail?: string; type: 'success' | 'info' | 'error' }) => void;
  onIframeBlocked?: () => void;
}

function loadDesktopProjectsFromStorage(): StoredProjectEntry[] {
  try {
    const raw = localStorage.getItem(DESKTOP_RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p) => p && p.id && p.fullPath) : [];
  } catch {
    return [];
  }
}

function saveDesktopProjectsToStorage(list: StoredProjectEntry[], activeId: string | null) {
  try {
    localStorage.setItem(DESKTOP_RECENT_KEY, JSON.stringify(list.slice(0, 12)));
    if (activeId) localStorage.setItem(DESKTOP_ACTIVE_KEY, activeId);
    else localStorage.removeItem(DESKTOP_ACTIVE_KEY);
  } catch {}
}

export function useProjectWorkspace(options: ProjectWorkspaceOptions = {}) {
  const { onProjectLoaded, onNotify, onIframeBlocked } = options;
  const desktopAPI = getDesktopAPI();
  const isDesktop = !!desktopAPI;

  const [recentProjects, setRecentProjects] = useState<StoredProjectEntry[]>([]);
  const [activeProject, setActiveProject] = useState<StoredProjectEntry | null>(null);
  const [permissionState, setPermissionState] = useState<FolderPermissionState>('none');

  // Live output watching state
  const [isLiveWatching, setIsLiveWatching] = useState<boolean>(true);
  const [autoSaveInputs, setAutoSaveInputs] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [liveUpdateCount, setLiveUpdateCount] = useState<number>(0);

  // Watched output files & incremental parse cache
  const [folderFiles, setFolderFiles] = useState<LocalOutFileEntry[]>([]);
  const [parsedMap, setParsedMap] = useState<Map<string, ParsedQELogData>>(() => new Map());
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [fallbackFolderName, setFallbackFolderName] = useState<string | null>(null);

  const filesByPathRef = useRef<Map<string, LocalOutFileEntry>>(new Map());
  const parseCacheRef = useRef<Map<string, CachedParseEntry>>(new Map());
  const scanInFlightRef = useRef<boolean>(false);
  const activeHandleRef = useRef<any>(null);
  const activeDesktopPathRef = useRef<string | null>(null);

  const onProjectLoadedRef = useRef(onProjectLoaded);
  const onNotifyRef = useRef(onNotify);
  const onIframeBlockedRef = useRef(onIframeBlocked);
  onProjectLoadedRef.current = onProjectLoaded;
  onNotifyRef.current = onNotify;
  onIframeBlockedRef.current = onIframeBlocked;

  activeHandleRef.current = activeProject?.dirHandle ?? null;
  activeDesktopPathRef.current = isDesktop ? (activeProject?.fullPath ?? null) : null;

  const rebuildParsedMap = useCallback((files: LocalOutFileEntry[]) => {
    const nextParsed = new Map<string, ParsedQELogData>();
    const nextCache = new Map<string, CachedParseEntry>();

    for (const f of files) {
      const cached = parseCacheRef.current.get(f.path);
      if (cached && cached.lastModified === f.lastModified && cached.size === f.size) {
        nextParsed.set(f.path, cached.parsed);
        nextCache.set(f.path, cached);
      } else {
        const parsed = parseQEOutputLog(f.content);
        nextParsed.set(f.path, parsed);
        nextCache.set(f.path, { lastModified: f.lastModified, size: f.size, parsed });
      }
    }

    parseCacheRef.current = nextCache;
    setParsedMap(nextParsed);
    return nextParsed;
  }, []);

  // Incremental scan (works natively via Electron fs OR via Browser File System Access API)
  const scanActiveFolder = useCallback(
    async (opts?: { forceFull?: boolean; silent?: boolean; handleOverride?: any; pathOverride?: string }) => {
      if (scanInFlightRef.current) return false;

      // Desktop native filesystem path
      if (desktopAPI) {
        const dirPath = opts?.pathOverride ?? activeDesktopPathRef.current;
        if (!dirPath) return false;

        scanInFlightRef.current = true;
        if (!opts?.silent) setIsScanning(true);
        try {
          const prevMap = opts?.forceFull ? new Map<string, LocalOutFileEntry>() : filesByPathRef.current;
          const knownMeta: Record<string, { lastModified: number; size: number }> = {};
          prevMap.forEach((v, k) => {
            knownMeta[k] = { lastModified: v.lastModified, size: v.size };
          });

          const scan = await desktopAPI.scanOutFiles(dirPath, knownMeta);
          if (!scan.ok) return false;

          let hasChanges = scan.removedPaths.length > 0;
          const merged: LocalOutFileEntry[] = [];
          for (const item of scan.files) {
            const lower = item.name.toLowerCase();
            if (
              !lower.endsWith('.out') &&
              !lower.endsWith('.dos') &&
              !lower.endsWith('.gnu') &&
              !lower.endsWith('.bands')
            ) {
              continue;
            }
            if (item.unchanged && prevMap.has(item.path)) {
              merged.push(prevMap.get(item.path)!);
            } else {
              hasChanges = true;
              merged.push({
                name: item.name,
                path: item.path,
                content: item.content ?? '',
                lastModified: item.lastModified,
                size: item.size,
              });
            }
          }

          const nextMap = new Map<string, LocalOutFileEntry>();
          merged.forEach((f) => nextMap.set(f.path, f));
          filesByPathRef.current = nextMap;
          setLastSyncedAt(Date.now());

          if (hasChanges || opts?.forceFull) {
            setFolderFiles(merged);
            rebuildParsedMap(merged);
            if (hasChanges) setLiveUpdateCount((c) => c + 1);
            setSelectedFilePath((prev) => {
              if (prev && nextMap.has(prev)) return prev;
              const preferredOut = merged.find((f) => f.name.toLowerCase().endsWith('.out'));
              return preferredOut?.path || merged[0]?.path || '';
            });
          }
          return hasChanges;
        } catch (err) {
          console.warn('Desktop folder scan error:', err);
          return false;
        } finally {
          scanInFlightRef.current = false;
          if (!opts?.silent) setIsScanning(false);
        }
      }

      // Browser File System Access API path
      const handle = opts?.handleOverride ?? activeHandleRef.current;
      if (!handle) return false;

      scanInFlightRef.current = true;
      if (!opts?.silent) setIsScanning(true);

      try {
        const readPerm = await queryDirectoryPermission(handle, 'read');
        if (readPerm !== 'granted') {
          setPermissionState(readPerm === 'prompt' ? 'prompt' : 'none');
          return false;
        }

        const prevMap = opts?.forceFull ? new Map<string, LocalOutFileEntry>() : filesByPathRef.current;
        const scan = await scanOutFilesIncremental(handle, prevMap);

        const outOnly = scan.files.filter((f) => {
          const lower = f.name.toLowerCase();
          return (
            lower.endsWith('.out') ||
            lower.endsWith('.dos') ||
            lower.endsWith('.gnu') ||
            lower.endsWith('.bands')
          );
        });

        const nextMap = new Map<string, LocalOutFileEntry>();
        outOnly.forEach((f) => nextMap.set(f.path, f));
        filesByPathRef.current = nextMap;

        setLastSyncedAt(Date.now());

        if (scan.hasChanges || opts?.forceFull) {
          setFolderFiles(outOnly);
          rebuildParsedMap(outOnly);
          if (scan.changedPaths.length > 0) {
            setLiveUpdateCount((c) => c + 1);
          }

          setSelectedFilePath((prev) => {
            if (prev && nextMap.has(prev)) return prev;
            const preferredOut = outOnly.find((f) => f.name.toLowerCase().endsWith('.out'));
            return preferredOut?.path || outOnly[0]?.path || '';
          });
        }
        return scan.hasChanges;
      } catch (err) {
        console.warn('Folder scan error:', err);
        return false;
      } finally {
        scanInFlightRef.current = false;
        if (!opts?.silent) setIsScanning(false);
      }
    },
    [desktopAPI, rebuildParsedMap]
  );

  // Restore saved projects & active project on startup
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      if (desktopAPI) {
        const projects = loadDesktopProjectsFromStorage();
        const activeId = localStorage.getItem(DESKTOP_ACTIVE_KEY);
        if (cancelled) return;
        setRecentProjects(projects);
        const target = (activeId ? projects.find((p) => p.id === activeId) : null) || projects[0] || null;
        if (target) {
          setActiveProject(target);
          activeDesktopPathRef.current = target.fullPath;
          setPermissionState('granted');
          await scanActiveFolder({ forceFull: true, pathOverride: target.fullPath });
        }
        return;
      }

      try {
        let projects = await getRecentProjects();
        let activeId = await getActiveProjectId();

        if (projects.length === 0) {
          const legacyProj = await retrieveHandle('projectDirHandle');
          const legacyParentName = await retrieveHandle('parentDirName');
          const legacyProjName = await retrieveHandle('projectFolderName');
          if (legacyProj && legacyProjName) {
            const migrated: StoredProjectEntry = {
              id: `proj_${Date.now()}`,
              name: legacyProjName,
              parentName: legacyParentName || undefined,
              fullPath: legacyParentName ? `${legacyParentName}/${legacyProjName}` : legacyProjName,
              lastOpened: Date.now(),
              dirHandle: legacyProj,
            };
            projects = await saveRecentProject(migrated);
            activeId = migrated.id;
          }
        }

        if (cancelled) return;
        setRecentProjects(projects);

        const target =
          (activeId ? projects.find((p) => p.id === activeId) : null) || projects[0] || null;

        if (target && target.dirHandle) {
          setActiveProject(target);
          activeHandleRef.current = target.dirHandle;
          const rwPerm = await queryDirectoryPermission(target.dirHandle, 'readwrite');
          const rPerm = rwPerm === 'granted' ? 'granted' : await queryDirectoryPermission(target.dirHandle, 'read');

          if (cancelled) return;
          if (rwPerm === 'granted') {
            setPermissionState('granted');
            await scanActiveFolder({ forceFull: true, handleOverride: target.dirHandle });
          } else if (rPerm === 'granted') {
            setPermissionState('readonly');
            await scanActiveFolder({ forceFull: true, handleOverride: target.dirHandle });
          } else {
            setPermissionState('prompt');
          }
        }
      } catch (err) {
        console.warn('Could not restore project workspace:', err);
      }
    };
    init();
    return () => {
      cancelled = true;
    };
  }, [desktopAPI, scanActiveFolder]);

  // Continuous live polling for QE output files in the active local project folder
  useEffect(() => {
    const hasTarget = isDesktop ? !!activeProject?.fullPath : !!activeProject?.dirHandle;
    if (!hasTarget || !isLiveWatching) return;
    if (permissionState !== 'granted' && permissionState !== 'readonly') return;

    const poll = () => {
      if (document.visibilityState === 'visible') {
        scanActiveFolder({ silent: true });
      }
    };

    const intervalId = window.setInterval(poll, isDesktop ? 1500 : 2000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        scanActiveFolder({ silent: true });
      }
    };
    const onFocus = () => {
      scanActiveFolder({ silent: true });
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [isDesktop, activeProject?.fullPath, activeProject?.dirHandle, isLiveWatching, permissionState, scanActiveFolder]);

  // Helper: activate a native desktop folder path
  const activateDesktopPathProject = useCallback(
    async (
      dirPath: string,
      meta: { name: string; formula?: string; calculation?: string },
      loadContents: boolean
    ): Promise<StoredProjectEntry> => {
      const existingList = loadDesktopProjectsFromStorage();
      const existing = existingList.find((p) => p.fullPath === dirPath);
      const entry: StoredProjectEntry = {
        id: existing?.id || `desk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: meta.name,
        fullPath: dirPath,
        formula: meta.formula ?? existing?.formula,
        calculation: meta.calculation ?? existing?.calculation,
        lastOpened: Date.now(),
        dirHandle: null,
      };
      const updatedList = [entry, ...existingList.filter((p) => p.id !== entry.id && p.fullPath !== dirPath)].slice(0, 12);
      saveDesktopProjectsToStorage(updatedList, entry.id);

      setRecentProjects(updatedList);
      setActiveProject(entry);
      setFallbackFolderName(null);
      activeDesktopPathRef.current = dirPath;
      setPermissionState('granted');

      filesByPathRef.current = new Map();
      parseCacheRef.current = new Map();
      setFolderFiles([]);
      setParsedMap(new Map());
      setSelectedFilePath('');

      if (loadContents && desktopAPI) {
        const readRes = await desktopAPI.readProjectDir(dirPath);
        let loaded: LoadedLocalProject = { structure: null, params: null };
        if (readRes.ok && readRes.projectJson) {
          try {
            const data = JSON.parse(readRes.projectJson);
            loaded = {
              structure: data?.structure?.atoms?.length > 0 ? data.structure : null,
              params: data?.params?.control && data?.params?.system ? data.params : null,
              sourceFile: 'seal_project.json',
              meta: { calculation: data.calculation, prefix: data.prefix, formula: data.formula, savedAt: data.savedAt },
            };
          } catch {}
        } else if (readRes.ok && readRes.structureFile) {
          const parsed = tryLocalParse(readRes.structureFile.content, readRes.structureFile.name);
          if (parsed && parsed.atoms.length > 0) {
            loaded = { structure: parsed, params: null, sourceFile: readRes.structureFile.name, meta: { formula: parsed.formula } };
          }
        }
        if (loaded.structure || loaded.params) {
          const enriched: StoredProjectEntry = {
            ...entry,
            formula: loaded.meta?.formula || loaded.structure?.formula || entry.formula,
            calculation: loaded.meta?.calculation || loaded.params?.control?.calculation || entry.calculation,
          };
          const refreshed = [enriched, ...updatedList.filter((p) => p.id !== enriched.id)];
          saveDesktopProjectsToStorage(refreshed, enriched.id);
          setRecentProjects(refreshed);
          setActiveProject(enriched);
          onProjectLoadedRef.current?.(loaded, enriched);
        }
      }

      await scanActiveFolder({ forceFull: true, pathOverride: dirPath });
      return entry;
    },
    [desktopAPI, scanActiveFolder]
  );

  // Helper: write complete project files to a desktop path
  const writeDesktopProjectFiles = useCallback(
    async (
      dirPath: string,
      folderName: string,
      structure: CrystalStructure,
      params: QEParams,
      execOpts?: { mpiCores?: number; ompThreads?: number; pwPath?: string; mpiExecutable?: string }
    ) => {
      if (!desktopAPI) return null;
      const prefix = params?.control?.prefix || structure.formula || 'pwscf';
      const calculation = params?.control?.calculation || 'scf';
      const inputFileName = `${calculation}.${prefix}.in`;
      const mpiCores = execOpts?.mpiCores ?? 4;
      const ompThreads = execOpts?.ompThreads ?? 2;
      const pwPath = execOpts?.pwPath?.trim() || 'pw.x';
      const mpiExecutable = execOpts?.mpiExecutable?.trim() || 'mpirun';

      const updatedParams: QEParams = {
        ...params,
        control: {
          ...params.control,
          calculation: calculation as any,
          outdir: './',
          prefix,
        },
      };

      const inputContent = generateQEInput(structure, updatedParams);
      const ppContent = generatePPInput(updatedParams);
      const phContent = generatePHInput(updatedParams);

      const bashScript = `#!/bin/bash
export OMP_NUM_THREADS=${ompThreads}
${mpiExecutable} -np ${mpiCores} ${pwPath} -in ${inputFileName} > ${calculation}.${prefix}.out
`;
      const batScript = `@echo off
set OMP_NUM_THREADS=${ompThreads}
${mpiExecutable === 'mpirun' ? 'mpiexec' : mpiExecutable} -n ${mpiCores} ${pwPath} -in ${inputFileName} > ${calculation}.${prefix}.out
pause
`;
      const projectJson = JSON.stringify(
        {
          app: 'SEAL Quantum ESPRESSO Studio',
          version: '1.2',
          savedAt: new Date().toISOString(),
          projectFolder: folderName,
          fullPath: dirPath,
          calculation,
          prefix,
          outdir: './',
          formula: structure.formula || prefix,
          structure,
          params: updatedParams,
          inputFileName,
        },
        null,
        2
      );

      const filesToWrite: { relativePath: string; content: string }[] = [
        { relativePath: inputFileName, content: inputContent },
        { relativePath: 'pw.in', content: inputContent },
        { relativePath: 'pp.in', content: ppContent },
        { relativePath: 'ph.in', content: phContent },
        { relativePath: 'run_mpi.sh', content: bashScript },
        { relativePath: 'run_qe.bat', content: batScript },
        { relativePath: 'seal_project.json', content: projectJson },
      ];

      if (params?.system?.convergence_test?.enabled) {
        const convFiles = generateConvergenceInputs(structure, updatedParams);
        for (const cf of convFiles) {
          filesToWrite.push({ relativePath: `convergence_tests/${cf.filename}`, content: cf.content });
        }
        if (convFiles.length > 0) {
          filesToWrite.push({
            relativePath: 'convergence_tests/run_convergence.sh',
            content: generateConvergenceBatchScript(convFiles, { pwPath, mpiCores, mpiExecutable }),
          });
        }
      }

      const writeRes = await desktopAPI.writeFiles(dirPath, filesToWrite);
      if (!writeRes.ok) {
        throw new Error(writeRes.error || 'Failed to write project files');
      }

      const pseudoNames = Object.values(updatedParams.atomic_species || {})
        .map((sp) => sp.pseudo)
        .filter(Boolean);
      if (pseudoNames.length > 0) {
        await desktopAPI.copyPseudopotentials(dirPath, pseudoNames);
      }

      return { inputFileName, updatedParams };
    },
    [desktopAPI]
  );

  // Helper to activate a browser directory handle as a project
  const activateDirectoryProject = useCallback(
    async (
      dirHandle: any,
      meta: { name: string; parentName?: string; formula?: string; calculation?: string },
      loadContents: boolean
    ): Promise<StoredProjectEntry> => {
      const fullPath = meta.parentName ? `${meta.parentName}/${meta.name}` : meta.name;
      const existing = recentProjects.find((p) => p.fullPath === fullPath);
      const entry: StoredProjectEntry = {
        id: existing?.id || `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: meta.name,
        parentName: meta.parentName,
        fullPath,
        formula: meta.formula ?? existing?.formula,
        calculation: meta.calculation ?? existing?.calculation,
        lastOpened: Date.now(),
        dirHandle,
      };

      const updatedList = await saveRecentProject(entry);
      setRecentProjects(updatedList);
      setActiveProject(entry);
      setFallbackFolderName(null);
      activeHandleRef.current = dirHandle;

      const rwPerm = await queryDirectoryPermission(dirHandle, 'readwrite');
      setPermissionState(rwPerm === 'granted' ? 'granted' : 'readonly');

      filesByPathRef.current = new Map();
      parseCacheRef.current = new Map();
      setFolderFiles([]);
      setParsedMap(new Map());
      setSelectedFilePath('');

      if (loadContents) {
        const loaded = await readProjectFromDirectory(dirHandle);
        if (loaded.structure || loaded.params) {
          const enriched: StoredProjectEntry = {
            ...entry,
            formula: loaded.meta?.formula || loaded.structure?.formula || entry.formula,
            calculation: loaded.meta?.calculation || loaded.params?.control?.calculation || entry.calculation,
          };
          const refreshedList = await saveRecentProject(enriched);
          setRecentProjects(refreshedList);
          setActiveProject(enriched);
          onProjectLoadedRef.current?.(loaded, enriched);
        }
      }

      await scanActiveFolder({ forceFull: true, handleOverride: dirHandle });
      return entry;
    },
    [recentProjects, scanActiveFolder]
  );

  const openLocalProjectFolder = useCallback(async (): Promise<boolean> => {
    if (desktopAPI) {
      const res = await desktopAPI.pickDirectory({ title: 'Open Quantum ESPRESSO Project Folder' });
      if (res.canceled || !res.path) return true;
      const entry = await activateDesktopPathProject(res.path, { name: res.name || res.path }, true);
      onNotifyRef.current?.({
        message: `Project folder opened: ${entry.name}`,
        detail: `${entry.fullPath} — native Read/Write & live .out monitoring active.`,
        type: 'success',
      });
      return true;
    }

    if (!isFileSystemAccessSupported()) {
      return false;
    }
    try {
      const dirHandle = await (window as any).showDirectoryPicker({
        id: 'seal_qe_project_dir',
        mode: 'readwrite',
      });
      if (!dirHandle) return false;

      const hasWrite = await getWritePermission(dirHandle);
      if (!hasWrite) {
        const hasRead = await getReadPermission(dirHandle);
        if (!hasRead) {
          onNotifyRef.current?.({
            message: 'Folder access denied',
            detail: 'Permission is required to read and write files in your project folder.',
            type: 'error',
          });
          return false;
        }
      }

      const entry = await activateDirectoryProject(dirHandle, { name: dirHandle.name }, true);
      onNotifyRef.current?.({
        message: `Project folder linked: ${entry.name}`,
        detail: hasWrite
          ? 'Read/Write access enabled. Live watching for QE .out files is active.'
          : 'Read-only access enabled. Live watching for QE .out files is active.',
        type: 'success',
      });
      return true;
    } catch (err: any) {
      if (err?.name === 'AbortError') return true;
      console.warn('openLocalProjectFolder failed:', err);
      if (isRunningInIframe()) {
        onIframeBlockedRef.current?.();
      }
      return false;
    }
  }, [desktopAPI, activateDesktopPathProject, activateDirectoryProject]);

  const createNewProjectFolder = useCallback(
    async (
      structure: CrystalStructure,
      params: QEParams,
      execOpts?: { mpiCores?: number; ompThreads?: number; pwPath?: string; mpiExecutable?: string }
    ): Promise<{
      success: boolean;
      inputFileName?: string;
      updatedParams?: QEParams;
      folderPath?: string;
    }> => {
      const prefix = params?.control?.prefix || structure.formula || 'pwscf';
      const calculation = params?.control?.calculation || 'scf';
      const targetFolderName = `qe_${prefix}_${calculation}`;

      if (desktopAPI) {
        const pick = await desktopAPI.pickDirectory({ title: 'Select Parent Directory for New QE Project Folder' });
        if (pick.canceled || !pick.path) return { success: true };

        const created = await desktopAPI.createProjectFolder(pick.path, targetFolderName);
        if (!created.ok || !created.path) {
          onNotifyRef.current?.({
            message: 'Could not create project folder',
            detail: created.error,
            type: 'error',
          });
          return { success: false };
        }

        const saveRes = await writeDesktopProjectFiles(created.path, targetFolderName, structure, params, execOpts);
        if (!saveRes) return { success: false };

        const entry = await activateDesktopPathProject(
          created.path,
          { name: targetFolderName, formula: structure.formula || prefix, calculation },
          false
        );

        onNotifyRef.current?.({
          message: 'Project folder created!',
          detail: `Saved ${saveRes.inputFileName}, scripts & pseudopotentials in ${entry.fullPath}`,
          type: 'success',
        });

        return {
          success: true,
          inputFileName: saveRes.inputFileName,
          updatedParams: saveRes.updatedParams,
          folderPath: entry.fullPath,
        };
      }

      if (!isFileSystemAccessSupported()) {
        return { success: false };
      }

      try {
        const chosenParentDir = await (window as any).showDirectoryPicker({
          id: 'seal_qe_workspace',
          mode: 'readwrite',
        });
        if (!chosenParentDir) return { success: false };

        const hasWritePerm = await getWritePermission(chosenParentDir);
        if (!hasWritePerm) {
          onNotifyRef.current?.({
            message: 'Write permission denied',
            detail: 'Please grant read/write permission to create the project folder.',
            type: 'error',
          });
          return { success: false };
        }

        const projectDir = await chosenParentDir.getDirectoryHandle(targetFolderName, { create: true });
        await getWritePermission(projectDir);

        const saveRes = await writeProjectInputFilesToDirectory(projectDir, {
          structure,
          params,
          prefix,
          calculation,
          parentDirName: chosenParentDir.name,
          projectFolderName: targetFolderName,
          ...execOpts,
        });

        const entry = await activateDirectoryProject(
          projectDir,
          {
            name: targetFolderName,
            parentName: chosenParentDir.name,
            formula: structure.formula || prefix,
            calculation,
          },
          false
        );

        onNotifyRef.current?.({
          message: 'Project folder created & linked!',
          detail: `Saved ${saveRes.inputFileName} & scripts in "${entry.fullPath}". Live .out monitoring is active.`,
          type: 'success',
        });

        return {
          success: true,
          inputFileName: saveRes.inputFileName,
          updatedParams: saveRes.updatedParams,
          folderPath: entry.fullPath,
        };
      } catch (err: any) {
        if (err?.name === 'AbortError') return { success: true };
        console.warn('createNewProjectFolder failed:', err);
        if (isRunningInIframe()) {
          onIframeBlockedRef.current?.();
        }
        return { success: false };
      }
    },
    [desktopAPI, writeDesktopProjectFiles, activateDesktopPathProject, activateDirectoryProject]
  );

  const switchToRecentProject = useCallback(
    async (projectId: string): Promise<boolean> => {
      const target = recentProjects.find((p) => p.id === projectId);
      if (!target) return false;

      if (desktopAPI) {
        await activateDesktopPathProject(
          target.fullPath,
          { name: target.name, formula: target.formula, calculation: target.calculation },
          true
        );
        onNotifyRef.current?.({
          message: `Switched to project "${target.name}"`,
          detail: target.fullPath,
          type: 'info',
        });
        return true;
      }

      if (!target.dirHandle) return false;

      const hasWrite = await getWritePermission(target.dirHandle);
      const hasRead = hasWrite || (await getReadPermission(target.dirHandle));
      if (!hasRead) {
        onNotifyRef.current?.({
          message: `Cannot access "${target.name}"`,
          detail: 'Permission was denied or the folder was moved. Try opening it again.',
          type: 'error',
        });
        return false;
      }

      await activateDirectoryProject(
        target.dirHandle,
        {
          name: target.name,
          parentName: target.parentName,
          formula: target.formula,
          calculation: target.calculation,
        },
        true
      );

      onNotifyRef.current?.({
        message: `Switched to project "${target.name}"`,
        detail: `Working in "${target.fullPath}" with live .out sync enabled.`,
        type: 'info',
      });
      return true;
    },
    [desktopAPI, recentProjects, activateDesktopPathProject, activateDirectoryProject]
  );

  const reconnectActiveFolder = useCallback(async (): Promise<boolean> => {
    if (desktopAPI && activeProject?.fullPath) {
      setPermissionState('granted');
      await scanActiveFolder({ forceFull: true, pathOverride: activeProject.fullPath });
      return true;
    }

    if (!activeProject?.dirHandle) {
      return await openLocalProjectFolder();
    }
    const hasWrite = await getWritePermission(activeProject.dirHandle);
    const hasRead = hasWrite || (await getReadPermission(activeProject.dirHandle));
    if (!hasRead) {
      onNotifyRef.current?.({
        message: 'Folder reconnect declined',
        detail: 'Please grant access to resume reading & writing project files.',
        type: 'error',
      });
      return false;
    }

    setPermissionState(hasWrite ? 'granted' : 'readonly');
    const loaded = await readProjectFromDirectory(activeProject.dirHandle);
    if (loaded.structure || loaded.params) {
      onProjectLoadedRef.current?.(loaded, activeProject);
    }
    await scanActiveFolder({ forceFull: true, handleOverride: activeProject.dirHandle });

    onNotifyRef.current?.({
      message: `Reconnected "${activeProject.name}"`,
      detail: 'Read/write sync and live .out watching resumed.',
      type: 'success',
    });
    return true;
  }, [desktopAPI, activeProject, openLocalProjectFolder, scanActiveFolder]);

  const saveToActiveProject = useCallback(
    async (
      structure: CrystalStructure,
      params: QEParams,
      opts?: { silent?: boolean; mpiCores?: number; ompThreads?: number; pwPath?: string; mpiExecutable?: string }
    ): Promise<{ saved: boolean; updatedParams?: QEParams; inputFileName?: string }> => {
      if (desktopAPI && activeProject?.fullPath) {
        try {
          const saveRes = await writeDesktopProjectFiles(
            activeProject.fullPath,
            activeProject.name,
            structure,
            params,
            opts
          );
          if (!saveRes) return { saved: false };

          const updatedEntry: StoredProjectEntry = {
            ...activeProject,
            formula: structure.formula || params?.control?.prefix || 'pwscf',
            calculation: params?.control?.calculation || 'scf',
            lastOpened: Date.now(),
          };
          const list = loadDesktopProjectsFromStorage();
          const updatedList = [updatedEntry, ...list.filter((p) => p.id !== updatedEntry.id)].slice(0, 12);
          saveDesktopProjectsToStorage(updatedList, updatedEntry.id);
          setRecentProjects(updatedList);
          setActiveProject(updatedEntry);

          if (!opts?.silent) {
            onNotifyRef.current?.({
              message: 'Project synced to local folder!',
              detail: `Updated ${saveRes.inputFileName} & scripts in ${activeProject.fullPath}`,
              type: 'success',
            });
          }
          return { saved: true, updatedParams: saveRes.updatedParams, inputFileName: saveRes.inputFileName };
        } catch (err: any) {
          console.warn('Desktop save failed:', err);
          return { saved: false };
        }
      }

      if (!activeProject?.dirHandle) {
        return { saved: false };
      }

      try {
        const perm = opts?.silent
          ? (await queryDirectoryPermission(activeProject.dirHandle, 'readwrite')) === 'granted'
          : await getWritePermission(activeProject.dirHandle);

        if (!perm) {
          if (!opts?.silent) setPermissionState('prompt');
          return { saved: false };
        }

        const prefix = params?.control?.prefix || structure.formula || 'pwscf';
        const calculation = params?.control?.calculation || 'scf';

        const saveRes = await writeProjectInputFilesToDirectory(activeProject.dirHandle, {
          structure,
          params,
          prefix,
          calculation,
          parentDirName: activeProject.parentName || '',
          projectFolderName: activeProject.name,
          mpiCores: opts?.mpiCores,
          ompThreads: opts?.ompThreads,
          pwPath: opts?.pwPath,
          mpiExecutable: opts?.mpiExecutable,
        });

        setPermissionState('granted');
        const updatedEntry: StoredProjectEntry = {
          ...activeProject,
          formula: structure.formula || prefix,
          calculation,
          lastOpened: Date.now(),
        };
        const updatedList = await saveRecentProject(updatedEntry);
        setRecentProjects(updatedList);
        setActiveProject(updatedEntry);

        if (!opts?.silent) {
          onNotifyRef.current?.({
            message: 'Project synced to local folder!',
            detail: `Updated ${saveRes.inputFileName}, pw.in, run_mpi.sh & seal_project.json in "${activeProject.fullPath}".`,
            type: 'success',
          });
        }
        return { saved: true, updatedParams: saveRes.updatedParams, inputFileName: saveRes.inputFileName };
      } catch (err) {
        console.warn('saveToActiveProject failed:', err);
        return { saved: false };
      }
    },
    [desktopAPI, activeProject, writeDesktopProjectFiles]
  );

  const writeOutputFileToActiveProject = useCallback(
    async (fileName: string, content: string): Promise<boolean> => {
      if (desktopAPI && activeProject?.fullPath) {
        const res = await desktopAPI.writeFiles(activeProject.fullPath, [
          { relativePath: fileName, content },
        ]);
        if (res.ok) {
          await scanActiveFolder({ silent: true });
        }
        return res.ok;
      }

      if (!activeProject?.dirHandle) return false;
      const ok = await writeFileToDirectory(activeProject.dirHandle, fileName, content);
      if (ok) {
        await scanActiveFolder({ silent: true });
      }
      return ok;
    },
    [desktopAPI, activeProject, scanActiveFolder]
  );

  const unlinkProject = useCallback(
    async (projectId: string) => {
      if (desktopAPI) {
        const updated = loadDesktopProjectsFromStorage().filter((p) => p.id !== projectId);
        const nextActiveId = activeProject?.id === projectId ? null : activeProject?.id ?? null;
        saveDesktopProjectsToStorage(updated, nextActiveId);
        setRecentProjects(updated);
        if (activeProject?.id === projectId) {
          setActiveProject(null);
          activeDesktopPathRef.current = null;
          setPermissionState('none');
          filesByPathRef.current = new Map();
          parseCacheRef.current = new Map();
          setFolderFiles([]);
          setParsedMap(new Map());
          setSelectedFilePath('');
        }
        return;
      }

      const updated = await removeRecentProject(projectId);
      setRecentProjects(updated);
      if (activeProject?.id === projectId) {
        setActiveProject(null);
        activeHandleRef.current = null;
        setPermissionState('none');
        filesByPathRef.current = new Map();
        parseCacheRef.current = new Map();
        setFolderFiles([]);
        setParsedMap(new Map());
        setSelectedFilePath('');
        await setActiveProjectId(null);
      }
    },
    [desktopAPI, activeProject]
  );

  const loadFallbackFolderFiles = useCallback(
    async (fileList: FileList) => {
      if (!fileList || fileList.length === 0) return;
      setIsScanning(true);
      try {
        const extracted: LocalOutFileEntry[] = [];
        let detectedFolder = '';

        for (let i = 0; i < fileList.length; i++) {
          const file = fileList[i];
          const lower = file.name.toLowerCase();
          const relPath = (file as any).webkitRelativePath || file.name;
          if (!detectedFolder && relPath.includes('/')) {
            detectedFolder = relPath.split('/')[0];
          }
          if (
            lower.endsWith('.out') ||
            lower.endsWith('.dos') ||
            lower.endsWith('.gnu') ||
            lower.endsWith('.bands')
          ) {
            if (file.size <= 25 * 1024 * 1024) {
              const content = await file.text();
              extracted.push({
                name: file.name,
                path: relPath,
                content,
                lastModified: file.lastModified || 0,
                size: file.size || content.length,
              });
            }
          }
        }

        extracted.sort((a, b) => b.lastModified - a.lastModified || a.name.localeCompare(b.name));
        const nextMap = new Map<string, LocalOutFileEntry>();
        extracted.forEach((f) => nextMap.set(f.path, f));
        filesByPathRef.current = nextMap;

        setFallbackFolderName(detectedFolder || 'Selected Folder');
        setFolderFiles(extracted);
        rebuildParsedMap(extracted);
        setLastSyncedAt(Date.now());
        setSelectedFilePath(extracted[0]?.path || '');
      } finally {
        setIsScanning(false);
      }
    },
    [rebuildParsedMap]
  );

  const addManualOutFiles = useCallback(
    (entries: LocalOutFileEntry[], selectFirst = true) => {
      if (!entries.length) return;
      const map = new Map<string, LocalOutFileEntry>(filesByPathRef.current);
      entries.forEach((item) => map.set(item.path, item));
      const merged = Array.from(map.values()).sort(
        (a, b) => b.lastModified - a.lastModified || a.name.localeCompare(b.name)
      );
      filesByPathRef.current = map;
      setFolderFiles(merged);
      rebuildParsedMap(merged);
      setLastSyncedAt(Date.now());
      if (selectFirst) {
        setSelectedFilePath(entries[0].path);
      }
    },
    [rebuildParsedMap]
  );

  const activeFolderLabel = activeProject?.fullPath || fallbackFolderName || null;

  return {
    isDesktop,
    recentProjects,
    activeProject,
    activeFolderLabel,
    permissionState,
    isLiveWatching,
    setIsLiveWatching,
    autoSaveInputs,
    setAutoSaveInputs,
    isScanning,
    lastSyncedAt,
    liveUpdateCount,
    folderFiles,
    parsedMap,
    selectedFilePath,
    setSelectedFilePath,
    openLocalProjectFolder,
    createNewProjectFolder,
    switchToRecentProject,
    reconnectActiveFolder,
    saveToActiveProject,
    writeOutputFileToActiveProject,
    unlinkProject,
    scanActiveFolder,
    loadFallbackFolderFiles,
    addManualOutFiles,
  };
}
