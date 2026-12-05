const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

let mainWindow = null;
const activeProcesses = new Map();

const OUTPUT_EXTENSIONS = ['.out', '.log', '.dos', '.gnu', '.bands', '.dat'];

function isOutputFile(name) {
  const lower = name.toLowerCase();
  return OUTPUT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function readTextFileSmart(fullPath) {
  const buf = fs.readFileSync(fullPath);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  const text = buf.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function execCheck(cmd, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve({ ok: false, stdout: '' });
        } else {
          resolve({ ok: true, stdout: String(stdout || '').trim() });
        }
      });
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });
}

function windowsPathToWsl(winPath) {
  if (!winPath) return '.';
  const normalized = winPath.replace(/\\/g, '/');
  const match = normalized.match(/^([A-Za-z]):\/?(.*)$/);
  if (match) {
    return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
  }
  return normalized;
}

function getPseudoSourceDir() {
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'pseudopot');
    if (fs.existsSync(packaged)) return packaged;
  }
  const devPath = path.join(__dirname, '..', 'public', 'pseudopot');
  if (fs.existsSync(devPath)) return devPath;
  return null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    title: 'Seal - Quantum ESPRESSO Studio',
    backgroundColor: '#F8FAFC',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Open external links in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  const devUrl = process.env.SEAL_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
    mainWindow.loadFile(indexPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // Cleanly terminate any running QE processes on app exit
  for (const [runId, entry] of activeProcesses.entries()) {
    try {
      if (process.platform === 'win32' && entry.proc.pid) {
        spawn('taskkill', ['/pid', String(entry.proc.pid), '/T', '/F'], { windowsHide: true });
      } else {
        entry.proc.kill('SIGTERM');
      }
      entry.outStream?.end();
    } catch {}
    activeProcesses.delete(runId);
  }
  if (process.platform !== 'darwin') app.quit();
});

// 1. Detect installed Quantum ESPRESSO & MPI environment (Native Windows + WSL)
ipcMain.handle('seal:detect-env', async () => {
  const isWin = process.platform === 'win32';
  const result = {
    platform: process.platform,
    hasWindowsPw: false,
    windowsPwPath: isWin ? 'pw.x.exe' : 'pw.x',
    hasWindowsMpi: false,
    hasWsl: false,
    hasWslPw: false,
    wslPwPath: 'pw.x',
    hasWslMpi: false,
    defaultShell: isWin ? 'powershell' : 'bash',
  };

  if (isWin) {
    const [winPw, winMpi, wslCheck] = await Promise.all([
      execCheck('where.exe', ['pw.x']),
      execCheck('where.exe', ['mpiexec']),
      execCheck('where.exe', ['wsl']),
    ]);

    if (winPw.ok && winPw.stdout) {
      result.hasWindowsPw = true;
      result.windowsPwPath = winPw.stdout.split(/\r?\n/)[0].trim();
    } else {
      const winPwExe = await execCheck('where.exe', ['pw.x.exe']);
      if (winPwExe.ok && winPwExe.stdout) {
        result.hasWindowsPw = true;
        result.windowsPwPath = winPwExe.stdout.split(/\r?\n/)[0].trim();
      }
    }
    result.hasWindowsMpi = winMpi.ok;
    result.hasWsl = wslCheck.ok;

    if (result.hasWsl) {
      const [wslPw, wslMpi] = await Promise.all([
        execCheck('wsl.exe', ['bash', '-lc', 'which pw.x'], 5000),
        execCheck('wsl.exe', ['bash', '-lc', 'which mpirun || which mpiexec'], 5000),
      ]);
      if (wslPw.ok && wslPw.stdout) {
        result.hasWslPw = true;
        result.wslPwPath = wslPw.stdout.split(/\r?\n/)[0].trim();
      }
      result.hasWslMpi = wslMpi.ok;
    }

    if (result.hasWslPw && !result.hasWindowsPw) {
      result.defaultShell = 'wsl';
    } else if (result.hasWindowsPw) {
      result.defaultShell = 'powershell';
    } else if (result.hasWsl) {
      result.defaultShell = 'wsl';
    } else {
      result.defaultShell = 'powershell';
    }
  } else {
    const [pw, mpi] = await Promise.all([
      execCheck('which', ['pw.x']),
      execCheck('which', ['mpirun']),
    ]);
    result.hasWindowsPw = pw.ok;
    if (pw.ok && pw.stdout) result.windowsPwPath = pw.stdout.split(/\r?\n/)[0].trim();
    result.hasWindowsMpi = mpi.ok;
    result.defaultShell = 'bash';
  }

  return result;
});

