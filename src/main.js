'use strict';
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, screen, dialog, globalShortcut, nativeTheme, powerMonitor, protocol, shell } = require('electron');
const path = require('node:path');
const { Store } = require('./store');
const { findSources, readSource } = require('./importer');
const { createUpdates } = require('./updates');
const { layoutKey, findPlace, withPlace, same } = require('./placement');

const ICON = path.join(__dirname, 'icon.png');
const HOTKEY = 'Control+Alt+N';
const NOTE_SIZE = { width: 300, height: 340 };

if (process.env.MEMO_DATA_DIR) app.setPath('userData', process.env.MEMO_DATA_DIR);
else app.setPath('userData', path.join(app.getPath('appData'), 'Memo'));
// 저장된 이미지를 화면에 보여 주는 전용 주소 (memo-image://i/파일이름)
protocol.registerSchemesAsPrivileged([{ scheme: 'memo-image', privileges: { standard: true, secure: true } }]);
app.setAppUserModelId('com.susu418.memo');

let store;
let tray;
let listWin;
let quitting = false;
let saveErrorShown = false;
let retryTimer = null;
let listTimer = null;
let updates;
const noteWins = new Map(); // 메모 id → 창
const placers = new Map(); // 메모 id → { place, commit, cancel }
const notifications = new Set(); // 표시 중 GC 방지

// 창 크기를 바꿀 때 가장자리가 번쩍이지 않도록 테마에 맞춘 바탕색
const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#202020' : '#ffffff');

const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false };

function secure(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 윈도우 종료·로그오프 때는 창이 닫혀도 '열려 있던 메모'로 기억한다
  // (query-session-end 뒤에는 종료가 취소될 수 있으므로 저장만 한다)
  win.on('query-session-end', () => { commitPlaces(); store.flush(); });
  win.on('session-end', () => { quitting = true; commitPlaces(); store.flush(); });
}

// 글자를 칠 때마다 목록을 다시 그리지 않도록 짧게 모아서 알린다
function refreshList() {
  listTimer ??= setTimeout(() => {
    listTimer = null;
    if (listWin && !listWin.isDestroyed()) listWin.webContents.send('list:changed');
  }, 100);
}

// 메모를 쓰는 동안은 선명하게, 다른 창으로 가면 정해 둔 투명도로 보인다
function applyOpacity(id, sharp) {
  const win = noteWins.get(id);
  const opacity = sharp ? 1 : (store.get(id)?.opacity ?? 100) / 100;
  if (win && !win.isDestroyed()) win.setOpacity(opacity);
}

// 창 위치를 현재 모니터 구성에 맞춰 놓고, 사용자가 옮기면 그 구성의 위치로 기억한다
function trackPlace(id, win) {
  let timer = null;
  let key = '';
  let applied = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const commit = () => {
    if (!timer) return;
    cancel();
    if (win.isDestroyed() || win.isMinimized()) return;
    const bounds = win.getBounds();
    if (same(bounds, applied)) return; // 프로그램이 놓은 자리는 새로 기억하지 않는다
    applied = null;
    store.setMeta(id, { bounds, places: withPlace(store.get(id)?.places, key, bounds) });
  };
  const place = () => {
    cancel();
    const target = findPlace(store.get(id), screen.getAllDisplays()) || defaultBounds(win);
    win.setBounds(target);
    // 배율이 다른 모니터로 넘어가면 크기가 달라질 수 있어 한 번 더 맞춘다
    if (!same(win.getBounds(), target)) win.setBounds(target);
    applied = win.getBounds();
  };
  const moved = () => {
    if (layoutTimer) return; // 모니터가 바뀌는 중의 이동은 윈도우가 옮긴 것이다
    if (!timer) key = layoutKey(screen.getAllDisplays());
    clearTimeout(timer);
    timer = setTimeout(commit, 700);
  };
  place();
  win.on('move', moved);
  win.on('resize', moved);
  win.on('close', commit);
  placers.set(id, { place, commit, cancel });
}

function commitPlaces() { for (const p of placers.values()) p.commit(); }

// 모니터가 연결·해제되면 윈도우가 창을 옮기는데, 그 이동은 버리고 새 구성의 위치로 되돌린다
let layoutTimer = null;
function onLayoutChange() {
  for (const p of placers.values()) p.cancel();
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    layoutTimer = null;
    for (const p of placers.values()) p.place();
  }, 1000);
}

