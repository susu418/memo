'use strict';
// 고친 버그가 다시 생기지 않는지 실제 앱으로 확인한다. 실행: npm run test:e2e
const { test } = require('node:test');
const { _electron } = require('playwright');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  for (let i = 0; i < ms / 100; i++) { if (await fn()) return; await wait(100); }
  throw new Error(`시간 초과: ${what}`);
}

// 준비된 메모로 앱을 띄우고, 끝나면 정리한다
async function withApp(notes, fn, env = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-reg-'));
  const file = path.join(data, 'notes.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, settings: {}, notes: notes.map((n) => ({ title: n.id, open: true, ...n })) }));
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['-r', path.join(__dirname, 'app-hook.js'), root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, MEMO_DATA_DIR: data, ...env },
  });
  const page = (id) => app.windows().find((w) => w.url().endsWith(`id=${id}`));
  const list = () => app.windows().find((w) => w.url().includes('list.html'));
  try {
    await until(() => list() && notes.every((n) => page(n.id)), '창 열림');
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => w.isVisible())), '창 표시');
    await fn({ app, page, list, data, saved: () => JSON.parse(fs.readFileSync(file, 'utf8')).notes });
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }
}

// 모니터 연결·해제를 흉내 낸다. 모니터 하나의 너비를 돌려준다
const setDisplays = (app, count) => app.evaluate(({ screen }, n) => {
  global.realDisplays ??= screen.getAllDisplays();
  const one = global.realDisplays[0];
  const two = { ...one, id: 999, bounds: { ...one.bounds, x: one.bounds.width }, workArea: { ...one.workArea, x: one.bounds.width + one.workArea.x } };
  screen.getAllDisplays = () => (n === 2 ? [one, two] : [one]);
  screen.emit(n === 2 ? 'display-added' : 'display-removed');
  return one.bounds.width;
}, count);
const move = (app, id, x, y) => app.evaluate(({ BrowserWindow }, p) => {
  BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(`id=${p.id}`)).setPosition(p.x, p.y);
}, { id, x, y });
const position = (app, id) => app.evaluate(({ BrowserWindow }, v) =>
  BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(`id=${v}`)).getPosition(), id);
const near = (p, x, y) => Math.abs(p[0] - x) <= 2 && Math.abs(p[1] - y) <= 2;
// 창이 닫히는 동작은 예약해서 실행한다
const closeWindow = (page) => page.evaluate(() => { setTimeout(() => document.querySelector('#close').click(), 50); });

const opts = { timeout: 45000 };

test('모니터를 뽑아도 메모들이 한 자리에 겹치지 않는다', opts, () =>
  withApp(Array.from({ length: 10 }, (_, i) => ({ id: `n${i}` })), async ({ app }) => {
    const width = await setDisplays(app, 2);
    await wait(1300);
    for (let i = 0; i < 10; i++) await move(app, `n${i}`, width + 50 + i * 20, 60 + i * 20);
    await wait(1000);
    await setDisplays(app, 1);
    await wait(1500);
    const places = [];
    for (let i = 0; i < 10; i++) places.push(await position(app, `n${i}`));
    for (const [i, p] of places.entries()) {
      assert.ok(p[0] < width, `보이는 화면 안: ${p}`);
      for (const q of places.slice(i + 1)) assert.ok(!near(p, ...q), `겹침: ${places.join(' / ')}`);
    }
  }));

test('모니터가 바뀔 때 윈도우가 옮긴 위치는 기억하지 않는다', opts, () =>
  withApp([{ id: 'a' }], async ({ app }) => {
    await setDisplays(app, 1);
    await wait(1300);
    await move(app, 'a', 200, 150);
    await wait(1000);
    const width = await setDisplays(app, 2);
    await wait(1300);
    await move(app, 'a', width + 120, 90);
    await wait(1000);
    await setDisplays(app, 1);
    await wait(50);
    await move(app, 'a', 30, 30); // 윈도우가 옮긴 상황
    await wait(1800);
    const p = await position(app, 'a');
    assert.ok(near(p, 200, 150), `원래 자리로 복귀해야 함: ${p}`);
  }));

