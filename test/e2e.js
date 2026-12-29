'use strict';
// 실제 앱을 띄워 주요 흐름을 확인한다. 실행: npm run test:e2e (playwright 필요)
const { _electron } = require('playwright');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-e2e-'));
const shots = process.env.SHOTS;
const launch = () => _electron.launch({
  colorScheme: null, // 테마를 고정하지 않고 앱의 실제 테마를 따른다
  executablePath: require('electron'),
  args: [root, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
  env: { ...process.env, MEMO_DATA_DIR: data },
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  for (let i = 0; i < ms / 100; i++) { if (await fn()) return; await wait(100); }
  throw new Error(`시간 초과: ${what}`);
}
const notesOf = (app) => app.windows().filter((w) => w.url().includes('note.html'));
const listOf = (app) => app.windows().find((w) => w.url().includes('list.html'));
// 누르면 창이 닫히는 버튼: 클릭 도중 창이 사라져 오류가 나지 않게 예약해서 누른다
const clickAndClose = (page, sel) => page.evaluate((q) => { setTimeout(() => document.querySelector(q).click(), 50); }, sel);
const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'notes.json'), 'utf8')).notes;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

const giveUp = setTimeout(() => { console.error('전체 시간 초과'); process.exit(1); }, 90000);
(async () => {
  let app = await launch();
  await until(() => notesOf(app).length === 1 && listOf(app), '첫 실행 창');
  let note = notesOf(app)[0];
  let list = listOf(app);
  const errors = [];
  for (const p of [note, list]) p.on('pageerror', (e) => errors.push(e.message));

  await note.fill('#title', '부가세 신고');
  await note.click('#add');
  await note.keyboard.type('매입자료 요청');
  await note.keyboard.press('Enter');
  await note.keyboard.type('신고서 검토');
  await note.keyboard.press('Enter');
  await app.evaluate(({ clipboard }) => clipboard.writeText('전자신고\r\n납부서 전달'));
  await note.keyboard.press('Control+V');
  await until(async () => (await note.locator('.todo').count()) === 4, '여러 줄 붙여넣기');
  await note.locator('.todo .check').first().check();
  await note.fill('#body', '거래처 담당자에게 먼저 전화');
  assert.equal(await note.textContent('#count'), '1/4');

  await note.click('#dueBtn');
  await note.click('#dueSave');
  assert.match(await note.textContent('#dueBtn'), /D-1/);
  await note.click('#menuBtn');
  await shot(note, 'menu');
  await note.click('[title="초록"]');
  await note.keyboard.press('Escape');
  await note.click('#pin');
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isAlwaysOnTop())), '항상 위');
  await shot(note, 'note');
  await until(async () => (await list.textContent('#list')).includes('부가세 신고'), '목록 반영');

  await list.click('#new');
  await until(() => notesOf(app).length === 2, '새 메모');
  const second = notesOf(app).find((w) => w !== note);
  await second.fill('#title', '<b>회의</b> 메모');
  await until(async () => (await list.textContent('#list')).includes('<b>회의</b>'), 'HTML은 글자로 표시');
  await shot(list, 'list');

  // 다크 테마: 켜진 창도 바로 바뀌고, 모든 색에서 글자가 읽히는 대비를 유지
  const theme = (t) => app.evaluate(({ nativeTheme }, v) => { nativeTheme.themeSource = v; }, t);
  // 흐린 글자·안내 문구까지, 7가지 색 모두에서 기준(4.5:1)에 못 미치는 글자를 찾는다
  const lowContrast = (page) => page.evaluate(() => {
    const rgba = (c) => { const v = c.match(/[\d.]+/g).map(Number); return [v[0], v[1], v[2], v[3] ?? 1]; };
    const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3]));
    const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const background = (e) => {
      const layers = [];
      for (let x = e; x; x = x.parentElement) layers.unshift(rgba(getComputedStyle(x).backgroundColor));
      return layers.reduce((b, f) => over(f, b), [255, 255, 255]);
    };
    const bad = [];
    const holders = [...document.querySelectorAll('[data-color]:not(.swatch)')];
    const before = holders.map((h) => h.dataset.color);
    for (const color of ['yellow', 'green', 'pink', 'purple', 'blue', 'gray', 'white']) {
      for (const h of holders) h.dataset.color = color;
      for (const e of document.querySelectorAll('body *')) {
        if (!e.checkVisibility() || e.matches('.swatch, .check')) continue;
        const input = e.matches('input, .rich.empty');
        if (!input && ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
        const bg = background(e);
        for (const pseudo of e.matches('.rich.empty') ? ['::before'] : input && e.placeholder ? [null, '::placeholder'] : [null]) {
          const fg = lum(over(rgba(getComputedStyle(e, pseudo).color), bg));
          const b = lum(bg);
          const ratio = (Math.max(fg, b) + 0.05) / (Math.min(fg, b) + 0.05);
          if (ratio < 4.5) bad.push(`${color} ${e.id || e.className || e.tagName}${pseudo || ''} ${ratio.toFixed(2)}`);
        }
      }
    }
    holders.forEach((h, i) => { h.dataset.color = before[i]; });
    return bad;
  });
  for (const t of ['light', 'dark']) {
    await theme(t);
    await until(() => note.evaluate((v) => matchMedia(`(prefers-color-scheme: ${v})`).matches, t), `${t} 테마`);
    await note.click('#menuBtn');
    assert.deepEqual(await lowContrast(note), [], `${t} 메모 글자 대비`);
    await note.keyboard.press('Escape');
    await note.click('#dueBtn');
    assert.deepEqual(await lowContrast(note), [], `${t} 마감 창 글자 대비`);
    await note.keyboard.press('Escape');
    assert.deepEqual(await lowContrast(list), [], `${t} 목록 글자 대비`);
  }
  await wait(300);
  await shot(note, 'dark-note');
  await shot(list, 'dark-list');
  await note.click('#menuBtn');
  await shot(note, 'dark-menu');
  await note.keyboard.press('Escape');
  await note.click('#dueBtn');
  await shot(note, 'dark-due');
  await note.keyboard.press('Escape');

  // 마감이 지나면 알림 처리
  await second.evaluate(() => { save({ due: Date.now() - 1000 }); });
  await until(() => saved().some((n) => n.title.includes('회의') && n.notified), '마감 알림', 20000);

  // 메모 전체 완료 → 창이 닫히고 완료 탭으로 이동
  await clickAndClose(second, '#doneItem');
  await until(() => notesOf(app).length === 1, '완료 후 창 닫힘');
  await list.click('[data-tab=done]');
  await until(async () => (await list.textContent('#list')).includes('회의'), '완료 탭');
  assert.deepEqual(await lowContrast(list), [], '완료 탭 글자 대비');
  await shot(list, 'dark-list-done');
  await list.click('.acts button:has-text("삭제")');
  await list.click('[data-tab=trash]');
  await until(async () => (await list.locator('.acts button', { hasText: '복원' }).count()) === 1, '휴지통');
  assert.deepEqual(await lowContrast(list), [], '휴지통 글자 대비');
  await list.click('.acts button:has-text("복원")');
  await until(async () => (await list.textContent('[data-tab=done]')) === '완료 1', '복원');

  // 이미지: 캡처 이미지를 붙여넣으면 메모 안에 맞춰지고, 창 크기를 바꾸면 따라 바뀐다
  const copyImage = (w, h) => app.evaluate(({ clipboard, nativeImage, ClipboardItem }, s) => {
    const px = Buffer.alloc(s.w * s.h * 4);
    for (let i = 0; i < px.length; i += 4) { px[i] = (i / 4 % s.w) * 255 / s.w; px[i + 1] = 150; px[i + 2] = Math.floor(i / 4 / s.w) * 255 / s.h; px[i + 3] = 255; }
    const png = nativeImage.createFromBitmap(px, { width: s.w, height: s.h }).toPNG();
    return clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  }, { w, h });
  const resizeNote = (w, h) => app.evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('note.html')).setSize(s.w, s.h);
  }, { w, h });
  const imageFits = () => note.evaluate(() => {
    const main = document.querySelector('main').getBoundingClientRect();
    return [...document.querySelectorAll('.image')].every((f) => {
      const r = f.getBoundingClientRect();
      return r.height > 20 && r.left >= main.left && r.right <= main.right;
    }) && document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth;
  });
  const boxOf = () => note.locator('.image').first().boundingBox();
  await copyImage(1600, 700);
  await note.click('#body');
  await note.keyboard.press('Control+V');
  await until(async () => (await note.locator('.image').count()) === 1 && (await imageFits()), '이미지 붙여넣기');
  await wait(200);
  await shot(note, 'image-default');
  const small = await boxOf();
  await resizeNote(560, 560);
  await until(async () => (await boxOf()).width > small.width + 200, '창을 키우면 이미지도 커짐');
  assert.ok(await imageFits());
  await wait(200);
  await shot(note, 'image-large');
  await copyImage(500, 1600); // 세로로 긴 이미지
  await note.keyboard.press('Control+V');
  await until(async () => (await note.locator('.image').count()) === 2 && (await imageFits()), '세로 이미지');
  await wait(200);
  await shot(note, 'image-two');
  assert.equal(fs.readdirSync(path.join(data, 'images')).length, 2);
  // 글자와 그림이 함께 복사된 경우(엑셀 등)는 글자로
  await app.evaluate(({ clipboard, nativeImage, ClipboardItem }) => {
    const png = nativeImage.createFromBitmap(Buffer.alloc(400, 255), { width: 10, height: 10 }).toPNG();
    return clipboard.write([new ClipboardItem({ 'text/plain': '합계', 'image/png': new Blob([png], { type: 'image/png' }) })]);
  });
  await note.click('#body');
  await note.keyboard.press('Control+V');
  await until(async () => (await note.textContent('#body')).includes('합계'), '글자 우선');
  assert.equal(await note.locator('.image').count(), 2);
  // 이미지가 아닌 파일은 거절하고 안내
  await note.setInputFiles('#file', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await until(() => note.locator('#toast').isVisible(), '형식 안내');
  assert.equal(await note.locator('.image').count(), 2);
  await list.click('[data-tab=active]');
  await until(async () => (await list.locator('.thumb').count()) === 1, '목록 미리보기');
  await shot(list, 'image-list');
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await note.locator('.image').nth(1).hover();
  await note.locator('.image .del').nth(1).click();
  await until(() => fs.readdirSync(path.join(data, 'images')).length === 1, '이미지 삭제');

  // 서식: 본문과 할 일에 적용되고, 줄바꿈·나누기·재실행 후에도 유지된다
  const model = () => note.evaluate(() => ({ body: note.body, marks: note.bodyMarks, todos: note.todos }));
  await note.fill('#body', '');
  await note.click('#body');
  await note.keyboard.type('기한 ');
  await note.click('[data-cmd=bold]');
  assert.equal(await note.getAttribute('[data-cmd=bold]', 'aria-pressed'), 'true');
  await note.keyboard.type('엄수');
  await note.keyboard.press('Control+B');
  await note.keyboard.press('Enter');
  await note.keyboard.press('Enter');
  await note.keyboard.type('둘째 줄');
  await note.keyboard.press('Shift+Home');
  await note.keyboard.press('Control+I');
  await note.click('[data-cmd=underline]');
  await until(async () => (await model()).marks.length === 2, '서식 적용');
  assert.deepEqual(await model().then((m) => [m.body, m.marks]), ['기한 엄수\n\n둘째 줄', [[3, 3, 1], [7, 4, 6]]]);
  await note.keyboard.press('End');
  await app.evaluate(({ clipboard }) => clipboard.writeText('\r\n<i>셋째</i>\r\n넷째'));
  await note.keyboard.press('Control+V');
  assert.equal((await model()).body, '기한 엄수\n\n둘째 줄\n<i>셋째</i>\n넷째');
  const todo = note.locator('.todo .rich').nth(1); // 신고서 검토
  await todo.click();
  await note.keyboard.press('End');
  await note.keyboard.press('Shift+Home');
  await note.keyboard.press('Control+B');
  await note.keyboard.press('Home');
  for (let i = 0; i < 3; i++) await note.keyboard.press('ArrowRight');
  await note.keyboard.press('Enter');
  const split = (await model()).todos.slice(1, 3);
  assert.deepEqual(split, [{ text: '신고서', done: false, marks: [[0, 3, 1]] }, { text: ' 검토', done: false, marks: [[0, 3, 1]] }]);
  await note.evaluate(() => { document.querySelector('main').scrollTop = 0; });
  await shot(note, 'image-format');
  await shot(list, 'image-format-list');
  const before = await model();

  // 새 메모 색상 순환 (첫 메모 노랑, 두 번째 초록 다음)
  for (const color of ['pink', 'purple', 'blue', 'gray', 'white', 'yellow', 'green']) {
    const old = new Set(app.windows());
    await list.click('#new');
    await until(() => notesOf(app).some((w) => !old.has(w)), '새 메모 창');
    const fresh = notesOf(app).find((w) => !old.has(w));
    await until(async () => (await fresh.getAttribute('body', 'data-color')) === color, `새 메모 색상 ${color}`);
    await clickAndClose(fresh, '#close');
    await until(() => notesOf(app).length === 1, '빈 메모 닫기');
  }

  // 모니터 구성별 위치: 두 번째 모니터에 놓고, 뽑았다가 다시 연결하면 제자리로
  const setDisplays = (n) => app.evaluate(({ screen }, count) => {
    global.realDisplays ??= screen.getAllDisplays();
    const one = global.realDisplays[0];
    const two = { ...one, id: 999, bounds: { ...one.bounds, x: one.bounds.width }, workArea: { ...one.workArea, x: one.bounds.width + one.workArea.x } };
    screen.getAllDisplays = () => (count === 2 ? [one, two] : [one]);
    screen.emit(count === 2 ? 'display-added' : 'display-removed');
    return one.bounds.width;
  }, n);
  const move = (x, y) => app.evaluate(({ BrowserWindow }, p) => {
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('note.html')).setPosition(p.x, p.y);
  }, { x, y });
  const position = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('note.html')).getPosition());
  const near = (p, x, y) => Math.abs(p[0] - x) <= 2 && Math.abs(p[1] - y) <= 2;
  const width = await setDisplays(2);
  await wait(1300);
  await move(width + 120, 90);
  await wait(1000);
  await setDisplays(1);
  await move(30, 30); // 모니터가 빠질 때 윈도우가 창을 옮기는 상황
  await wait(1300);
  assert.ok((await position())[0] < width, '모니터가 하나면 보이는 화면으로');
  await move(200, 150);
  await resizeNote(420, 460);
  await wait(1000);
  await setDisplays(2);
  await until(async () => near(await position(), width + 120, 90), '두 번째 모니터 위치 복귀');
  await setDisplays(1);
  await until(async () => near(await position(), 200, 150), '모니터 하나일 때 위치 복귀');

  // 종료 후 다시 켜면 열려 있던 메모가 그대로 복원
  await app.close();
  app = await launch();
  await until(() => notesOf(app).length === 1 && listOf(app), '재실행 복원');
  note = notesOf(app)[0];
  await until(async () => (await note.inputValue('#title')) === '부가세 신고', '내용 복원');
  assert.ok(near(await position(), 200, 150), '재실행 후 위치 복원');
  const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('note.html')).getSize());
  assert.ok(near(size, 420, 460), `재실행 후 크기 복원 (${size})`);
  await until(() => note.evaluate(() => document.querySelector('.image img')?.naturalWidth > 0), '재실행 후 이미지 복원');
  const after = await model();
  assert.deepEqual([after.body, after.marks, after.todos.length], [before.body, before.marks, before.todos.length]);
  assert.deepEqual(after.todos[1], before.todos[1]);
  assert.equal((await note.locator("#body b").textContent()).trim(), "엄수");
  assert.equal(await note.locator('.todo.done').count(), 1);
  assert.equal(await note.getAttribute('body', 'data-color'), 'green');

  await clickAndClose(note, '#close');
  await until(() => notesOf(app).length === 0, '닫기');
  await listOf(app).click('.card .main');
  await until(() => notesOf(app).length === 1, '목록에서 다시 열기');
  await app.close();
  assert.deepEqual(errors, []);
  fs.rmSync(data, { recursive: true, force: true });
  clearTimeout(giveUp);
  console.log('E2E 통과');
})().catch((e) => { console.error(e); if (Array.isArray(e.actual)) console.error(e.actual.join('\n')); process.exit(1); });