// 기본 자리: 화면 오른쪽 위부터 계단식으로, 다른 메모가 없는 첫 자리
function defaultBounds(self) {
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const taken = [...noteWins.values()].filter((w) => w !== self && !w.isDestroyed()).map((w) => w.getPosition());
  const slot = (i) => {
    const step = (i % 8) * 30;
    return { ...NOTE_SIZE, x: a.x + a.width - NOTE_SIZE.width - 40 - step - Math.floor(i / 8) * 45, y: a.y + 40 + step };
  };
  for (let i = 0; i < 64; i++) {
    const b = slot(i);
    if (!taken.some(([x, y]) => Math.abs(x - b.x) < 10 && Math.abs(y - b.y) < 10)) return b;
  }
  return slot(0);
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
    ...(findPlace(note, screen.getAllDisplays()) || defaultBounds()),
    minWidth: 230, minHeight: 180,
    frame: false, show: false, skipTaskbar: true, maximizable: false, fullscreenable: false,
    alwaysOnTop: note.pinned, opacity: focus ? 1 : note.opacity / 100, icon: ICON, backgroundColor: backgroundColor(), title: note.title || '메모', webPreferences,
  });
  noteWins.set(id, win);
  secure(win);
  store.setMeta(id, { open: true });
  trackPlace(id, win);
  win.on('focus', () => applyOpacity(id, true));
  win.on('blur', () => applyOpacity(id, false));
  win.loadFile(path.join(__dirname, 'ui/note.html'), { query: { id } });
  win.once('ready-to-show', () => (focus ? win.show() : win.showInactive()));
  win.on('closed', () => {
    noteWins.delete(id);
    placers.get(id)?.cancel();
    placers.delete(id);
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
    autoHideMenuBar: true, icon: ICON, backgroundColor: backgroundColor(), title: '메모', webPreferences,
  });
  listWin.removeMenu();
  secure(listWin);
  listWin.loadFile(path.join(__dirname, 'ui/list.html'));
  listWin.once('ready-to-show', () => listWin.show());
  listWin.on('closed', () => { listWin = null; });
}

// 위메모와 스티키 메모에서 가져오기. 가져온 메모는 바탕화면에 띄우지 않고 목록에만 더한다
async function importNotes() {
  const ask = (options) => {
    const o = { type: 'info', title: '메모 가져오기', buttons: ['확인'], noLink: true, ...options };
    return listWin ? dialog.showMessageBox(listWin, o) : dialog.showMessageBox(o);
  };
  const sources = findSources();
  if (!sources.length) {
    await ask({ message: '가져올 프로그램을 찾지 못했습니다.', detail: '이 컴퓨터에 위메모나 윈도우 스티키 메모의 저장 파일이 없습니다.' });
    return;
  }
  const found = [];
  const failed = [];
  for (const s of sources) {
    try {
      const items = store.newItems(readSource(s));
      if (items.length) found.push({ name: s.name, items });
    } catch (e) {
      failed.push(`${s.name}를 읽지 못했습니다: ${e.message}`);
    }
  }
  if (!found.length) {
    await ask(failed.length ? { type: 'error', message: '메모를 가져오지 못했습니다.', detail: failed.join('\n') }
      : { message: '새로 가져올 메모가 없습니다.', detail: '이미 가져온 메모는 휴지통에 있어도 다시 가져오지 않습니다. 다시 가져오려면 휴지통에서 영구 삭제하세요.' });
    return;
  }
  const buttons = found.length > 1 ? ['모두 가져오기', ...found.map((f) => `${f.name}만`), '취소'] : ['가져오기', '취소'];
  const { response } = await ask({
    type: 'question', buttons, defaultId: 0, cancelId: buttons.length - 1,
    message: `${found.map((f) => `${f.name} ${f.items.length}개`).join(', ')}를 가져올까요?`,
    detail: ['원래 프로그램의 메모는 바뀌지 않습니다.', ...failed].join('\n'),
  });
  if (response === buttons.length - 1) return;
  const chosen = response === 0 ? found : [found[response - 1]];
  const r = store.importNotes(chosen.flatMap((f) => f.items));
  refreshList();
  await ask({
    message: `메모 ${r.added}개를 가져왔습니다.`,
    detail: [
      '목록에서 메모를 누르면 열립니다.',
      r.lostImages && `이미지 ${r.lostImages}개는 읽지 못해 빠졌습니다.`,
      r.lostAlarms && `알림 ${r.lostAlarms}개는 날짜를 알 수 없어 빠졌습니다.`,
    ].filter(Boolean).join('\n'),
  });
}