test('완료한 할 일의 맨 앞에서 Enter를 눌러도 완료 표시가 글자를 따라간다', opts, () =>
  withApp([{ id: 'a', todos: [{ text: '신고서 제출', done: true }] }], async ({ page }) => {
    await page('a').locator('.todo .rich').click();
    await page('a').keyboard.press('Home');
    await page('a').keyboard.press('Enter');
    const todos = await page('a').evaluate(() => note.todos.map((t) => [t.text, t.done]));
    assert.deepEqual(todos, [['', false], ['신고서 제출', true]]);
  }));

test('목록에서 완료를 해제하면 열려 있는 메모 창도 바뀐다', opts, () =>
  withApp([{ id: 'a', doneAt: 1000 }], async ({ page, list }) => {
    assert.match(await page('a').textContent('#done'), /다시 진행/);
    await list().click('[data-tab=done]');
    await list().click('.acts button:has-text("복구")');
    await until(async () => (await page('a').textContent('#doneItem')) === '메모 완료', '메모 창 갱신', 3000);
  }));

test('완료 탭의 복구 버튼은 삭제 왼쪽에 있고 메모를 진행 중으로 되돌린다', opts, () =>
  withApp([{ id: 'a', doneAt: 1000 }, { id: 'b' }], async ({ list, saved }) => {
    assert.deepEqual(await list().locator('.acts button').allTextContents(), ['삭제']); // 진행 중 탭에는 없음
    await list().click('[data-tab=done]');
    const box = (name) => list().locator('.acts button', { hasText: name }).boundingBox();
    const [restore, del] = [await box('복구'), await box('삭제')];
    assert.ok(restore.x + restore.width <= del.x && Math.abs(restore.y - del.y) < 2, '삭제 버튼 왼쪽');
    if (process.env.SHOT_LIST) await list().screenshot({ path: process.env.SHOT_LIST });
    await list().click('.acts button:has-text("복구")');
    await until(async () => (await list().textContent('[data-tab=active]')) === '진행 중 2', '진행 중으로 이동', 3000);
    await until(() => saved().find((n) => n.id === 'a').doneAt === null, '저장', 3000);
  }));

test('취소선: 본문과 완료한 할 일에 적용·해제되고 다시 그려도 남는다', opts, () =>
  withApp([{ id: 'a', body: '하나 둘', todos: [{ text: '신고', done: true }, { text: '납부', done: false }] }], async ({ page }) => {
    const p = page('a');
    const strike = '[data-cmd=strikeThrough]';
    await p.click('#body');
    await p.keyboard.press('Control+A');
    await p.keyboard.press('Control+T');
    await p.click('[data-cmd=underline]');
    assert.deepEqual(await p.evaluate(() => note.bodyMarks), [[0, 4, 12]]);
    await p.click('[data-cmd=underline]');
    await p.click(strike);
    assert.deepEqual(await p.evaluate(() => note.bodyMarks), []);
    // 완료해서 줄이 그어진 할 일도 서식은 따로 기억한다
    await p.locator('.todo .rich').first().click();
    assert.equal(await p.getAttribute(strike, 'aria-pressed'), 'false');
    await p.keyboard.press('Control+A');
    await p.click(strike);
    assert.deepEqual(await p.evaluate(() => note.todos[0].marks), [[0, 2, 8]]);
    await p.evaluate(() => renderTodos());
    assert.equal(await p.locator('.todo s').textContent(), '신고');
    await p.locator('.todo .rich').first().click();
    await p.keyboard.press('Control+A');
    await p.click(strike);
    assert.deepEqual(await p.evaluate(() => note.todos[0].marks), []);
  }));