// 2. Native directory picker
ipcMain.handle('seal:pick-dir', async (_event, options = {}) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: options.title || 'Select Quantum ESPRESSO Project Folder',
    defaultPath: options.defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths?.length) {
    return { canceled: true };
  }
  const chosen = res.filePaths[0];
  return {
    canceled: false,
    path: chosen,
    name: path.basename(chosen),
  };
});

// 3. Create project subfolder
ipcMain.handle('seal:create-project-folder', async (_event, { parentDir, folderName }) => {
  try {
    const safeName = String(folderName || 'qe_project').replace(/[<>:"/\\|?*]/g, '_');
    const targetPath = path.join(parentDir, safeName);
    fs.mkdirSync(targetPath, { recursive: true });
    return { ok: true, path: targetPath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 4. Read project state (seal_project.json or structure/input file) from disk
ipcMain.handle('seal:read-project-dir', async (_event, { dirPath }) => {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) {
      return { ok: false, error: 'Directory does not exist' };
    }
    const projFile = path.join(dirPath, 'seal_project.json');
    if (fs.existsSync(projFile)) {
      const projectJson = fs.readFileSync(projFile, 'utf8');
      return { ok: true, projectJson };
    }

    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const candidates = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      let priority = -1;
      if (lower.endsWith('.in') && lower !== 'pp.in' && lower !== 'ph.in') priority = 1;
      else if (lower.endsWith('.cif')) priority = 2;
      else if (lower.endsWith('.xsf') || lower.endsWith('.vasp') || lower.includes('poscar') || lower.includes('contcar')) priority = 3;
      else if (lower.endsWith('.xyz') || lower.endsWith('.pdb')) priority = 4;

      if (priority > 0) {
        const full = path.join(dirPath, ent.name);
        const stat = fs.statSync(full);
        if (stat.size > 0 && stat.size <= 5 * 1024 * 1024) {
          candidates.push({ name: ent.name, full, priority, mtime: stat.mtimeMs });
        }
      }
    }
    candidates.sort((a, b) => a.priority - b.priority || b.mtime - a.mtime);
    if (candidates.length > 0) {
      const content = readTextFileSmart(candidates[0].full);
      return { ok: true, structureFile: { name: candidates[0].name, content } };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 5. Incremental scan of QE output files in project directory (+ 1st level subfolders)
ipcMain.handle('seal:scan-out-files', async (_event, { dirPath, knownMeta = {} }) => {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) {
      return { ok: false, files: [], removedPaths: [], error: 'Directory not found' };
    }

    const results = [];
    const seen = new Set();

    const scanLevel = (currDir, relPrefix, depth) => {
      let entries = [];
      try {
        entries = fs.readdirSync(currDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const fullPath = path.join(currDir, ent.name);
        if (ent.isFile()) {
          if (!isOutputFile(ent.name)) continue;
          const relPath = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
          try {
            const stat = fs.statSync(fullPath);
            if (stat.size > 25 * 1024 * 1024) continue;
            seen.add(relPath);
            const lm = Math.floor(stat.mtimeMs);
            const sz = stat.size;
            const prev = knownMeta[relPath];
            if (prev && prev.lastModified === lm && prev.size === sz) {
              results.push({
                name: ent.name,
                path: relPath,
                lastModified: lm,
                size: sz,
                unchanged: true,
              });
            } else {
              const content = readTextFileSmart(fullPath);
              results.push({
                name: ent.name,
                path: relPath,
                content,
                lastModified: lm,
                size: sz,
                unchanged: false,
              });
            }
          } catch {}
        } else if (
          ent.isDirectory() &&
          depth < 1 &&
          !ent.name.startsWith('.') &&
          !ent.name.endsWith('.save') &&
          ent.name !== 'pseudo' &&
          ent.name !== 'node_modules'
        ) {
          scanLevel(fullPath, relPrefix ? `${relPrefix}/${ent.name}` : ent.name, depth + 1);
        }
      }
    };

    scanLevel(dirPath, '', 0);

    const removedPaths = Object.keys(knownMeta).filter((k) => !seen.has(k));
    results.sort((a, b) => {
      const aOut = a.name.toLowerCase().endsWith('.out') ? 1 : 0;
      const bOut = b.name.toLowerCase().endsWith('.out') ? 1 : 0;
      if (aOut !== bOut) return bOut - aOut;
      return b.lastModified - a.lastModified || a.name.localeCompare(b.name);
    });

    return { ok: true, files: results, removedPaths };
  } catch (err) {
    return { ok: false, files: [], removedPaths: [], error: err.message };
  }
});

// 6. Write files directly to project directory
ipcMain.handle('seal:write-files', async (_event, { dirPath, files = [] }) => {
  try {
    if (!dirPath) return { ok: false, error: 'Missing target directory' };
    fs.mkdirSync(dirPath, { recursive: true });
    const resolvedRoot = path.resolve(dirPath);
    for (const f of files) {
      const target = path.resolve(resolvedRoot, f.relativePath);
      if (!target.startsWith(resolvedRoot)) continue; // prevent path traversal
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content ?? '', 'utf8');
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 7. Copy bundled pseudopotentials (.UPF) into <dirPath>/pseudo/
ipcMain.handle('seal:copy-pseudos', async (_event, { dirPath, pseudoNames = [] }) => {
  const copied = [];
  const missing = [];
  const srcDir = getPseudoSourceDir();
  if (!dirPath || !srcDir) return { copied, missing: pseudoNames };

  const targetDir = path.join(dirPath, 'pseudo');
  fs.mkdirSync(targetDir, { recursive: true });

  for (const name of pseudoNames) {
    if (!name) continue;
    const safeName = path.basename(name);
    const dest = path.join(targetDir, safeName);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      copied.push(safeName);
      continue;
    }
    const src = path.join(srcDir, safeName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      copied.push(safeName);
    } else {
      missing.push(safeName);
    }
  }
  return { copied, missing };
});

// 7b. Read a bundled pseudopotential (.UPF) file text for direct download
ipcMain.handle('seal:read-pseudo', async (_event, { pseudoName }) => {
  try {
    const srcDir = getPseudoSourceDir();
    if (!srcDir || !pseudoName) return { ok: false };
    const safeName = path.basename(pseudoName);
    const src = path.join(srcDir, safeName);
    if (!fs.existsSync(src)) return { ok: false };
    return { ok: true, content: fs.readFileSync(src, 'utf8') };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 8. Execute a real Quantum ESPRESSO command via OS shell (PowerShell, CMD, WSL, or Bash)
ipcMain.handle('seal:run-command', async (_event, options) => {
  const { command, workDir, shell: shellType = 'powershell', outputFileName, env = {} } = options || {};
  if (!command || !command.trim()) {
    return { ok: false, error: 'Command cannot be empty.' };
  }
  const cwd = workDir && fs.existsSync(workDir) ? workDir : process.cwd();
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let executable;
  let args;

  if (shellType === 'wsl' && process.platform === 'win32') {
    const wslCwd = windowsPathToWsl(cwd);
    const envExports = Object.entries(env)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `export ${k}="${String(v).replace(/"/g, '\\"')}"`)
      .join(' && ');
    const fullWslCmd = [
      `cd "${wslCwd.replace(/"/g, '\\"')}"`,
      envExports,
      command.trim(),
    ]
      .filter(Boolean)
      .join(' && ');
    executable = 'wsl.exe';
    args = ['bash', '-lc', fullWslCmd];
  } else if (shellType === 'cmd' && process.platform === 'win32') {
    executable = 'cmd.exe';
    args = ['/d', '/s', '/c', command.trim()];
  } else if (shellType === 'powershell' && process.platform === 'win32') {
    executable = 'powershell.exe';
    args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command.trim()];
  } else {
    executable = '/bin/bash';
    args = ['-lc', command.trim()];
  }

  // Optional mirrored output file stream (only if command does NOT already redirect/write output file)
  const hasRedirection = />\s*\S+|Tee-Object|Out-File|\|\s*tee\b/i.test(command);
  let outStream = null;
  let outputFilePath = undefined;
  if (outputFileName) {
    outputFilePath = path.join(cwd, path.basename(outputFileName));
    if (!hasRedirection) {
      try {
        outStream = fs.createWriteStream(outputFilePath, { flags: 'w', encoding: 'utf8' });
      } catch {}
    }
  }

  try {
    const childEnv = { ...process.env, ...env };
    const proc = spawn(executable, args, {
      cwd,
      env: childEnv,
      windowsHide: true,
    });

    activeProcesses.set(runId, { proc, outStream, outputFilePath });

    const sendOutput = (stream, text) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('seal:command-output', { runId, stream, text });
      }
    };

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      outStream?.write(text);
      sendOutput('stdout', text);
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      sendOutput('stderr', text);
    });

    proc.on('error', (err) => {
      sendOutput('stderr', `\n[LAUNCH ERROR] ${err.message}\n`);
      outStream?.end();
      activeProcesses.delete(runId);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('seal:command-exit', {
          runId,
          code: -1,
          signal: null,
          outputFilePath,
        });
      }
    });

    proc.on('close', (code, signal) => {
      outStream?.end();
      activeProcesses.delete(runId);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('seal:command-exit', {
          runId,
          code,
          signal,
          outputFilePath,
        });
      }
    });

    return { ok: true, runId };
  } catch (err) {
    outStream?.end();
    return { ok: false, error: err.message };
  }
});

// 9. Stop running QE command
ipcMain.handle('seal:stop-command', async (_event, { runId }) => {
  const entry = activeProcesses.get(runId);
  if (!entry) return { ok: false };
  try {
    if (process.platform === 'win32' && entry.proc.pid) {
      spawn('taskkill', ['/pid', String(entry.proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
      entry.proc.kill('SIGTERM');
    }
    entry.outStream?.end();
    activeProcesses.delete(runId);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

// 10. Open an interactive OS terminal window directly inside the project folder
ipcMain.handle('seal:open-terminal', async (_event, { workDir, shell: shellType = 'powershell', command }) => {
  const cwd = workDir && fs.existsSync(workDir) ? workDir : process.cwd();
  try {
    if (process.platform === 'win32') {
      if (shellType === 'wsl') {
        spawn('cmd.exe', ['/c', 'start', 'wsl.exe', '--cd', cwd], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        }).unref();
      } else if (shellType === 'cmd') {
        spawn('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', `cd /d "${cwd}"`], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        }).unref();
      } else {
        const psHint = command
          ? `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'; Write-Host 'Seal QE Command Ready:' -ForegroundColor Cyan; Write-Host '${command.replace(/'/g, "''")}' -ForegroundColor Green`
          : `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`;
        spawn('cmd.exe', ['/c', 'start', 'powershell.exe', '-NoExit', '-Command', psHint], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        }).unref();
      }
      return { ok: true };
    }
    return { ok: false, error: 'Unsupported platform' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 11. Reveal folder in File Explorer
ipcMain.handle('seal:open-explorer', async (_event, { dirPath }) => {
  if (dirPath && fs.existsSync(dirPath)) {
    await shell.openPath(dirPath);
    return { ok: true };
  }
  return { ok: false };
});