function showAllNotes() {
  for (const n of store.notes) if (n.open) openNote(n.id, { focus: false });
}

const loginOptions = () => ({ path: process.execPath, args: ['--hidden'] });
const autoStartOn = () => app.isPackaged && app.getLoginItemSettings(loginOptions()).openAtLogin;

function setAutoStart(on) {
  if (app.isPackaged) app.setLoginItemSettings({ ...loginOptions(), openAtLogin: on });
}

// 업데이트를 내려받는 동안 보이는 창. 닫으면 취소한다
function openProgress(version, onCancel) {
  const win = new BrowserWindow({
    width: 380, height: 170, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
    autoHideMenuBar: true, icon: ICON, backgroundColor: backgroundColor(), title: '메모 업데이트', webPreferences,
  });
  win.removeMenu();
  secure(win);
  win.loadFile(path.join(__dirname, 'ui/update.html'), { query: { version } });
  win.once('ready-to-show', () => win.show());
  win.on('closed', onCancel);
  const alive = () => !win.isDestroyed();
  return {
    set: (percent) => { if (alive()) { win.webContents.send('update:progress', percent); win.setProgressBar(percent / 100); } },
    focus: () => { if (alive()) win.focus(); },
    close: () => { win.removeListener('closed', onCancel); if (alive()) win.destroy(); },
  };
}