test('글머리 기호: 전환, 이어 쓰기, 끝내기, 여러 줄', opts, () =>
  withApp([{ id: 'a', todos: [{ text: '할 일', done: false }] }], async ({ page, app }) => {
    const p = page('a');
    const body = () => p.evaluate(() => note.body);
    const pressed = () => p.getAttribute('#bullet', 'aria-pressed');
    await p.click('#body');
    await p.click('#bullet'); // 빈 본문
    await p.keyboard.type('하나');
    await p.keyboard.press('Enter');
    await p.keyboard.type('둘');
    assert.equal(await body(), '• 하나\n• 둘');
    assert.equal(await pressed(), 'true');
    await p.keyboard.press('Enter');
    await p.keyboard.press('Enter'); // 빈 기호 줄에서 Enter: 끝내기
    await p.keyboard.type('셋');
    assert.equal(await body(), '• 하나\n• 둘\n셋');
    assert.equal(await pressed(), 'false');
    await p.keyboard.press('Control+Shift+L');
    await p.keyboard.type('!'); // 커서는 글자 끝에 그대로
    assert.equal(await body(), '• 하나\n• 둘\n• 셋!');
    assert.equal(await p.locator('.todo').count(), 1); // 할 일 추가(Ctrl+L)와 구분
    await p.keyboard.press('Home');
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('Backspace');
    assert.equal(await body(), '• 하나\n• 둘\n셋!');
    // 붙여넣은 여러 줄(중간에 빈 줄, 굵은 글자 포함)
    await p.keyboard.press('Control+A');
    await app.evaluate(({ clipboard }) => clipboard.writeText('가\r\n\r\n나\r\n• 다'));
    await p.keyboard.press('Control+V');
    await p.keyboard.press('Shift+Home');
    await p.keyboard.press('Control+B');
    await p.keyboard.press('Control+A');
    await p.click('#bullet');
    assert.equal(await body(), '• 가\n\n• 나\n• 다');
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
    await p.click('#bullet');
    assert.equal(await body(), '가\n\n나\n다');
    await p.click('#bullet');
    assert.equal(await body(), '• 가\n\n• 나\n• 다');
    // 할 일에서는 본문을 건드리지 않고 안내만 한다
    await p.locator('.todo .rich').click();
    await p.click('#bullet');
    assert.ok(await p.locator('#toast').isVisible());
    assert.equal(await body(), '• 가\n\n• 나\n• 다');
  }));

test('윈도우 종료를 취소한 뒤 닫은 메모는 닫힌 것으로 기억한다', opts, () =>
  withApp([{ id: 'a' }, { id: 'b' }], async ({ app, page, saved }) => {
    const emit = (ev) => app.evaluate(({ BrowserWindow }, v) => { BrowserWindow.getAllWindows()[0].emit(v, {}); }, ev);
    await emit('query-session-end');
    await closeWindow(page('a'));
    await until(() => !page('a'), 'a 닫힘');
    await wait(600);
    assert.equal(saved().find((n) => n.id === 'a').open, false);
    // 실제로 종료될 때 닫힌 메모는 다음 실행 때 다시 열려야 한다
    await emit('session-end');
    await closeWindow(page('b'));
    await until(() => !page('b'), 'b 닫힘');
    await wait(600);
    assert.equal(saved().find((n) => n.id === 'b').open, true);
  }));

test('종료할 때 저장하지 못하면 알리고, 취소하면 계속 실행한다', opts, () =>
  withApp([{ id: 'a' }], async ({ app, page, data, saved }) => {
    const block = path.join(data, 'notes.json.tmp');
    await app.evaluate(({ dialog }) => {
      global.asked = 0;
      dialog.showMessageBox = async () => ({ response: 0 });
      dialog.showMessageBoxSync = () => { global.asked++; return 2; }; // 취소
    });
    await wait(600);
    fs.mkdirSync(block); // 임시 파일 자리를 막아 저장을 실패시킨다
    await page('a').fill('#title', '마지막 수정');
    await app.evaluate(({ app: a }) => { setTimeout(() => a.quit(), 50); });
    await wait(800);
    assert.equal(await app.evaluate(() => global.asked), 1);
    assert.equal(await page('a').inputValue('#title'), '마지막 수정');
    fs.rmdirSync(block);
    await app.close();
    assert.equal(saved()[0].title, '마지막 수정');
    assert.equal(saved()[0].open, true);
  }));

