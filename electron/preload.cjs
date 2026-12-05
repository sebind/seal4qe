const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sealDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: process.env.npm_package_version || '1.2.0',

  detectEnvironment: () => ipcRenderer.invoke('seal:detect-env'),
  pickDirectory: (options) => ipcRenderer.invoke('seal:pick-dir', options),
  createProjectFolder: (parentDir, folderName) =>
    ipcRenderer.invoke('seal:create-project-folder', { parentDir, folderName }),
  readProjectDir: (dirPath) => ipcRenderer.invoke('seal:read-project-dir', { dirPath }),
  scanOutFiles: (dirPath, knownMeta) =>
    ipcRenderer.invoke('seal:scan-out-files', { dirPath, knownMeta }),
  writeFiles: (dirPath, files) => ipcRenderer.invoke('seal:write-files', { dirPath, files }),
  copyPseudopotentials: (dirPath, pseudoNames) =>
    ipcRenderer.invoke('seal:copy-pseudos', { dirPath, pseudoNames }),
  readPseudopotential: (pseudoName) =>
    ipcRenderer.invoke('seal:read-pseudo', { pseudoName }),

  runCommand: (options) => ipcRenderer.invoke('seal:run-command', options),
  stopCommand: (runId) => ipcRenderer.invoke('seal:stop-command', { runId }),
  openTerminal: (options) => ipcRenderer.invoke('seal:open-terminal', options),
  openFolderInExplorer: (dirPath) => ipcRenderer.invoke('seal:open-explorer', { dirPath }),

  onCommandOutput: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('seal:command-output', listener);
    return () => ipcRenderer.removeListener('seal:command-output', listener);
  },

  onCommandExit: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('seal:command-exit', listener);
    return () => ipcRenderer.removeListener('seal:command-exit', listener);
  },
});