function initUpdates() {
  updates = createUpdates({
    updater: require('electron-updater').autoUpdater,
    version: app.getVersion(),
    ask: (options) => dialog.showMessageBox({ type: 'info', title: '업데이트 확인', buttons: ['확인'], noLink: true, ...options }),
    openPage: (url) => shell.openExternal(url),
    openProgress,
    save: () => { commitPlaces(); return store.flush(); },
    skipped: () => store.settings.skipUpdate,
    skip: (version) => { store.setSettings({ skipUpdate: version }); store.save(); },
  });
  if (!app.isPackaged) return;
  // 켜고 1분 뒤, 그 뒤로는 하루에 한 번. 절전했다 깨어나거나 확인에 실패해도 한 시간 안에 다시 본다
  let last = 0;
  let running = false;
  const auto = async () => {
    if (running || Date.now() - last < 86400000) return;
    running = true;
    // 글을 쓰는 중에 창이 떠서 Enter로 잘못 눌리지 않도록 잠시 손을 뗄 때까지 기다린다
    while (powerMonitor.getSystemIdleTime() < 10) await new Promise((r) => setTimeout(r, 3000));
    if (await updates.check({ auto: true })) last = Date.now();
    running = false;
  };
  setTimeout(auto, 60000);
  setInterval(auto, 3600000);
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
    { label: '업데이트 확인', click: () => updates.check() },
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

// 종료 직전 저장. 실패하면 알리고, 종료를 취소하면 false를 돌려준다
function saveBeforeQuit() {
  commitPlaces();
  while (!store.flush()) {
    const choice = dialog.showMessageBoxSync({
      type: 'error', buttons: ['다시 시도', '저장하지 않고 종료', '취소'], defaultId: 0, cancelId: 2, noLink: true,
      message: '메모를 저장하지 못했습니다.', detail: '그대로 종료하면 마지막으로 수정한 내용이 사라질 수 있습니다.',
    });
    if (choice === 1) return true;
    if (choice === 2) return false;
  }
  return true;
}

function registerIpc() {
  ipcMain.handle('note:get', (_e, id) => ({ note: store.get(id), settings: store.settings }));
  ipcMain.on('note:update', (_e, id, patch) => {
    const n = store.update(id, patch);
    const win = noteWins.get(id);
    if (n && win) {
      if ('pinned' in patch) win.setAlwaysOnTop(n.pinned);
      if ('opacity' in patch) applyOpacity(id, false); // 조절하는 동안은 창이 활성이어도 결과를 보여 준다
      if ('title' in patch) win.setTitle(n.title || '메모');
    }
    refreshList();
  });
  ipcMain.on('note:sharp', (_e, id) => { if (noteWins.get(id)?.isFocused()) applyOpacity(id, true); });
  ipcMain.handle('image:add', (_e, id, bytes) => {
    try {
      const name = store.addImage(id, Buffer.from(bytes));
      refreshList();
      return { name };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('image:remove', async (e, id, name) => {
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), {
      type: 'warning', buttons: ['삭제', '취소'], defaultId: 1, cancelId: 1, noLink: true,
      message: '이 이미지를 삭제할까요?', detail: '이미지는 휴지통에 남지 않습니다.',
    });
    if (response !== 0) return false;
    store.removeImage(id, name);
    refreshList();
    return true;
  });
  ipcMain.on('image:open', (_e, name) => {
    const file = store.images.path(name);
    if (file) shell.openPath(file);
  });
  ipcMain.on('note:new', newNote);
  ipcMain.on('note:open', (_e, id) => { openNote(id); refreshList(); });
  ipcMain.on('note:close', (_e, id) => closeNote(id));
  ipcMain.on('note:done', (_e, id, done) => {
    store.setDone(id, done === true);
    if (done) closeNote(id);
    else noteWins.get(id)?.webContents.send('note:reopened');
    refreshList();
  });
  const trash = (id) => {
    const n = store.get(id);
    if (!n || n.deletedAt) return;
    if (store.isEmpty(n)) store.remove(id); else store.trash(id);
    closeNote(id);
    refreshList();
  };
  ipcMain.on('note:trash', (_e, id) => trash(id));
  ipcMain.handle('notes:trash', async (e, ids) => {
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), {
      type: 'question', buttons: ['삭제', '취소'], defaultId: 0, cancelId: 1, noLink: true,
      message: `메모 ${ids.length}개를 삭제할까요?`, detail: '휴지통에서 30일 안에 복원할 수 있습니다.',
    });
    if (response === 0) ids.forEach(trash);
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
  ipcMain.handle('notes:import', importNotes);
  ipcMain.handle('list:get', () => ({ notes: store.notes, settings: store.settings }));
  ipcMain.on('settings:update', (_e, patch) => {
    store.setSettings(patch);
    store.save();
    for (const w of noteWins.values()) w.webContents.send('settings:changed', store.settings);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (store) { showAllNotes(); showList(); } });
  app.on('window-all-closed', () => {}); // 창을 닫아도 트레이에서 계속 실행
  app.on('before-quit', (e) => {
    quitting = true;
    if (store && !saveBeforeQuit()) { quitting = false; e.preventDefault(); }
  });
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
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => store.save(), 5000); // 일시적인 잠금일 수 있으므로 다시 시도
      if (saveErrorShown || quitting) return;
      saveErrorShown = true;
      dialog.showMessageBox({ type: 'error', message: '메모를 저장하지 못했습니다. 계속 다시 시도합니다.', detail: e.message });
    };
    store.onSaved = () => { saveErrorShown = false; }; // 회복된 뒤 다시 실패하면 또 알린다
    Menu.setApplicationMenu(null);
    store.purgeOld();
    protocol.handle('memo-image', (req) => {
      const image = store.images.read(new URL(req.url).pathname.slice(1));
      return image ? new Response(image.data, { headers: { 'content-type': image.type } }) : new Response(null, { status: 404 });
    });
    registerIpc();
    initUpdates();
    buildTray();
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, onLayoutChange);
    nativeTheme.on('updated', () => { for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(backgroundColor()); });
    globalShortcut.register(HOTKEY, newNote);
    showAllNotes();
    if (!store.notes.length) newNote();
    if (!process.argv.includes('--hidden')) showList();
    if (store.damaged.length) {
      dialog.showMessageBox({
        type: 'warning', title: '메모', buttons: ['확인'], noLink: true,
        message: store.notes.length ? '저장 파일이 손상되어 백업에서 메모를 되살렸습니다.' : '저장 파일이 손상되어 메모를 불러오지 못했습니다.',
        detail: `${store.notes.length ? '마지막에 고친 내용 일부가 빠졌을 수 있습니다.\n' : ''}손상된 파일은 지우지 않고 보관했습니다.\n\n${store.damaged.join('\n')}`,
      });
    }
    checkReminders();
    setInterval(checkReminders, 15000);
    setInterval(() => store.purgeOld(), 6 * 3600000);
  });
}
