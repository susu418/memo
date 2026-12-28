'use strict';
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, screen, dialog, globalShortcut, shell } = require('electron');
const path = require('node:path');
const { Store } = require('./store');

const ICON = path.join(__dirname, 'icon.png');
const HOTKEY = 'Control+Alt+N';
const NOTE_SIZE = { width: 300, height: 340 };

if (process.env.MEMO_DATA_DIR) app.setPath('userData', process.env.MEMO_DATA_DIR);
else app.setPath('userData', path.join(app.getPath('appData'), 'Memo'));
app.setAppUserModelId('com.susu418.memo');

let store;
let tray;
let listWin;
let quitting = false;
let saveErrorShown = false;
const noteWins = new Map(); // 메모 id → 창
const notifications = new Set(); // 표시 중 GC 방지

const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false };

function secure(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 윈도우 종료·로그오프 때는 창이 닫혀도 '열려 있던 메모'로 기억한다
  for (const ev of ['query-session-end', 'session-end']) {
    win.on(ev, () => { quitting = true; store.flush(); });
  }
}

function refreshList() {
  if (listWin && !listWin.isDestroyed()) listWin.webContents.send('list:changed');
}

function visibleBounds(b) {
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  // 모니터 구성이 바뀌어 화면 밖으로 나간 메모는 기본 위치에 띄운다
  const ok = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x + b.width > a.x + 60 && b.x < a.x + a.width - 60 && b.y >= a.y - 10 && b.y < a.y + a.height - 40);
  return ok ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
}

function defaultBounds() {
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const step = (noteWins.size % 8) * 30;
  return { ...NOTE_SIZE, x: a.x + a.width - NOTE_SIZE.width - 40 - step, y: a.y + 40 + step };
}

function openNote(id, { focus = true } = {}) {
  const note = store.get(id);
  if (!note || note.deletedAt) return;
  const existing = noteWins.get(id);
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    if (focus) existing.show(); else existing.showInactive();
    existing.moveTop();
    return;
  }
  const win = new BrowserWindow({
    ...(visibleBounds(note.bounds) || defaultBounds()),
    minWidth: 230, minHeight: 180,
    frame: false, show: false, skipTaskbar: true, maximizable: false, fullscreenable: false,
    alwaysOnTop: note.pinned, icon: ICON, title: note.title || '메모', webPreferences,
  });
  noteWins.set(id, win);
  secure(win);
  store.setMeta(id, { open: true });
  win.loadFile(path.join(__dirname, 'ui/note.html'), { query: { id } });
  win.once('ready-to-show', () => (focus ? win.show() : win.showInactive()));
  const remember = () => { if (!win.isMinimized()) store.setMeta(id, { bounds: win.getBounds() }); };
  win.on('moved', remember);
  win.on('resized', remember);
  win.on('close', remember);
  win.on('closed', () => {
    noteWins.delete(id);
    if (quitting) return;
    const n = store.get(id);
    if (!n) return;
    if (!n.deletedAt && !n.doneAt && store.isEmpty(n)) store.remove(id);
    else store.setMeta(id, { open: false });
    refreshList();
  });
}

function newNote() {
  const n = store.create();
  openNote(n.id);
  refreshList();
}

function closeNote(id) {
  const w = noteWins.get(id);
  if (w) w.close();
}

function showList() {
  if (listWin) {
    if (listWin.isMinimized()) listWin.restore();
    listWin.show();
    listWin.focus();
    return;
  }
  listWin = new BrowserWindow({
    width: 380, height: 600, minWidth: 320, minHeight: 360, show: false,
    autoHideMenuBar: true, icon: ICON, title: '메모', webPreferences,
  });
  listWin.removeMenu();
  secure(listWin);
  listWin.loadFile(path.join(__dirname, 'ui/list.html'));
  listWin.once('ready-to-show', () => listWin.show());
  listWin.on('closed', () => { listWin = null; });
}

function showAllNotes() {
  for (const n of store.notes) if (n.open) openNote(n.id, { focus: false });
}

const loginOptions = () => ({ path: process.execPath, args: ['--hidden'] });
const autoStartOn = () => app.isPackaged && app.getLoginItemSettings(loginOptions()).openAtLogin;

function setAutoStart(on) {
  if (app.isPackaged) app.setLoginItemSettings({ ...loginOptions(), openAtLogin: on });
}