test('위메모를 목록 창에서 가져오고, 취소하면 아무것도 바꾸지 않는다', opts, async () => {
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-src-'));
  fs.mkdirSync(path.join(root, 'wememo'));
  const db = new DatabaseSync(path.join(root, 'wememo', 'db.sqlite'));
  db.exec(`CREATE TABLE memo (memoId INTEGER PRIMARY KEY, title TEXT, body TEXT, color TEXT, alarm TEXT, created TEXT);
    INSERT INTO memo VALUES (1, '시험 메모', '<p><strong>굵게</strong> 보통</p><p>둘째 줄</p>', '#DEFFA5', NULL, '2026-12-29 13:46:39')`);
  db.close();
  await withApp([{ id: 'a' }], async ({ app, list, saved }) => {
    // 확인창을 대신 눌러 주고, 띄운 문구를 모은다
    const answer = (label) => app.evaluate(({ dialog }, want) => {
      global.shown = [];
      dialog.showMessageBox = async (_win, o) => {
        global.shown.push(`${o.message} ${o.detail ?? ''}`);
        return { response: Math.max(0, o.buttons.indexOf(want)) };
      };
    }, label);
    const shown = () => app.evaluate(() => global.shown);
    await answer('취소');
    await list().click('#import');
    await until(async () => (await shown()).length === 1, '확인창');
    assert.match((await shown())[0], /위메모 1개/);
    await wait(500);
    assert.equal(await list().locator('.card').count(), 1);

    await answer('가져오기');
    await list().click('#import');
    await until(async () => (await shown()).length === 2, '결과 안내');
    assert.match((await shown())[1], /1개를 가져왔습니다/);
    await until(async () => (await list().textContent('#list')).includes('시험 메모'), '목록 반영');
    await until(() => saved().length === 2, '저장');
    await list().click('.card:has-text("시험 메모") .main');
    const opened = () => app.windows().find((w) => w.url().includes(saved().find((n) => n.title === '시험 메모').id));
    await until(opened, '가져온 메모 열기');
    await until(async () => (await opened().locator('#body b').count()) === 1, '굵게 표시');
    if (process.env.SHOTS) {
      await list().screenshot({ path: path.join(process.env.SHOTS, 'import-list.png') });
      await opened().screenshot({ path: path.join(process.env.SHOTS, 'import-note.png') });
    }

    await answer('가져오기');
    await list().click('#import');
    await until(async () => (await shown()).length === 1, '새 메모 없음 안내');
    assert.match((await shown())[0], /새로 가져올 메모가 없습니다/);
  }, { APPDATA: root, LOCALAPPDATA: root });
  fs.rmSync(root, { recursive: true, force: true });
});

test('투명도: 막대로 조절하면 바로 보이고, 쓰는 동안은 선명하며, 메모마다 저장된다', opts, () =>
  withApp([{ id: 'a' }, { id: 'b' }], async ({ app, page, saved }) => {
    // 리눅스에는 창 투명도가 없으므로 창에 전달한 값을 확인한다
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('id=a'));
      global.testWin = win;
      win.isFocused = () => true;
      win.setOpacity = (v) => { global.opacity = v; };
    });
    const shown = (v) => until(() => app.evaluate((_e, x) => global.opacity === x, v), `투명도 ${v}`, 3000);
    const a = page('a');
    await a.click('#menuBtn');
    await a.fill('#opacity', '60');
    assert.equal(await a.textContent('#opacityText'), '60%');
    await shown(0.6);
    await a.keyboard.press('Escape');
    await shown(1);
    await app.evaluate(() => { global.testWin.emit('blur'); });
    await shown(0.6);
    await app.evaluate(() => { global.testWin.emit('focus'); });
    await shown(1);
    await until(() => saved().find((n) => n.id === 'a').opacity === 60, '저장');
    assert.equal(saved().find((n) => n.id === 'b').opacity, 100);
  }));

