/**
 * Desktop Bridge helper for Electron (Windows / Linux / macOS)
 * Provides typed access to window.sealDesktop when running as an installed
 * desktop app, and safe fallback detection when running in a standard web browser.
 */

export type ExecutionShell = 'wsl' | 'powershell' | 'cmd' | 'bash';

export interface DesktopEnvironmentInfo {
  platform: string;
  hasWindowsPw: boolean;
  windowsPwPath: string;
  hasWindowsMpi: boolean;
  hasWsl: boolean;
  hasWslPw: boolean;
  wslPwPath: string;
  hasWslMpi: boolean;
  defaultShell: ExecutionShell;
}

export interface DesktopScannedFile {
  name: string;
  path: string;
  content?: string;
  lastModified: number;
  size: number;
  unchanged?: boolean;
}

export interface SealDesktopAPI {
  isDesktop: true;
  platform: string;
  version: string;
  detectEnvironment: () => Promise<DesktopEnvironmentInfo>;
  pickDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<{
    canceled: boolean;
    path?: string;
    name?: string;
  }>;
  createProjectFolder: (
    parentDir: string,
    folderName: string
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  readProjectDir: (dirPath: string) => Promise<{
    ok: boolean;
    projectJson?: string;
    structureFile?: { name: string; content: string };
    error?: string;
  }>;
  scanOutFiles: (
    dirPath: string,
    knownMeta: Record<string, { lastModified: number; size: number }>
  ) => Promise<{
    ok: boolean;
    files: DesktopScannedFile[];
    removedPaths: string[];
    error?: string;
  }>;
  writeFiles: (
    dirPath: string,
    files: { relativePath: string; content: string }[]
  ) => Promise<{ ok: boolean; error?: string }>;
  copyPseudopotentials: (
    dirPath: string,
    pseudoNames: string[]
  ) => Promise<{ copied: string[]; missing: string[] }>;
  readPseudopotential?: (pseudoName: string) => Promise<{ ok: boolean; content?: string; error?: string }>;
  runCommand: (options: {
    command: string;
    workDir: string;
    shell: ExecutionShell;
    outputFileName?: string;
    env?: Record<string, string>;
  }) => Promise<{ ok: boolean; runId?: string; error?: string }>;
  stopCommand: (runId: string) => Promise<{ ok: boolean }>;
  openTerminal: (options: {
    workDir: string;
    shell: ExecutionShell;
    command?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  openFolderInExplorer: (dirPath: string) => Promise<{ ok: boolean }>;
  onCommandOutput: (
    callback: (payload: { runId: string; stream: 'stdout' | 'stderr' | 'system'; text: string }) => void
  ) => () => void;
  onCommandExit: (
    callback: (payload: { runId: string; code: number | null; signal: string | null; outputFilePath?: string }) => void
  ) => () => void;
}

declare global {
  interface Window {
    sealDesktop?: SealDesktopAPI;
  }
}

export const WINDOWS_INSTALLER_RELEASE_URL = 'https://github.com/sebind/seal4qe/releases/latest';

export function getDesktopAPI(): SealDesktopAPI | null {
  if (typeof window !== 'undefined' && window.sealDesktop?.isDesktop) {
    return window.sealDesktop;
  }
  return null;
}

export function isDesktopApp(): boolean {
  return getDesktopAPI() !== null;
}
