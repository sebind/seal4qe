/**
 * Native File System Access API helper
 * Handles per-project local folder management, read/write permissions,
 * incremental live scanning of QE output files, reading/writing project files,
 * and persisting per-project directory handles in IndexedDB.
 */

import { CrystalStructure, QEParams } from '../types';
import {
  generateQEInput,
  generatePPInput,
  generatePHInput,
  generateConvergenceInputs,
  generateConvergenceBatchScript,
} from './qeGenerator';
import { tryLocalParse } from './localParsers';

const DB_NAME = 'seal_qe_storage';
const STORE_NAME = 'handles';
const RECENT_PROJECTS_KEY = 'recent_projects_v2';
const ACTIVE_PROJECT_ID_KEY = 'active_project_id_v2';
const MAX_RECENT_PROJECTS = 12;

export interface StoredProjectEntry {
  id: string;
  name: string;
  parentName?: string;
  fullPath: string;
  formula?: string;
  calculation?: string;
  lastOpened: number;
  dirHandle: any;
}

export interface LocalOutFileEntry {
  name: string;
  path: string;
  content: string;
  lastModified: number;
  size: number;
}

export interface IncrementalScanResult {
  files: LocalOutFileEntry[];
  changedPaths: string[];
  removedPaths: string[];
  hasChanges: boolean;
}

