import { useState, useEffect, useCallback, useRef } from 'react';
import { CrystalStructure, QEParams } from '../types';
import { parseQEOutputLog, ParsedQELogData } from '../utils/qeParser';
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

export function useProjectWorkspace(options: ProjectWorkspaceOptions = {}) {
  const { onProjectLoaded, onNotify, onIframeBlocked } = options;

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

  // Keep latest callbacks in refs so effects remain stable
  const onProjectLoadedRef = useRef(onProjectLoaded);
  const onNotifyRef = useRef(onNotify);
  const onIframeBlockedRef = useRef(onIframeBlocked);
  onProjectLoadedRef.current = onProjectLoaded;
  onNotifyRef.current = onNotify;
  onIframeBlockedRef.current = onIframeBlocked;

  activeHandleRef.current = activeProject?.dirHandle ?? null;

  // Helper: incrementally parse only new/modified files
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

  // Perform an incremental scan of the active local folder
  const scanActiveFolder = useCallback(
    async (opts?: { forceFull?: boolean; silent?: boolean; handleOverride?: any }) => {
      const handle = opts?.handleOverride ?? activeHandleRef.current;
      if (!handle) return false;
      if (scanInFlightRef.current) return false;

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

        // Keep only .out / .log / .dos / .gnu / .bands / .dat (prioritize .out in UI dropdown)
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
    [rebuildParsedMap]
  );

  // Restore saved projects & active project handle from IndexedDB on startup
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        let projects = await getRecentProjects();
        let activeId = await getActiveProjectId();

        // Migrate legacy single-handle storage if recentProjects is empty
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
  }, [scanActiveFolder]);

  // Continuous live polling for QE output files in the active local project folder
  useEffect(() => {
    if (!activeProject?.dirHandle || !isLiveWatching) return;
    if (permissionState !== 'granted' && permissionState !== 'readonly') return;

    const poll = () => {
      if (document.visibilityState === 'visible') {
        scanActiveFolder({ silent: true });
      }
    };

    const intervalId = window.setInterval(poll, 2000);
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
  }, [activeProject?.dirHandle, isLiveWatching, permissionState, scanActiveFolder]);

  // Helper to activate a directory handle as a project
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

      // Reset file cache for the newly active project folder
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

  /**
   * Open an existing local folder on PC for a project (read & write).
   * Automatically loads seal_project.json / input structure if present and starts live output watching.
   */
  const openLocalProjectFolder = useCallback(async (): Promise<boolean> => {
    if (!isFileSystemAccessSupported()) {
      return false;
    }
    try {
      const dirHandle = await (window as any).showDirectoryPicker({
        id: 'seal_qe_project_dir',
        mode: 'readwrite',
      });
      if (!dirHandle) return false;

      let hasWrite = await getWritePermission(dirHandle);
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
  }, [activateDirectoryProject]);

  /**
   * Create a new per-project local folder inside a user-selected parent directory,
   * write all QE input files, and start live output watching.
   */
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
      if (!isFileSystemAccessSupported()) {
        return { success: false };
      }
      const prefix = params?.control?.prefix || structure.formula || 'pwscf';
      const calculation = params?.control?.calculation || 'scf';
      const targetFolderName = `qe_${prefix}_${calculation}`;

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
    [activateDirectoryProject]
  );

  /**
   * Switch to another project's local folder from the recent projects registry.
   */
  const switchToRecentProject = useCallback(
    async (projectId: string): Promise<boolean> => {
      const target = recentProjects.find((p) => p.id === projectId);
      if (!target || !target.dirHandle) return false;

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
    [recentProjects, activateDirectoryProject]
  );

  /**
   * Re-request browser permission for the active persisted folder handle after reload.
   */
  const reconnectActiveFolder = useCallback(async (): Promise<boolean> => {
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
  }, [activeProject, openLocalProjectFolder, scanActiveFolder]);

  /**
   * Save current structure & QE inputs into the active project folder.
   */
  const saveToActiveProject = useCallback(
    async (
      structure: CrystalStructure,
      params: QEParams,
      opts?: { silent?: boolean; mpiCores?: number; ompThreads?: number; pwPath?: string; mpiExecutable?: string }
    ): Promise<{ saved: boolean; updatedParams?: QEParams; inputFileName?: string }> => {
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
    [activeProject]
  );

  /**
   * Write a generated output or auxiliary file into the active local folder and refresh immediately.
   */
  const writeOutputFileToActiveProject = useCallback(
    async (fileName: string, content: string): Promise<boolean> => {
      if (!activeProject?.dirHandle) return false;
      const ok = await writeFileToDirectory(activeProject.dirHandle, fileName, content);
      if (ok) {
        await scanActiveFolder({ silent: true });
      }
      return ok;
    },
    [activeProject, scanActiveFolder]
  );

  const unlinkProject = useCallback(async (projectId: string) => {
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
  }, [activeProject]);

  /**
   * Fallback: load files from <input webkitdirectory> for browsers without File System Access API
   */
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

  /**
   * Manually add individual .out files (or synthetic run output) into the Results file list
   */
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
