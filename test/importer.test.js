'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Store } = require('../src/store');
const { parseHtml, parseSticky, nearestColor, findSources, readSource } = require('../src/importer');

const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'memo-'));
const guid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const line = (n, s) => `\\id=${guid(n)} ${s}`;
const ticks = (ms) => BigInt(ms) * 10000n + 621355968000000000n;

// 실제 위메모 1.x의 표 구조
function makeWememo(root, rows) {
  fs.mkdirSync(path.join(root, 'wememo'), { recursive: true });
  const db = new DatabaseSync(path.join(root, 'wememo', 'db.sqlite'));
  db.exec(`CREATE TABLE memo (memoId INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, body TEXT, color TEXT DEFAULT '#FFFA8E',
    opacity INTEGER, fontsize INTEGER, alarm TEXT, show INTEGER, posX INTEGER, posY INTEGER, width INTEGER, height INTEGER,
    skin INTEGER, created TEXT, pin TEXT, top INTEGER, randomKey INTEGER);
    CREATE TABLE setting (name TEXT PRIMARY KEY, value TEXT)`);
  const add = db.prepare('INSERT INTO memo (title, body, color, alarm, created) VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) add.run(r.title ?? '', r.body ?? '', r.color ?? '#FFFA8E', r.alarm ?? null, r.created ?? '2026-12-29 13:46:39');
  db.close();
}

function makeSticky(root, notes, media = []) {
  const dir = path.join(root, 'Packages', 'Microsoft.MicrosoftStickyNotes_8wekyb3d8bbwe', 'LocalState');
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'plum.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE Note (Text TEXT, IsAlwaysOnTop INTEGER, Theme TEXT, Id TEXT PRIMARY KEY, CreatedAt INTEGER, UpdatedAt INTEGER, DeletedAt INTEGER);
    CREATE TABLE Media (LocalFileRelativePath TEXT, Id TEXT, ParentId TEXT, CreatedAt INTEGER, DeletedAt INTEGER)`);
  const add = db.prepare('INSERT INTO Note VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const n of notes) add.run(n.text, n.top ?? 0, n.theme ?? 'Yellow', n.id, ticks(n.created ?? 1000), ticks(n.updated ?? 2000), n.deleted ?? null);
  const pic = db.prepare('INSERT INTO Media VALUES (?, ?, ?, ?, NULL)');
  media.forEach((m, i) => pic.run(m.file, `m${i}`, m.note, ticks(i)));
  return { db, dir }; // 닫지 않으면 내용이 -wal에만 남는다
}

const source = (env, name) => findSources(env).find((s) => s.name === name);

test('HTML: 굵게·기울임·밑줄·취소선을 서식 구간으로 바꾼다', () => {
  const r = parseHtml('<strong><u>가나</u></strong> <em>다</em><s>라</s><span style="font-weight: 700">마</span>');
  assert.equal(r.text, '가나 다라마');
  assert.deepEqual(r.marks, [[0, 2, 5], [3, 1, 2], [4, 1, 8], [5, 1, 1]]);
});

test('HTML: 문단과 줄바꿈이 화면에서 보이던 줄 그대로 남는다', () => {
  assert.equal(parseHtml('<p>가</p><p><br></p><p>나</p>').text, '가\n\n나');
  assert.equal(parseHtml('<p>가</p><p></p><p>나</p>').text, '가\n\n나');
  assert.equal(parseHtml('가<br><br>나<br>').text, '가\n\n나');
  assert.equal(parseHtml('가<div>나</div>다').text, '가\n나\n다');
  assert.equal(parseHtml('<ul>\n<li>가</li>\n<li><p>나</p></li></ul>').text, '• 가\n• 나');
  assert.equal(parseHtml('가\n나').text, '가\n나');
});

test('HTML: 특수문자를 되돌리고, 태그가 아닌 글자는 지우지 않는다', () => {
  assert.equal(parseHtml('&lt;b&gt; &amp;lt; A&nbsp;B &#44032; 1 < 2').text, '<b> &lt; A B 가 1 < 2');
  assert.equal(parseHtml('가<script>x()</script><!-- y -->나').text, '가나');
});

test('HTML: 체크박스는 ☐ ☑ 글자로, 이미지는 따로 꺼낸다', () => {
  const r = parseHtml(`<input type="checkbox" checked>가<br><input type="checkbox">나<img src="data:image/png;base64,${PNG.toString('base64')}"><img src="https://x/y.png">`);
  assert.equal(r.text, '☑ 가\n☐ 나');
  assert.deepEqual(r.images, [PNG]);
  assert.equal(r.lostImages, 1);
});

// 실제 위메모가 저장하는 체크리스트 모양
const task = (done, html) => `<li data-checked="${done}" data-type="taskItem"><label><input type="checkbox"${done ? ' checked="checked"' : ''}><span></span></label><div>${html}</div></li>`;

test('위메모 체크리스트는 할 일로, 나머지 글은 본문으로 나눈다', () => {
  const r = parseHtml(`<p>앞</p><ul data-type="taskList">${task(false, '<p><strong>가</strong> 나</p>')}${task(true, '<p>다</p><p><u>라</u></p>')}${task(false, '<p></p>')}</ul><p>뒤</p>`);
  assert.equal(r.text, '앞\n뒤');
  assert.deepEqual(r.todos, [{ text: '가 나', done: false, marks: [[0, 1, 1]] }, { text: '다 라', done: true, marks: [[2, 1, 4]] }]);
  assert.deepEqual(parseHtml('<p>가</p>').todos, []);
});

test('위메모 체크리스트: 하위 항목도 따로 할 일이 되고 상위 항목의 글과 섞이지 않는다', () => {
  const r = parseHtml(`<ul data-type="taskList">${task(true, `<p>상위</p><ul data-type="taskList">${task(false, '<p>하위</p>')}</ul>`)}</ul>`);
  assert.equal(r.text, '');
  assert.deepEqual(r.todos.map((t) => [t.text, t.done]), [['상위', true], ['하위', false]]);
});

test('위메모 숫자 목록은 번호를 붙인다', () => {
  assert.equal(parseHtml('<ol class="ordered-list"><li><p>가</p><ul><li><p>안</p></li></ul></li><li><p>나</p></li></ol><ol start="5"><li>다</li></ol>').text, '1. 가\n• 안\n2. 나\n5. 다');
});

test('스티키 메모: 서식 기호를 구간으로 바꾸고 문단 표시는 없앤다', () => {
  const r = parseSticky([line(1, '\\b 굵게\\b0  보통'), line(2, '\\i 기\\ul 울\\i0\\ul0  \\strike 취\\strike0'), line(3, ''), `\\id=${guid(4)}\\l 목록\\l0 `].join('\n'));
  assert.equal(r.text, '굵게 보통\n기울 취\n\n• 목록');
  assert.deepEqual(r.marks, [[0, 2, 1], [6, 1, 2], [7, 1, 6], [9, 1, 8]]);
});

test('스티키 메모: 닫지 않은 서식은 다음 줄로 번지지 않고, 역슬래시와 모르는 기호는 남긴다', () => {
  const r = parseSticky(`${line(1, '\\b 가')}\r\n${line(2, 'C:\\\\temp \\zzz')}`);
  assert.equal(r.text, '가\nC:\\temp \\zzz');
  assert.deepEqual(r.marks, [[0, 1, 1]]);
});

test('색상 코드는 가장 가까운 앱 색으로 바꾼다', () => {
  assert.equal(nearestColor('#FFFA8E'), 'yellow');
  assert.equal(nearestColor('#DEFFA5'), 'green');
  assert.equal(nearestColor('#FFC1DA'), 'pink');
  assert.equal(nearestColor('#D9C2FF'), 'purple');
  assert.equal(nearestColor('#B0DBF8'), 'blue');
  assert.equal(nearestColor('#D3D3D3'), 'gray');
  assert.equal(nearestColor('#FFFFFF'), 'white');
  assert.equal(nearestColor(null), 'yellow');
});

test('설치되지 않은 프로그램은 목록에 나오지 않는다', () => {
  assert.deepEqual(findSources({}), []);
  assert.deepEqual(findSources({ APPDATA: temp(), LOCALAPPDATA: temp() }), []);
});

test('위메모를 읽어 가져온다', () => {
  const root = temp();
  makeWememo(root, [{ title: '회의', body: '<p><strong>가</strong></p>', color: '#DEFFA5' }, { title: '', body: '<p><br></p>' }]);
  const s = new Store(temp());
  const r = s.importNotes(readSource(source({ APPDATA: root }, '위메모')));
  assert.equal(r.added, 1); // 빈 메모는 건너뛴다
  const [n] = s.notes;
  assert.deepEqual([n.title, n.body, n.bodyMarks, n.color, n.open], ['회의', '가', [[0, 1, 1]], 'green', false]);
  assert.equal(n.createdAt, new Date(2026, 11, 29, 13, 46, 39).getTime());
  assert.equal(n.updatedAt, n.createdAt);
  s.flush();
});

test('체크리스트만 있는 위메모도 할 일로 가져온다', () => {
  const root = temp();
  makeWememo(root, [{ body: `<ul data-type="taskList">${task(true, '<p>가</p>')}</ul>` }]);
  const s = new Store(temp());
  assert.equal(s.importNotes(readSource(source({ APPDATA: root }, '위메모'))).added, 1);
  assert.deepEqual(s.notes[0].todos, [{ text: '가', done: true }]);
  s.flush();
});

test('위메모 알림: 지난 알림은 울리지 않고, 형식을 모르면 개수를 알려 준다', () => {
  const root = temp();
  makeWememo(root, [{ title: '지남', alarm: '2020-01-02 09:00:00' }, { title: '예정', alarm: '2099-01-02 09:00' }, { title: '모름', alarm: '매주 월' }]);
  const s = new Store(temp());
  const r = s.importNotes(readSource(source({ APPDATA: root }, '위메모')));
  assert.equal(r.lostAlarms, 1);
  assert.deepEqual(s.takeDue(), []);
  assert.deepEqual(s.notes.map((n) => n.due), [new Date(2020, 0, 2, 9).getTime(), new Date(2099, 0, 2, 9).getTime(), null]);
  assert.equal(s.takeDue(new Date(2099, 0, 3).getTime()).length, 1);
  s.flush();
});

test('스티키 메모를 읽어 가져온다: 실행 중이라 -wal에만 있는 내용, 이미지, 날짜까지', () => {
  const root = temp();
  const { db, dir } = makeSticky(root, [
    { id: 'a', text: line(1, '가'), theme: 'Charcoal', top: 1, created: 1600000000000, updated: 1700000000000 },
    { id: 'b', text: line(1, '지운 메모'), deleted: 1 },
    { id: 'c', text: '' },
  ], [{ note: 'a', file: 'one.png' }, { note: 'a', file: 'media\\two.png' }, { note: 'a', file: '..\\plum.sqlite' }, { note: 'c', file: 'one.png' }]);
  for (const f of ['one.png', 'two.png']) fs.writeFileSync(path.join(dir, 'media', f), PNG);
  const s = new Store(temp());
  const r = s.importNotes(readSource(source({ LOCALAPPDATA: root }, '스티키 메모')));
  db.close();
  assert.deepEqual([r.added, r.lostImages], [2, 1]);
  const [a, c] = s.notes;
  assert.deepEqual([a.body, a.color, a.pinned, a.createdAt, a.updatedAt], ['가', 'gray', true, 1600000000000, 1700000000000]);
  assert.deepEqual(a.images.map((n) => s.images.read(n).data), [PNG, PNG]);
  assert.equal(c.images.length, 1); // 이미지만 있는 메모
  s.flush();
});

test('다시 가져와도 겹치지 않고, 새 메모만 더한다', () => {
  const d = temp();
  const root = temp();
  makeWememo(root, [{ title: '하나' }]);
  const s = new Store(d);
  s.importNotes(readSource(source({ APPDATA: root }, '위메모')));
  s.trash(s.notes[0].id); // 휴지통에 있어도 다시 가져오지 않는다
  s.flush();
  const db = new DatabaseSync(path.join(root, 'wememo', 'db.sqlite'));
  db.exec("INSERT INTO memo (title, body, created) VALUES ('둘', '', '2026-12-30 01:02:03')");
  db.close();
  const again = new Store(d);
  const r = again.importNotes(readSource(source({ APPDATA: root }, '위메모')));
  assert.deepEqual([r.added, again.notes.length], [1, 2]);
  again.flush();
});

test('원본은 바뀌지 않고 임시 복사본은 남지 않는다', () => {
  const root = temp();
  makeWememo(root, [{ title: '하나' }]);
  const file = path.join(root, 'wememo', 'db.sqlite');
  const before = fs.readFileSync(file);
  const leftovers = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('memo-import-'));
  readSource(source({ APPDATA: root }, '위메모'));
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['db.sqlite']);
  fs.writeFileSync(file, '깨진 파일입니다'.repeat(100));
  assert.throws(() => readSource(source({ APPDATA: root }, '위메모')));
  assert.deepEqual(leftovers(), []);
});
