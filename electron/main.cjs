// 小满阅读器 Windows 桌面端主进程（Electron）
// 复用 Vite 构建出的 dist/ 前端，书籍数据仍存在渲染进程的 IndexedDB 里。
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, Tray, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const isDev = !app.isPackaged && process.env.XIAOMAN_DEV === '1';

// 单实例：重复启动时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let mainWindow = null;
  let tray = null;
  let quitting = false;
  const prefsPath = () => path.join(app.getPath('userData'), 'close-behavior.json');
  const loadCloseBehavior = () => { try { return JSON.parse(fs.readFileSync(prefsPath(), 'utf8')).behavior; } catch { return null; } };
  const saveCloseBehavior = (behavior) => { try { fs.writeFileSync(prefsPath(), JSON.stringify({ behavior })); } catch {} };
  function ensureTray() {
    if (tray) return;
    const img = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA3UlEQVR4nO2XSxKCMBBEkeIcHsGl3ImlB3HpnWTpEbgIrrDUzEx6moykCmeZkH6dzqdC0+y9Dsyg+3Cctb7+Nrk04Y8t6BozbRQcHWc6ZMFSaWmoCZSEW3qigdJwSxfaA5GVGIiavabfWp2/MNGxIufrI2kbLye3DrUHJLjVDhlA489BUBMLz5UAKu5Jor5j+DdQtQH0nHvug5cB9CWTE0fhC49aAg3C3IT0VczApPpIwPugZOudkyxBtIlv/TqPYVQKkq6aQGkTmh4EWfNSyk0E2gNsGsi4zf8NN68n2XNapK1yZikAAAAASUVORK5CYII=');
    tray = new Tray(img);
    tray.setToolTip('小满阅读器');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开书架', click: () => { if (!mainWindow) createWindow(); else { mainWindow.show(); mainWindow.focus(); } } },
      { type: 'separator' },
      { label: '退出软件', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', () => { if (!mainWindow) createWindow(); else { mainWindow.show(); mainWindow.focus(); } });
  }

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  function buildMenu() {
    const template = [
      {
        label: '文件',
        submenu: [
          { role: 'quit', label: '退出' },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'copy', label: '复制' },
          { role: 'selectAll', label: '全选' },
        ],
      },
      {
        label: '查看',
        submenu: [
          { role: 'reload', label: '刷新' },
          { role: 'togglefullscreen', label: '全屏' },
          { type: 'separator' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { role: 'resetZoom', label: '实际大小' },
        ],
      },
      {
        label: '帮助',
        submenu: [
          {
            label: '关于小满阅读器',
            click: () => {
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: '关于小满阅读器',
                message: '小满阅读器',
                detail: `版本 ${app.getVersion()}\n支持 txt / epub / pdf 的本地电子书阅读器，书籍与标记全部存本地。\n项目主页：https://github.com/zuosha/xiaoman-reader`,
                buttons: ['确定'],
              });
            },
          },
          {
            label: '项目主页（GitHub）',
            click: () => shell.openExternal('https://github.com/zuosha/xiaoman-reader'),
          },
        ],
      },
    ];
    Menu.setApplicationMenu(null); // 不要文件/编辑/查看/帮助菜单栏
  }

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 1100,
      height: 800,
      minWidth: 800,
      minHeight: 600,
      title: '小满阅读器',
      autoHideMenuBar: true,
      backgroundColor: '#f5efe0',
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(__dirname, 'preload.cjs'),
      },
    });

    mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.on('closed', () => { mainWindow = null; });
    mainWindow.on('close', async (event) => {
      if (quitting) return;
      let behavior = loadCloseBehavior();
      if (!behavior) {
        event.preventDefault();
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'question', title: '关闭小满阅读器',
          message: '关闭书架窗口时，你希望？',
          detail: '选择会被记住，之后按此执行。最小化到托盘时，正在阅读的窗口不会关闭。',
          buttons: ['直接退出软件', '最小化到托盘', '取消'], defaultId: 1, cancelId: 2,
        });
        if (response === 2) return;
        behavior = response === 0 ? 'quit' : 'tray';
        saveCloseBehavior(behavior);
      }
      if (behavior === 'quit') { quitting = true; app.quit(); }
      else { event.preventDefault(); ensureTray(); mainWindow.hide(); }
    });

    // 外部链接一律用系统浏览器打开，不在应用内导航
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
      const isAppPage = url.startsWith('file://') || (isDev && url.startsWith('http://localhost'));
      if (!isAppPage) {
        event.preventDefault();
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      }
    });

    if (isDev) {
      mainWindow.loadURL('http://localhost:5173');
    } else {
      mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    }
  }

  // WebDAV 请求代理：渲染进程受 CORS 限制，改由主进程发请求。
  // 只允许 WebDAV 相关方法与 http/https 地址，请求体为文本（索引 JSON / 章节 JSON / PDF base64）。
  const readerWindows = new Map();
  ipcMain.handle('reader:open', (_event, { bookId, title }) => {
    const existing = readerWindows.get(bookId);
    if (existing && !existing.isDestroyed()) { existing.focus(); return true; }
    const win = new BrowserWindow({
      width: 1280, height: 860, minWidth: 800, minHeight: 600,
      title: title || '小满阅读器', backgroundColor: '#f5efe0', show: false,
      webPreferences: {
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        preload: path.join(__dirname, 'preload.cjs'),
      },
    });
    readerWindows.set(bookId, win);
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => readerWindows.delete(bookId));
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    if (isDev) win.loadURL(`http://localhost:5173/#read=${encodeURIComponent(bookId)}`);
    else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash: `read=${encodeURIComponent(bookId)}` });
    return true;
  });
  ipcMain.handle('shelf:show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else { mainWindow.show(); mainWindow.focus(); }
    return true;
  });
  ipcMain.handle('image:save-as', async (event, { dataUrl }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '保存图片', defaultPath: 'xiaoman-image.jpg',
      filters: [{ name: '图片', extensions: ['jpg', 'png'] }],
    });
    if (canceled || !filePath) return { saved: false, error: '已取消或对话框未打开' };
    const base64 = String(dataUrl).split(',')[1] || '';
    fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
    return { saved: true, path: filePath };
  });
  ipcMain.handle('reader:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
    return true;
  });

  ipcMain.handle('webdav:request', async (_event, { method, url, headers, body }) => {
    const allowed = ['PROPFIND', 'GET', 'PUT', 'MKCOL', 'DELETE', 'HEAD'];
    if (!allowed.includes(method)) throw new Error(`不允许的方法：${method}`);
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('只允许 http/https 地址');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(url, { method, headers, body, signal: controller.signal });
      return { status: res.status, bodyText: await res.text() };
    } finally {
      clearTimeout(timer);
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (quitting || loadCloseBehavior() !== 'tray') { if (process.platform !== 'darwin') app.quit(); }
    else ensureTray(); // 托盘模式：阅读窗口全关也不退出
  });
  app.on('before-quit', () => { quitting = true; });
}
