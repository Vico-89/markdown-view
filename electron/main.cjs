'use strict';

const { app, BrowserWindow, ipcMain, dialog, Menu, shell, protocol, net, nativeTheme, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

// ---------- Portable data location ----------
// Settings, Chromium caches, logs and temp files all live next to the app
// instead of the per-user OS folders (AppData, ~/Library, ~/.config).

function appBaseDir() {
  if (!app.isPackaged) return path.join(__dirname, '..');
  // electron-builder "portable" (Windows) and AppImage (Linux) run from a
  // temporary mount; use the location of the original executable instead.
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.env.APPIMAGE) return path.dirname(process.env.APPIMAGE);
  const exeDir = path.dirname(process.execPath);
  if (process.platform === 'darwin') {
    // .../Markdown View.app/Contents/MacOS -> folder containing the .app
    // (writing inside the bundle would break its code signature).
    return path.resolve(exeDir, '..', '..', '..');
  }
  return exeDir;
}

function isWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function setupPortablePaths() {
  // Tests and power users can still pass --user-data-dir explicitly.
  if (app.commandLine.hasSwitch('user-data-dir')) return null;
  const dataDir = path.join(appBaseDir(), app.isPackaged ? 'data' : '.appdata');
  if (!isWritable(dataDir)) return null; // e.g. installed under Program Files / /opt
  const sub = (name) => {
    const p = path.join(dataDir, name);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  app.setPath('userData', sub('userData'));
  app.setPath('sessionData', sub('session'));
  app.setPath('temp', sub('temp'));
  app.setPath('logs', sub('logs'));
  app.setPath('crashDumps', sub('crashDumps'));
  app.commandLine.appendSwitch('disk-cache-dir', sub('cache'));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = app.getPath('temp');
  return dataDir;
}

const portableDataDir = setupPortablePaths();

const MD_EXT = new Set(['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt']);
const OPEN_EXT = new Set([...MD_EXT, '.json']);
const IGNORED_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', 'dist', 'build', 'out', '__pycache__']);
const TITLEBAR_HEIGHT = 40;

// Custom scheme so the preview can load local images regardless of the page origin.
protocol.registerSchemesAsPrivileged([
  { scheme: 'local-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

/** @type {BrowserWindow | null} */
let win = null;
let isDirty = false;
let forceClose = false;
/** @type {Map<string, fs.FSWatcher>} */
const watchers = new Map();
let pendingOpenFile = findFileArg(process.argv);

function findFileArg(argv) {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    const ext = path.extname(arg).toLowerCase();
    if (OPEN_EXT.has(ext) && fs.existsSync(arg)) return path.resolve(arg);
  }
  return null;
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function overlayColors() {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#151515', symbolColor: '#e6e6e6', height: TITLEBAR_HEIGHT }
    : { color: '#f7f7f7', symbolColor: '#141414', height: TITLEBAR_HEIGHT };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 420,
    show: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1b' : '#ffffff',
    title: 'Markdown View',
    // The renderer draws its own title bar + menus; Windows keeps the
    // native minimize / maximize / close buttons on top of it.
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const showWin = () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.moveTop();
  };
  win.once('ready-to-show', showWin);
  win.webContents.once('did-finish-load', () => {
    try {
      win.setTitleBarOverlay(overlayColors());
    } catch (err) {
      console.error('setTitleBarOverlay', err);
    }
    showWin();
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('failed to load', code, desc, url);
    showWin();
  });
  setTimeout(showWin, 1500);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  // Open external links in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (devUrl && url.startsWith(devUrl)) return;
    e.preventDefault();
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
  });

  win.on('close', (e) => {
    if (forceClose || !isDirty) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['全部保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
      title: '未保存的更改',
      message: '有文档尚未保存，是否在退出前保存？',
    });
    if (choice === 0) send('app:save-and-close');
    else if (choice === 1) {
      forceClose = true;
      win.close();
    }
  });

  win.on('closed', () => {
    win = null;
    stopAllWatchers();
  });

  win.on('enter-full-screen', () => send('app:fullscreen', true));
  win.on('leave-full-screen', () => send('app:fullscreen', false));
}

nativeTheme.on('updated', () => {
  if (win && !win.isDestroyed()) win.setTitleBarOverlay(overlayColors());
});

// ---------- File system helpers ----------

async function readDir(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const result = [];
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.github') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (IGNORED_DIRS.has(e.name)) continue;
      result.push({ name: e.name, path: full, type: 'dir' });
    } else if (e.isFile() && OPEN_EXT.has(path.extname(e.name).toLowerCase())) {
      result.push({ name: e.name, path: full, type: 'file' });
    }
  }
  result.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  return result;
}

function stopAllWatchers() {
  for (const w of watchers.values()) w.close();
  watchers.clear();
}

let changeTimer = null;
const changed = new Set();