test('글씨체: 고르면 모든 메모의 글에 적용되고 글꼴 파일이 실제로 열린다', opts, () =>
  withApp([{ id: 'a', body: '가나다', bodyMarks: [[0, 1, 1]] }, { id: 'b', body: '라마바' }], async ({ app, page, data }) => {
    const [a, b] = [page('a'), page('b')];
    await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.setSize(300, 340); });
    const family = (p, sel) => p.evaluate((q) => getComputedStyle(document.querySelector(q)).fontFamily, sel);
    const system = await family(a, '#add');
    for (const [font, name] of [['pretendard', 'Memo Pretendard'], ['gowun-dodum', 'Memo Gowun Dodum'], ['gowun-batang', 'Memo Gowun Batang'], ['gaegu', 'Memo Gaegu']]) {
      await a.click('#menuBtn');
      await a.click('#fontBtn');
      await a.click(`#fonts [data-font=${font}]`);
      for (const p of [a, b]) {
        await until(async () => (await family(p, '#body')).includes(name), `${name} 적용`);
        assert.ok((await family(p, '#title')).includes(name));
        assert.equal(await family(p, '#add'), system, '버튼은 그대로');
      }
      await until(() => a.evaluate((n) => [...document.fonts].some((f) => f.family.includes(n) && f.status === 'loaded'), name), `${name} 파일`);
      assert.equal(await a.evaluate(() => [...document.fonts].some((f) => f.status === 'error')), false);
      if (process.env.SHOTS) { await a.click('#fontBtn'); await a.screenshot({ path: path.join(process.env.SHOTS, `font-${font}.png`) }); }
      await a.keyboard.press('Escape');
    }
    await until(() => JSON.parse(fs.readFileSync(path.join(data, 'notes.json'), 'utf8')).settings.font === 'gaegu', '설정 저장');
  }));

test('업데이트: 트레이에서 확인하고, 내려받는 동안 진행을 보여 준 뒤 설치한다', opts, () =>
  withApp([{ id: 'a' }], async ({ app, page, saved }) => {
    await app.evaluate(({ dialog }) => {
      const u = global.testUpdater;
      global.asked = [];
      dialog.showMessageBox = async (o) => { global.asked.push(o.message); return { response: 0 }; };
      u.checkForUpdates = async () => ({ isUpdateAvailable: global.fresh, updateInfo: { version: '9.9.9' }, cancellationToken: { cancel: () => global.stop(new Error('cancelled')) } });
      u.downloadUpdate = () => new Promise((done, stop) => { global.done = done; global.stop = stop; });
      u.quitAndInstall = () => { global.installed = true; };
    });
    const click = (fresh) => app.evaluate(({ Menu }, v) => {
      global.fresh = v;
      const build = Menu.buildFromTemplate;
      let template;
      Menu.buildFromTemplate = (t) => { template = t; return build(t); };
      global.testTray.popUpContextMenu = () => {};
      global.testTray.emit('right-click');
      Menu.buildFromTemplate = build;
      template.find((i) => i.label === '업데이트 확인').click();
    }, fresh);
    const progress = () => app.windows().find((w) => w.url().includes('update.html'));
    await click(false);
    await until(() => app.evaluate(() => /최신 버전입니다/.test(global.asked[0])), '최신 안내');
    // 취소하면 조용히 멈춘다
    await click(true);
    await until(() => progress(), '진행 창');
    await progress().evaluate(() => { setTimeout(() => document.querySelector('#cancel').click(), 50); });
    await until(() => !progress(), '취소하면 닫힘');
    await wait(200);
    assert.equal(await app.evaluate(() => !!global.installed), false);
    assert.equal(await app.evaluate(() => global.asked.length), 2);
    // 다시 받아 끝까지 진행. 받는 동안 고친 메모도 설치 전에 저장된다
    await click(true);
    await until(() => progress(), '진행 창');
    await until(async () => {
      await app.evaluate(() => { global.testUpdater.emit('download-progress', { percent: 45.6 }); });
      return (await progress().textContent('#percent')) === '45%';
    }, '진행률');
    assert.match(await progress().textContent('#text'), /9\.9\.9/);
    if (process.env.SHOTS) await progress().screenshot({ path: path.join(process.env.SHOTS, 'update.png') });
    await page('a').fill('#title', '받는 중에 고침');
    await app.evaluate(() => { global.done(); });
    await until(() => app.evaluate(() => global.installed), '설치');
    assert.equal(saved()[0].title, '받는 중에 고침');
    assert.equal(progress(), undefined);
  }));

