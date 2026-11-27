const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { makeProjects } = require('./projects.cjs');
const { makeComments } = require('./codex.cjs');
const { injectPreview } = require('./ui/preview-bridge.cjs');

app.setName('OpenDesign Local');
if (process.env.OD_LOCAL_DATA_DIR) app.setPath('userData', path.resolve(process.env.OD_LOCAL_DATA_DIR));
protocol.registerSchemesAsPrivileged(
  ['studio', 'od-preview'].map((scheme) => ({
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  })),
);

const home = 'studio://app/index.html';
const uiDir = path.join(__dirname, 'ui');
const appPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src od-preview:; base-uri 'none'; object-src 'none'; form-action 'none'";
let win, comments, active, watcher, debounce;
let closing = false;

function notify(change) {
  if (win && !win.isDestroyed()) win.webContents.send('studio:change', change);
}

function unwatch() {
  watcher?.close();
  watcher = null;
  active = null;
  clearTimeout(debounce);
}

function watch(project) {
  if (active?.id === project.id) return;
  unwatch();
  active = project;
  try {
    let entriesChanged = false;
    watcher = fs.watch(project.root, { recursive: true }, (event, filename) => {
      if (filename && /(^|[/\\])(\.|node_modules(?:[/\\]|$))/.test(filename)) return;
      clearTimeout(debounce);
      entriesChanged ||= event === 'rename' || !filename;
      debounce = setTimeout(() => {
        notify({ kind: 'files', projectId: project.id, entriesChanged });
        entriesChanged = false;
      }, 180);
    });
    watcher.on('error', () => {
      watcher?.close();
      watcher = null;
    });
  } catch {
    /* Preview still updates after a Codex run on volumes without file events. */
  }
}

const isHtml = (file) => typeof file === 'string' && /\.html?$/i.test(file);
function wireStudio(projects) {
  function handle(key, fn) {
    ipcMain.handle('studio:' + key, (event, ...args) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        !event.senderFrame ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== home
      ) {
        throw new Error('Only the studio window can perform this action.');
      }
      return fn(...args);
    });
  }
  async function htmlPath(id, file) {
    if (!isHtml(file)) throw new Error('Choose an HTML file from this project.');
    const target = await projects.resolveFile(id, file);
    if (!isHtml(target)) throw new Error('Choose an HTML file from this project.');
    return target;
  }

  handle('projects', () => projects.list());
  handle('importFolder', async () => {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: 'Открыть папку проекта',
    });
    return result.canceled ? null : projects.importFolder(result.filePaths[0]);
  });
  handle('files', (id) => projects.files(id));
  handle('previewUrl', async (id, file) => {
    await htmlPath(id, file);
    watch(projects.byId(id));
    return 'od-preview://' + id + '/' + file.split('/').map(encodeURIComponent).join('/');
  });
  handle('leaveProject', unwatch);
  handle('readHtml', async (id, file) => fs.promises.readFile(await htmlPath(id, file), 'utf8'));
  handle('saveHtml', async (id, file, original, next) => {
    const target = await htmlPath(id, file);
    if (typeof original !== 'string' || typeof next !== 'string') throw new Error('Invalid HTML edit.');
    const tmp = path.join(path.dirname(target), '.studio-edit-' + randomUUID());
    try {
      fs.writeFileSync(tmp, next, { flag: 'wx', mode: fs.statSync(target).mode });
      if (fs.readFileSync(target, 'utf8') !== original)
        throw new Error('Файл изменился. Обновите холст перед сохранением.');
      fs.renameSync(tmp, target);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
  handle('history', (id) => [...projects.legacyHistory(id), ...comments.history(id)]);
  handle('send', async (id, file, target, text, images) => {
    await htmlPath(id, file);
    return comments.send(id, file, target, text, images);
  });
  handle('readImage', (projectId, commentId, imageId) =>
    comments.readImage(projectId, commentId, imageId),
  );
  handle('cancel', (id) => comments.cancel(id));
}

function serve(projects) {
  protocol.handle('studio', async (request) => {
    const url = new URL(request.url);
    const name = url.pathname.slice(1);
    if (url.hostname !== 'app' || !/^[\w.-]+\.(html|css|js|mjs|svg|woff2)$/.test(name))
      return new Response(null, { status: 404 });
    try {
      const res = await net.fetch(pathToFileURL(path.join(uiDir, name)).href);
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', appPolicy);
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  protocol.handle('od-preview', async (request) => {
    try {
      const url = new URL(request.url);
      if (active?.id !== url.hostname || !['HEAD', 'GET'].includes(request.method))
        return new Response(null, { status: 403 });
      let file = decodeURIComponent(url.pathname.slice(1));
      if (!file || file.endsWith('/')) file += 'index.html';
      const target = await projects.resolveFile(url.hostname, file);
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (isHtml(target)) {
        headers['Content-Type'] = 'text/html; charset=utf-8';
        return new Response(
          request.method === 'HEAD' ? null : injectPreview(await fs.promises.readFile(target, 'utf8')),
          { headers },
        );
      }
      const res = await net.fetch(pathToFileURL(target).href, {
        method: request.method,
        headers: request.headers,
      });
      const resultHeaders = new Headers(res.headers);
      for (const [key, value] of Object.entries(headers)) resultHeaders.set(key, value);
      if (/\.m?js$/i.test(target)) resultHeaders.set('Content-Type', 'text/javascript');
      return new Response(res.body, { status: res.status, headers: resultHeaders });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.show();
  });
  app
    .whenReady()
    .then(() => {
      const dataDir = app.getPath('userData');
      const projects = makeProjects({ dataDir });
      comments = makeComments({
        dataDir,
        projectById: (id) => projects.byId(id),
        onChange: (projectId) => notify({ kind: 'comments', projectId }),
      });
      wireStudio(projects);
      serve(projects);
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
        callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { label: app.name, submenu: [{ role: 'hide' }, { role: 'quit' }] },
          { role: 'editMenu' },
          { role: 'windowMenu' },
        ]),
      );
      win = new BrowserWindow({
        title: app.name,
        width: 1440,
        height: 920,
        minWidth: 760,
        minHeight: 490,
        backgroundColor: '#f6f6f4',
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-frame-navigate', (event) => {
        if (
          event.isMainFrame
            ? event.url !== home
            : !active || !event.url.startsWith('od-preview://' + active.id + '/')
        )
          event.preventDefault();
      });
      win.loadURL(home);
    })
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (closing || !comments) return;
    event.preventDefault();
    closing = true;
    unwatch();
    Promise.resolve(comments.close()).finally(() => app.quit());
  });
}