function watchRoots(roots) {
  const wanted = new Set(roots.map((r) => path.resolve(r)));
  for (const [root, w] of watchers) {
    if (!wanted.has(root)) {
      w.close();
      watchers.delete(root);
    }
  }
  for (const root of wanted) {
    if (watchers.has(root)) continue;
    try {
      const w = fs.watch(root, { recursive: true }, (_event, filename) => {
        if (filename) changed.add(path.join(root, filename.toString()));
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => {
          send('fs:changed', [...changed]);
          changed.clear();
        }, 250);
      });
      w.on('error', () => {
        w.close();
        watchers.delete(root);
      });
      watchers.set(root, w);
    } catch {
      /* folder not watchable; tree still works via manual refresh */
    }
  }
}

// ---------- IPC ----------

ipcMain.handle('dialog:open-file', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Markdown 与 JSON', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx', 'json'] },
      { name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx'] },
      { name: 'JSON', extensions: ['json'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:open-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:save', async (_e, defaultPath) => {
  const markdown = { name: 'Markdown', extensions: ['md', 'markdown'] };
  const json = { name: 'JSON', extensions: ['json'] };
  const preferJson = path.extname(defaultPath || '').toLowerCase() === '.json';
  const r = await dialog.showSaveDialog(win, {
    defaultPath: defaultPath || '未命名.md',
    filters: preferJson ? [json, markdown] : [markdown, json],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('dialog:confirm-discard', async (_e, name) => {
  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['保存', '不保存', '取消'],
    defaultId: 0,
    cancelId: 2,
    title: '未保存的更改',
    message: `是否保存对“${name || '当前文档'}”的更改？`,
    detail: '如果不保存，你的更改将会丢失。',
  });
  return ['save', 'discard', 'cancel'][choice.response];
});

ipcMain.handle('fs:read-dir', (_e, dir) => readDir(dir));
// Files that start with a UTF-8 BOM keep it on save, but the editor never sees it.
const bomFiles = new Set();
ipcMain.handle('fs:read-file', async (_e, file) => {
  const text = await fsp.readFile(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    bomFiles.add(path.resolve(file).toLowerCase());
    return text.slice(1);
  }
  bomFiles.delete(path.resolve(file).toLowerCase());
  return text;
});
ipcMain.handle('fs:write-file', async (_e, file, content) => {
  const bom = bomFiles.has(path.resolve(file).toLowerCase()) ? '\ufeff' : '';
  await fsp.writeFile(file, bom + content, 'utf8');
  return true;
});
ipcMain.handle('fs:exists', (_e, file) => fs.existsSync(file));
ipcMain.handle('fs:is-dir', async (_e, p) => {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
});
ipcMain.handle('fs:watch', (_e, roots) => watchRoots(Array.isArray(roots) ? roots : []));

ipcMain.on('app:set-dirty', (_e, dirty) => {
  isDirty = !!dirty;
  if (win) win.setDocumentEdited(isDirty);
});
ipcMain.on('app:close-now', () => {
  forceClose = true;
  if (win) win.close();
});
ipcMain.on('app:quit', () => win && win.close());
ipcMain.handle('app:take-pending-file', () => {
  const f = pendingOpenFile;
  pendingOpenFile = null;
  return f;
});
ipcMain.on('app:edit', (_e, action) => {
  if (!win) return;
  const wc = win.webContents;
  if (['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].includes(action)) wc[action]();
});
ipcMain.on('app:toggle-devtools', () => win && win.webContents.toggleDevTools());
ipcMain.on('app:toggle-fullscreen', () => win && win.setFullScreen(!win.isFullScreen()));
ipcMain.on('app:about', () => {
  dialog.showMessageBox(win, {
    type: 'info',
    title: '关于',
    message: `Markdown View ${app.getVersion()}`,
    detail:
      `一个轻量、专注的 Markdown 编辑器。\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}\n\n` +
      `数据目录：${portableDataDir ?? app.getPath('userData') + '（安装目录不可写，已回退到系统目录）'}`,
  });
});
ipcMain.on('clipboard:write', (_e, text) => clipboard.writeText(String(text)));
ipcMain.on('shell:open-external', (_e, url) => {
  if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
});
ipcMain.on('shell:show-item', (_e, p) => shell.showItemInFolder(p));

// ---------- App lifecycle ----------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const file = findFileArg(argv);
    if (win) {
      win.show();
      if (win.isMinimized()) win.restore();
      win.focus();
      if (file) send('open-path', file);
    }
  });

  app.whenReady().then(() => {
    // All menus and shortcuts live in the renderer's custom title bar.
    Menu.setApplicationMenu(null);
    protocol.handle('local-file', (request) => {
      // local-file://local/<encoded absolute path>
      const url = new URL(request.url);
      const filePath = decodeURIComponent(url.pathname.replace(/^\//, ''));
      return net.fetch(pathToFileURL(filePath).toString());
    });
    createWindow();
  }).catch((err) => {
    dialog.showErrorBox('启动失败', String(err && err.stack ? err.stack : err));
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
}