test('저장 실패는 회복된 뒤 다시 실패하면 또 알린다', opts, () =>
  withApp([{ id: 'a' }], async ({ app, page, data, saved }) => {
    const block = path.join(data, 'notes.json.tmp');
    await app.evaluate(({ dialog }) => { global.told = 0; dialog.showMessageBox = async () => { global.told++; return { response: 0 }; }; });
    await wait(600);
    for (const n of [1, 2]) {
      fs.mkdirSync(block);
      await page('a').fill('#title', `수정 ${n}`);
      await until(() => app.evaluate((_e, v) => global.told === v, n), `${n}번째 안내`);
      fs.rmdirSync(block);
      await page('a').fill('#title', `회복 ${n}`);
      await until(() => saved()[0].title === `회복 ${n}`, '회복');
    }
  }));

test('완료 버튼은 할 일을 모두 체크했을 때만 보이고, ⋯ 메뉴에서는 언제나 완료할 수 있다', opts, () =>
  withApp([{ id: 'a', todos: [{ text: '하나', done: true }, { text: '둘', done: false }] }, { id: 'b', body: '자유 메모' }, { id: 'c', body: '끝난 메모', doneAt: 1 }], async ({ page, saved }) => {
    const shown = (id) => page(id).locator('#done').isVisible();
    assert.deepEqual([await shown('a'), await shown('b'), await shown('c')], [false, false, true]);
    const second = page('a').locator('.todo .check').nth(1);
    await second.check();
    assert.equal(await shown('a'), true);
    if (process.env.SHOTS) await page('a').screenshot({ path: path.join(process.env.SHOTS, 'done-ready.png') });
    await second.uncheck();
    assert.equal(await shown('a'), false);
    await second.check();
    await page('a').click('#add'); // 빈 할 일은 세지 않고, 내용을 적으면 다시 숨긴다
    assert.equal(await shown('a'), true);
    await page('a').keyboard.type('셋');
    assert.equal(await shown('a'), false);
    await page('b').click('#menuBtn');
    assert.deepEqual(await page('b').locator('#menu > .item').allTextContents(), ['메모 목록', '메모 완료', '메모 삭제']);
    if (process.env.SHOTS) await page('b').screenshot({ path: path.join(process.env.SHOTS, 'done-menu.png') });
    await page('b').evaluate(() => { setTimeout(() => document.querySelector('#doneItem').click(), 50); });
    await until(() => !page('b'), '완료하면 창이 닫힘');
    await until(() => saved().find((n) => n.id === 'b').doneAt, '완료 저장');
  }));