function buildTray() {
  tray = new Tray(ICON);
  tray.setToolTip('메모');
  const popup = () => tray.popUpContextMenu(Menu.buildFromTemplate([
    { label: '새 메모', accelerator: HOTKEY, click: newNote },
    { label: '메모 목록', click: showList },
    { label: '열린 메모 모두 앞으로', click: showAllNotes },
    { type: 'separator' },
    { label: '윈도우 시작 시 자동 실행', type: 'checkbox', checked: autoStartOn(), enabled: app.isPackaged, click: (i) => setAutoStart(i.checked) },
    { label: '저장 폴더 열기', click: () => shell.openPath(app.getPath('userData')) },
    { type: 'separator' },
    { label: '종료', click: () => app.quit() },
  ]));
  tray.on('click', showList);
  tray.on('right-click', popup);
}

function checkReminders() {
  const due = store.takeDue();
  for (const n of due) {
    const first = n.todos.find((t) => !t.done && t.text.trim());
    const note = new Notification({
      title: `⏰ ${n.title.trim() || '메모 알림'}`,
      body: (first ? first.text : n.body).trim().slice(0, 120) || '마감 시간이 되었습니다.',
      icon: ICON,
    });
    notifications.add(note);
    note.on('click', () => openNote(n.id));
    note.on('close', () => notifications.delete(note));
    note.show();
    openNote(n.id, { focus: false }); // 알림을 놓쳐도 메모가 보이도록
  }
  if (due.length) refreshList();
}

function registerIpc() {
  ipcMain.handle('note:get', (_e, id) => ({ note: store.get(id), settings: store.settings }));
  ipcMain.on('note:update', (_e, id, patch) => {
    const n = store.update(id, patch);
    const win = noteWins.get(id);
    if (n && win) {
      if ('pinned' in patch) win.setAlwaysOnTop(n.pinned);
      if ('title' in patch) win.setTitle(n.title || '메모');
    }
    refreshList();
  });
  ipcMain.on('note:new', newNote);
  ipcMain.on('note:open', (_e, id) => { openNote(id); refreshList(); });
  ipcMain.on('note:close', (_e, id) => closeNote(id));
  ipcMain.on('note:done', (_e, id, done) => {
    store.setDone(id, done === true);
    if (done) closeNote(id);
    refreshList();
  });
  ipcMain.on('note:trash', (_e, id) => {
    const n = store.get(id);
    if (!n) return;
    if (store.isEmpty(n)) store.remove(id); else store.trash(id);
    closeNote(id);
    refreshList();
  });
  ipcMain.on('note:restore', (_e, id) => { store.restore(id); refreshList(); });
  ipcMain.handle('trash:remove', async (e, id) => {
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), {
      type: 'warning', buttons: ['영구 삭제', '취소'], defaultId: 1, cancelId: 1, noLink: true,
      message: id ? '이 메모를 영구 삭제할까요?' : '휴지통을 비울까요?', detail: '삭제하면 되돌릴 수 없습니다.',
    });
    if (response !== 0) return;
    if (id) { if (store.get(id)?.deletedAt) store.remove(id); } else store.emptyTrash();
    refreshList();
  });
  ipcMain.on('list:show', showList);
  ipcMain.handle('list:get', () => ({ notes: store.notes, settings: store.settings }));
  ipcMain.on('settings:font', (_e, size) => {
    if (!Number.isFinite(size)) return;
    store.settings.fontSize = Math.min(24, Math.max(11, Math.round(size)));
    store.save();
    for (const w of noteWins.values()) w.webContents.send('settings:changed', store.settings);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (store) { showAllNotes(); showList(); } });
  app.on('window-all-closed', () => {}); // 창을 닫아도 트레이에서 계속 실행
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (store) store.flush(); });

  app.whenReady().then(() => {
    try {
      store = new Store(app.getPath('userData'));
    } catch (e) {
      dialog.showErrorBox('메모를 불러오지 못했습니다', `다른 프로그램이 파일을 사용 중인지 확인해 주세요.\n\n${e.message}`);
      app.exit(1);
      return;
    }
    store.onError = (e) => {
      setTimeout(() => store.save(), 5000); // 일시적인 잠금일 수 있으므로 다시 시도
      if (saveErrorShown || quitting) return;
      saveErrorShown = true;
      dialog.showMessageBox({ type: 'error', message: '메모를 저장하지 못했습니다. 계속 다시 시도합니다.', detail: e.message });
    };
    Menu.setApplicationMenu(null);
    store.purgeOld();
    registerIpc();
    buildTray();
    globalShortcut.register(HOTKEY, newNote);
    showAllNotes();
    if (!store.notes.length) newNote();
    if (!process.argv.includes('--hidden')) showList();
    checkReminders();
    setInterval(checkReminders, 15000);
    setInterval(() => store.purgeOld(), 6 * 3600000);
  });
}