export interface LoadedLocalProject {
  structure: CrystalStructure | null;
  params: QEParams | null;
  sourceFile?: string;
  meta?: {
    calculation?: string;
    prefix?: string;
    formula?: string;
    savedAt?: string;
  };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

export async function storeHandle(key: string, value: any): Promise<void> {
  try {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    return new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (err) {
    console.warn('Failed to store handle in IndexedDB:', err);
  }
}

export async function retrieveHandle(key: string): Promise<any | null> {
  try {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    return new Promise((resolve) => {
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearHandle(key: string): Promise<void> {
  try {
    const db = await getDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
  } catch {}
}

export async function getRecentProjects(): Promise<StoredProjectEntry[]> {
  const list = await retrieveHandle(RECENT_PROJECTS_KEY);
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && item.id && item.name && item.dirHandle)
    .sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
}

export async function saveRecentProject(entry: StoredProjectEntry): Promise<StoredProjectEntry[]> {
  const existing = await getRecentProjects();
  const filtered = existing.filter(
    (p) => p.id !== entry.id && p.fullPath !== entry.fullPath
  );
  const updated = [{ ...entry, lastOpened: Date.now() }, ...filtered].slice(0, MAX_RECENT_PROJECTS);
  await storeHandle(RECENT_PROJECTS_KEY, updated);
  await storeHandle(ACTIVE_PROJECT_ID_KEY, entry.id);
  return updated;
}

export async function removeRecentProject(id: string): Promise<StoredProjectEntry[]> {
  const existing = await getRecentProjects();
  const updated = existing.filter((p) => p.id !== id);
  await storeHandle(RECENT_PROJECTS_KEY, updated);
  const activeId = await retrieveHandle(ACTIVE_PROJECT_ID_KEY);
  if (activeId === id) {
    await clearHandle(ACTIVE_PROJECT_ID_KEY);
  }
  return updated;
}

export async function getActiveProjectId(): Promise<string | null> {
  return await retrieveHandle(ACTIVE_PROJECT_ID_KEY);
}

export async function setActiveProjectId(id: string | null): Promise<void> {
  if (!id) {
    await clearHandle(ACTIVE_PROJECT_ID_KEY);
  } else {
    await storeHandle(ACTIVE_PROJECT_ID_KEY, id);
  }
}

export function isFileSystemAccessSupported(): boolean {
  return typeof (window as any).showDirectoryPicker === 'function';
}

export function isRunningInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Passive permission check (safe to call inside background polling intervals).
 */
export async function queryDirectoryPermission(
  handle: any,
  mode: 'read' | 'readwrite' = 'read'
): Promise<'granted' | 'prompt' | 'denied'> {
  if (!handle) return 'denied';
  try {
    if (typeof handle.queryPermission === 'function') {
      const state = await handle.queryPermission({ mode });
      if (state === 'granted' || state === 'prompt' || state === 'denied') {
        return state;
      }
    }
    return 'granted';
  } catch {
    return 'denied';
  }
}

/**
 * Verify or actively request readwrite permission for a directory handle.
 * Must be called from a user gesture if permission is currently 'prompt'.
 */
export async function getWritePermission(handle: any): Promise<boolean> {
  if (!handle) return false;
  try {
    const opts = { mode: 'readwrite' as const };
    if (typeof handle.queryPermission === 'function') {
      const q = await handle.queryPermission(opts);
      if (q === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const r = await handle.requestPermission(opts);
      return r === 'granted';
    }
  } catch (err) {
    console.warn('getWritePermission failed:', err);
  }
  return false;
}

/**
 * Verify or actively request read permission for a directory handle.
 */
export async function getReadPermission(handle: any): Promise<boolean> {
  if (!handle) return false;
  try {
    const opts = { mode: 'read' as const };
    if (typeof handle.queryPermission === 'function') {
      const q = await handle.queryPermission(opts);
      if (q === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const r = await handle.requestPermission(opts);
      return r === 'granted';
    }
    return true;
  } catch (err) {
    console.warn('getReadPermission failed:', err);
  }
  return false;
}

/**
 * Write a single text file inside a local project directory handle.
 */
export async function writeFileToDirectory(
  dirHandle: any,
  fileName: string,
  content: string
): Promise<boolean> {
  if (!dirHandle || !fileName) return false;
  try {
    const perm = await queryDirectoryPermission(dirHandle, 'readwrite');
    if (perm !== 'granted') return false;
    const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch (err) {
    console.warn(`Failed to write ${fileName} to directory:`, err);
    return false;
  }
}

/**
 * Read project state (seal_project.json, or fallback QE .in / structure file) from an existing local folder.
 */
export async function readProjectFromDirectory(dirHandle: any): Promise<LoadedLocalProject> {
  if (!dirHandle) return { structure: null, params: null };
  const perm = await queryDirectoryPermission(dirHandle, 'read');
  if (perm !== 'granted') return { structure: null, params: null };

  // 1. Prefer seal_project.json for full project restoration (structure + QE params)
  try {
    const projHandle = await dirHandle.getFileHandle('seal_project.json');
    const file = await projHandle.getFile();
    const text = await file.text();
    const data = JSON.parse(text);
    const structure: CrystalStructure | null =
      data?.structure?.atoms?.length > 0 && Array.isArray(data?.structure?.lattice)
        ? data.structure
        : null;
    const params: QEParams | null =
      data?.params && data.params.control && data.params.system ? data.params : null;

    if (structure || params) {
      return {
        structure,
        params,
        sourceFile: 'seal_project.json',
        meta: {
          calculation: data.calculation,
          prefix: data.prefix,
          formula: data.formula,
          savedAt: data.savedAt,
        },
      };
    }
  } catch {
    // seal_project.json not present; try auto-detecting structure/input files
  }

  // 2. Fallback: look for QE input (.in) or standard structure files (.cif, .xyz, POSCAR, .xsf, .pdb)
  try {
    const candidates: { name: string; priority: number; lastModified: number; handle: any }[] = [];
    for await (const entry of dirHandle.values()) {
      if (entry.kind !== 'file') continue;
      const lower = entry.name.toLowerCase();
      let priority = -1;
      if (lower.endsWith('.in') && lower !== 'pp.in' && lower !== 'ph.in') priority = 1;
      else if (lower.endsWith('.cif')) priority = 2;
      else if (lower.endsWith('.xsf') || lower.endsWith('.vasp') || lower.includes('poscar') || lower.includes('contcar')) priority = 3;
      else if (lower.endsWith('.xyz') || lower.endsWith('.pdb')) priority = 4;

      if (priority > 0) {
        try {
          const f = await entry.getFile();
          if (f.size > 0 && f.size <= 5 * 1024 * 1024) {
            candidates.push({ name: entry.name, priority, lastModified: f.lastModified || 0, handle: entry });
          }
        } catch {}
      }
    }

    candidates.sort((a, b) => a.priority - b.priority || b.lastModified - a.lastModified);
    for (const cand of candidates) {
      try {
        const f = await cand.handle.getFile();
        const text = await f.text();
        const parsed = tryLocalParse(text, cand.name);
        if (parsed && parsed.atoms.length > 0) {
          return {
            structure: parsed,
            params: null,
            sourceFile: cand.name,
            meta: { formula: parsed.formula },
          };
        }
      } catch {}
    }
  } catch (err) {
    console.warn('Error scanning project folder for structure files:', err);
  }

  return { structure: null, params: null };
}

const OUTPUT_EXTENSIONS = ['.out', '.log', '.dos', '.gnu', '.bands', '.dat'];

function isOutputFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return OUTPUT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

async function readBrowserFileTextSmart(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Incremental scan of a local project directory (and 1st-level subdirectories) for QE output files.
 * Checks file.lastModified + file.size BEFORE reading content so continuous live polling is ultra-fast.
 * Uses passive queryPermission only (never prompts inside a polling loop).
 */
export async function scanOutFilesIncremental(
  dirHandle: any,
  previousByPath: Map<string, LocalOutFileEntry> = new Map()
): Promise<IncrementalScanResult> {
  if (!dirHandle) {
    return { files: [], changedPaths: [], removedPaths: [], hasChanges: false };
  }

  const perm = await queryDirectoryPermission(dirHandle, 'read');
  if (perm !== 'granted') {
    return {
      files: Array.from(previousByPath.values()),
      changedPaths: [],
      removedPaths: [],
      hasChanges: false,
    };
  }

  const results: LocalOutFileEntry[] = [];
  const seenPaths = new Set<string>();
  const changedPaths: string[] = [];

  const scanDir = async (handle: any, prefixPath: string, depth: number) => {
    try {
      for await (const entry of handle.values()) {
        if (entry.kind === 'file') {
          if (!isOutputFileName(entry.name)) continue;
          const relPath = prefixPath ? `${prefixPath}/${entry.name}` : entry.name;
          try {
            const file: File = await entry.getFile();
            if (file.size > 25 * 1024 * 1024) continue;
            seenPaths.add(relPath);

            const lm = file.lastModified || 0;
            const sz = file.size || 0;
            const prev = previousByPath.get(relPath);

            if (prev && prev.lastModified === lm && prev.size === sz) {
              results.push(prev);
            } else {
              const content = await readBrowserFileTextSmart(file);
              results.push({
                name: entry.name,
                path: relPath,
                content,
                lastModified: lm,
                size: sz,
              });
              changedPaths.push(relPath);
            }
          } catch (readErr) {
            console.warn(`Could not read file ${entry.name}:`, readErr);
          }
        } else if (
          entry.kind === 'directory' &&
          depth < 1 &&
          !entry.name.startsWith('.') &&
          !entry.name.endsWith('.save') &&
          entry.name !== 'pseudo' &&
          entry.name !== 'node_modules'
        ) {
          await scanDir(entry, prefixPath ? `${prefixPath}/${entry.name}` : entry.name, depth + 1);
        }
      }
    } catch (err) {
      console.warn('Error scanning directory:', err);
    }
  };

  await scanDir(dirHandle, '', 0);

  const removedPaths: string[] = [];
  for (const prevPath of previousByPath.keys()) {
    if (!seenPaths.has(prevPath)) {
      removedPaths.push(prevPath);
    }
  }

  // Sort .out files first, then by lastModified descending
  results.sort((a, b) => {
    const aIsOut = a.name.toLowerCase().endsWith('.out') ? 1 : 0;
    const bIsOut = b.name.toLowerCase().endsWith('.out') ? 1 : 0;
    if (aIsOut !== bIsOut) return bIsOut - aIsOut;
    return b.lastModified - a.lastModified || a.name.localeCompare(b.name);
  });

  return {
    files: results,
    changedPaths,
    removedPaths,
    hasChanges: changedPaths.length > 0 || removedPaths.length > 0,
  };
}

/**
 * Scan a local directory handle (and 1st-level subdirectories) for Quantum ESPRESSO output files.
 */
export async function readOutFilesFromDirectory(dirHandle: any): Promise<LocalOutFileEntry[]> {
  if (!dirHandle) return [];
  const hasPerm = await getReadPermission(dirHandle);
  if (!hasPerm) return [];
  const res = await scanOutFilesIncremental(dirHandle, new Map());
  return res.files;
}

export interface SaveProjectFilesOptions {
  parentDirHandle?: any;
  projectDirHandle: any;
  parentDirName: string;
  projectFolderName: string;
  structure: CrystalStructure;
  params: QEParams;
  prefix: string;
  calculation: string;
}

/**
 * Write all Quantum ESPRESSO input files and project files into target directory.
 */
export async function writeProjectInputFilesToDirectory(
  projectDirHandle: any,
  options: {
    structure: CrystalStructure;
    params: QEParams;
    prefix: string;
    calculation: string;
    parentDirName: string;
    projectFolderName: string;
    mpiCores?: number;
    ompThreads?: number;
    pwPath?: string;
    mpiExecutable?: string;
  }
): Promise<{
  inputFileName: string;
  updatedParams: QEParams;
  inputContent: string;
  ppContent: string;
  phContent: string;
}> {
  const {
    structure,
    params,
    prefix,
    calculation,
    parentDirName,
    projectFolderName,
    mpiCores = 4,
    ompThreads = 2,
    pwPath = 'pw.x',
    mpiExecutable = 'mpirun',
  } = options;
  const inputFileName = `${calculation}.${prefix}.in`;

  const updatedParams: QEParams = {
    ...params,
    control: {
      ...(params.control || {}),
      calculation: calculation,
      outdir: './',
      prefix: prefix,
    } as any,
  };

  const inputContent = generateQEInput(structure, updatedParams);
  const ppContent = generatePPInput(updatedParams);
  const phContent = generatePHInput(updatedParams);

  const writeText = async (fileName: string, text: string) => {
    const fh = await projectDirHandle.getFileHandle(fileName, { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
  };

  // 1. Primary QE input file
  await writeText(inputFileName, inputContent);

  // 2. Standard aliases & secondary inputs
  await Promise.allSettled([
    writeText('pw.in', inputContent),
    writeText('pp.in', ppContent),
    writeText('ph.in', phContent),
  ]);

  // 3. Executable MPI script: run_mpi.sh
  const scriptContent = `#!/bin/bash
# Quantum ESPRESSO MPI execution script
# Directory: ${parentDirName ? `${parentDirName}/${projectFolderName}` : projectFolderName}
# Output directory (outdir): ./
# Calculation type: ${calculation}

export OMP_NUM_THREADS=${ompThreads}
${mpiExecutable} -np ${mpiCores} ${pwPath} -in ${inputFileName} > ${calculation}.${prefix}.out

echo "Finished QE ${calculation} calculation for ${prefix}."
`;
  await writeText('run_mpi.sh', scriptContent);

  // 4. Write seal_project.json descriptor
  const projectData = {
    app: 'SEAL Quantum ESPRESSO Studio',
    version: '1.2',
    savedAt: new Date().toISOString(),
    parentDirectory: parentDirName,
    projectFolder: projectFolderName,
    fullPath: parentDirName ? `${parentDirName}/${projectFolderName}` : projectFolderName,
    calculation,
    prefix,
    outdir: './',
    formula: structure.formula || prefix,
    structure,
    params: updatedParams,
    inputFileName,
  };
  await writeText('seal_project.json', JSON.stringify(projectData, null, 2));

  // 5. Write README.txt
  const readmeContent = `Quantum ESPRESSO Project Folder
==================================================
Project Folder: ${projectFolderName}
Parent Directory: ${parentDirName || '(Direct Folder)'}
Calculation Mode: ${calculation.toUpperCase()}
Prefix: ${prefix}
Output Directory (outdir): ./

Input Files Saved In This Folder:
- ${inputFileName} : Primary Quantum ESPRESSO input file (${calculation} mode)
- pw.in            : Standard alias of the input file
- pp.in            : Post-processing calculation input
- ph.in            : Phonon calculation input
- run_mpi.sh       : Executable bash MPI runner script
- seal_project.json: SEAL Quantum ESPRESSO Studio project file

To run calculation directly from your terminal:
  cd "${projectFolderName}"
  bash run_mpi.sh
Or:
  ${mpiExecutable} -np ${mpiCores} ${pwPath} -in ${inputFileName} > ${calculation}.${prefix}.out
`;
  try {
    await writeText('README.txt', readmeContent);
  } catch (err) {
    console.warn('Failed to write README.txt:', err);
  }

  // 6. Convergence testing files if enabled
  if (params?.system?.convergence_test?.enabled) {
    try {
      const convFiles = generateConvergenceInputs(structure, updatedParams);
      if (convFiles.length > 0) {
        const convDir = await projectDirHandle.getDirectoryHandle('convergence_tests', { create: true });
        for (const cf of convFiles) {
          const cfHandle = await convDir.getFileHandle(cf.filename, { create: true });
          const cfWritable = await cfHandle.createWritable();
          await cfWritable.write(cf.content);
          await cfWritable.close();
        }
        const batchHandle = await convDir.getFileHandle('run_convergence.sh', { create: true });
        const batchWritable = await batchHandle.createWritable();
        await batchWritable.write(generateConvergenceBatchScript(convFiles));
        await batchWritable.close();
      }
    } catch (err) {
      console.warn('Failed to save convergence input files into directory handle:', err);
    }
  }

  // 7. Copy selected pseudopotential (.UPF) files into ./pseudo/ inside the project folder (skip if already present)
  try {
    const speciesValues = Object.values(updatedParams.atomic_species || {});
    if (speciesValues.length > 0) {
      const pseudoDir = await projectDirHandle.getDirectoryHandle('pseudo', { create: true });
      for (const sp of speciesValues) {
        if (!sp.pseudo) continue;
        try {
          // Skip network fetch + write if UPF already exists in project's pseudo/ folder
          try {
            const existingUpf = await pseudoDir.getFileHandle(sp.pseudo);
            const existingFile = await existingUpf.getFile();
            if (existingFile.size > 0) continue;
          } catch {
            // File does not exist yet — copy it
          }

          let resp = await fetch(`./public/pseudopot/${encodeURIComponent(sp.pseudo)}`);
          if (!resp.ok) {
            resp = await fetch(`./pseudopot/${encodeURIComponent(sp.pseudo)}`);
          }
          if (resp.ok) {
            const upfText = await resp.text();
            const upfHandle = await pseudoDir.getFileHandle(sp.pseudo, { create: true });
            const upfWritable = await upfHandle.createWritable();
            await upfWritable.write(upfText);
            await upfWritable.close();
          }
        } catch (upfErr) {
          console.warn(`Could not copy UPF file ${sp.pseudo}:`, upfErr);
        }
      }
    }
  } catch (err) {
    console.warn('Failed to create pseudo directory or copy UPF files:', err);
  }

  return {
    inputFileName,
    updatedParams,
    inputContent,
    ppContent,
    phContent,
  };
}