test('목록의 체크 칸으로 여러 메모를 골라 한꺼번에 삭제한다', opts, () =>
  withApp([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', doneAt: 1 }], async ({ app, page, list, saved }) => {
    const answer = (v) => app.evaluate(({ dialog }, response) => {
      dialog.showMessageBox = async (_w, o) => { global.asked = o.message; return { response }; };
    }, v);
    const l = list();
    const check = (name) => l.click(`.card:has-text("${name}") .check`);
    const button = l.locator('#trashSelected');
    const picked = () => l.locator('.card .check:checked').count();
    const gone = () => saved().filter((n) => n.deletedAt).map((n) => n.id).sort();
    assert.equal(await button.isVisible(), false);
    const top = await l.locator('#list').evaluate((e) => e.getBoundingClientRect().top);
    await check('a');
    await check('b');
    assert.deepEqual([await button.textContent(), await picked()], ['선택 삭제', 2]);
    assert.equal(await l.locator('#list').evaluate((e) => e.getBoundingClientRect().top), top, '목록이 밀리지 않는다');
    const [below, right] = await l.evaluate(() => {
      const [n, t] = ['#new', '#trashSelected'].map((q) => document.querySelector(q).getBoundingClientRect());
      return [t.top >= n.bottom, Math.abs(t.right - n.right) < 2];
    });
    assert.ok(below && right, '새 메모 버튼 바로 아래');
    if (process.env.SHOTS) await l.screenshot({ path: path.join(process.env.SHOTS, 'select-list.png') });
    // 가장 좁은 창에서도 넘치지 않는다
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('list.html')).setSize(320, 500));
    await until(() => l.evaluate(() => innerWidth <= 320), '좁은 창');
    if (process.env.SHOTS) await l.screenshot({ path: path.join(process.env.SHOTS, 'select-narrow.png') });
const fits = () => l.evaluate(() => { // 개수가 세 자리여도 새 메모 버튼의 오른쪽 끝을 넘지 않는다
      const buttons = [...document.querySelectorAll('nav button')];
      const before = buttons.map((b) => b.textContent);
      for (const b of buttons) b.textContent = b.textContent.replace(/\d+$/, '888');
      const ok = document.querySelector('#trashSelected').getBoundingClientRect().right <= document.querySelector('#new').getBoundingClientRect().right + 1;
      buttons.forEach((b, k) => { b.textContent = before[k]; });
      return ok;
    });
    assert.ok(await fits(), '좁은 창에서 넘침');
    const width = (w) => app.evaluate(({ BrowserWindow }, v) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('list.html')).setContentSize(v, 500), w); // 윈도우는 창 테두리만큼 안쪽이 좁다
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('list.html')).setMinimumSize(0, 0));
    for (const w of [300, 364, 380, 421]) {
      await width(w);
      await until(() => l.evaluate((v) => innerWidth === v, w), `폭 ${w}`);
      assert.ok(await fits(), `폭 ${w}에서 넘침`);
    }
    // 다른 창에서 고쳐 목록이 다시 그려져도 선택은 남는다
    await page('c').fill('#body', '새 내용');
    await until(async () => (await l.textContent('#list')).includes('새 내용'), '목록 갱신');
    assert.equal(await l.locator('.card .check:checked').count(), 2);
    // 검색으로 가려지거나 탭을 옮기면 선택에서 빠진다
    await l.fill('#search', 'a');
    assert.equal(await picked(), 1);
    await l.fill('#search', '');
    assert.equal(await picked(), 1, '가려졌던 메모는 선택이 풀린다');
    await l.click('[data-tab=done]');
    assert.equal(await button.isVisible(), false);
    await l.click('[data-tab=active]');
    await check('a');
    await check('b');
    await answer(1); // 취소
    await button.click();
    await until(() => app.evaluate(() => global.asked === '메모 2개를 삭제할까요?'), '확인 창');
    await wait(500);
    assert.deepEqual(gone(), []);
    assert.deepEqual([await button.textContent(), await picked()], ['선택 삭제', 2]);
    await answer(0);
    await button.click();
    await until(() => gone().join() === 'a,b', '함께 삭제');
    await until(async () => !page('a') && !page('b') && !(await button.isVisible()), '창과 버튼이 사라짐');
    await l.click('[data-tab=trash]');
    assert.equal(await l.locator('.card').count(), 2);
    assert.equal(await l.locator('.card .check').count(), 0);
  }));
