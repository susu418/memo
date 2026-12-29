'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'memo-'));

test('저장 후 다시 불러온다', () => {
  const d = dir();
  const s = new Store(d);
  const n = s.create();
  s.update(n.id, { title: '부가세', todos: [{ text: '자료 수집', done: true }], color: 'blue' });
  s.flush();
  const r = new Store(d).get(n.id);
  assert.equal(r.title, '부가세');
  assert.deepEqual(r.todos, [{ text: '자료 수집', done: true }]);
  assert.equal(r.color, 'blue');
});

test('파일이 손상되면 백업에서 복구하고 손상 파일은 보관한다', () => {
  const d = dir();
  const s = new Store(d);
  s.create({ title: '보존' });
  s.flush();
  s.flush();
  fs.writeFileSync(path.join(d, 'notes.json'), '{깨짐');
  assert.equal(new Store(d).notes[0].title, '보존');
  assert.ok(fs.readdirSync(d).some((f) => f.includes('damaged')));
});

test('마감 알림은 한 번만, 마감을 바꾸면 다시 울린다', () => {
  const s = new Store(dir());
  const n = s.create({ due: 1000 });
  s.create({ due: 1000, doneAt: 1 });
  s.create({ due: 1000, deletedAt: 1 });
  assert.equal(s.takeDue(999).length, 0);
  assert.deepEqual(s.takeDue(1000).map((x) => x.id), [n.id]);
  assert.equal(s.takeDue(2000).length, 0);
  s.update(n.id, { due: 3000 });
  assert.equal(s.takeDue(3000).length, 1);
  s.flush();
});

test('휴지통은 30일 뒤에만 비운다', () => {
  const s = new Store(dir());
  const n = s.create({ title: 'x' });
  s.trash(n.id);
  s.purgeOld(Date.now() + 29 * 86400000);
  assert.equal(s.notes.length, 1);
  s.purgeOld(Date.now() + 31 * 86400000);
  assert.equal(s.notes.length, 0);
  s.flush();
});

test('잘못된 값과 허용되지 않은 항목은 무시한다', () => {
  const s = new Store(dir());
  const n = s.create({ title: 'a' });
  s.update(n.id, { title: 3, color: 'nope', due: NaN, id: 'hack' });
  assert.equal(n.title, 'a');
  assert.equal(n.color, 'yellow');
  assert.equal(n.due, null);
  assert.notEqual(n.id, 'hack');
  s.flush();
});

test('모니터 구성마다 위치를 따로 기억하고 저장 후에도 유지한다', () => {
  const { layoutKey, findPlace, withPlace } = require('../src/placement');
  const mon = (x) => ({ bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 });
  const dual = [mon(0), mon(1920)];
  const right = { x: 2500, y: 100, width: 300, height: 340 };
  const left = { x: 50, y: 60, width: 300, height: 340 };
  const d = dir();
  const s = new Store(d);
  const n = s.create({ title: 'a' });
  s.setMeta(n.id, { bounds: right, places: withPlace(n.places, layoutKey(dual), right) });
  assert.equal(findPlace(n, [mon(0)]), null); // 화면 밖이면 쓰지 않는다
  s.setMeta(n.id, { bounds: left, places: withPlace(n.places, layoutKey([mon(0)]), left) });
  s.flush();
  const r = new Store(d).get(n.id);
  assert.deepEqual(findPlace(r, [...dual].reverse()), right);
  assert.deepEqual(findPlace(r, [mon(0)]), left);
});

test('이미지는 파일로 저장하고, 메모를 완전히 지울 때 함께 지운다', () => {
  const d = dir();
  const s = new Store(d);
  const n = s.create();
  const png = Buffer.from('89504e470d0a1a0a00', 'hex');
  const name = s.addImage(n.id, png);
  assert.equal(s.isEmpty(n), false);
  assert.throws(() => s.addImage(n.id, Buffer.from('<svg>')), /지원하지 않는/);
  assert.equal(s.images.path('../notes.json'), null);
  s.trash(n.id);
  s.flush();
  const r = new Store(d);
  assert.deepEqual(r.get(n.id).images, [name]);
  assert.deepEqual(r.images.read(name).data, png); // 휴지통에 있는 동안은 유지
  r.emptyTrash();
  assert.equal(r.images.read(name), null);
  r.flush();
});

test('새 메모 색은 순서대로 돌고, 색을 직접 바꿔도 순서는 유지된다', () => {
  const d = dir();
  const s = new Store(d);
  const first = s.create();
  s.update(first.id, { color: 'gray' });
  assert.equal(s.create().color, 'green');
  s.flush();
  const r = new Store(d);
  const colors = Array.from({ length: 7 }, () => r.create().color);
  assert.deepEqual(colors, ['pink', 'purple', 'blue', 'gray', 'white', 'yellow', 'green']);
  r.flush();
});

test('진행 중인 메모가 하나도 없으면 새 메모는 노랑부터 시작한다', () => {
  const s = new Store(dir());
  const [a, b] = [s.create(), s.create()];
  s.setDone(a.id, true);
  assert.equal(s.create().color, 'pink'); // 진행 중인 메모가 남아 있으면 순서대로
  for (const n of s.notes) s.setDone(n.id, true);
  s.trash(b.id);
  assert.deepEqual([s.create().color, s.create().color], ['yellow', 'green']);
  s.flush();
});

test('서식 구간은 저장되고, 잘못된 구간은 버린다', () => {
  const s = new Store(dir());
  const n = s.create();
  s.update(n.id, { body: '가나다라', bodyMarks: [[0, 2, 1], [1, 2, 2], [2, 2, 7], [4, 1, 1], ['x', 1, 1]] });
  assert.deepEqual(n.bodyMarks, [[0, 2, 1], [2, 2, 7]]);
  s.update(n.id, { bodyMarks: [[0, 1, 8], [1, 1, 15], [2, 1, 16]] }); // 취소선 8, 네 가지 모두 15
  assert.deepEqual(n.bodyMarks, [[0, 1, 8], [1, 1, 15]]);
  s.update(n.id, { todos: [{ text: '가', done: false, marks: [[0, 1, 4]] }, { text: '나', done: true, marks: [[0, 9, 4]] }] });
  assert.deepEqual(n.todos, [{ text: '가', done: false, marks: [[0, 1, 4]] }, { text: '나', done: true }]);
  s.flush();
});

test('투명도는 40~100% 정수만 저장하고, 예전 메모는 100%로 읽는다', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'notes.json'), JSON.stringify({ notes: [{ id: 'old', title: '예전' }] }));
  const s = new Store(d);
  assert.equal(s.get('old').opacity, 100);
  for (const bad of [0, 39, 101, 55.5, '60', null]) s.update('old', { opacity: bad });
  assert.equal(s.get('old').opacity, 100);
  s.update('old', { opacity: 60 });
  s.flush();
  assert.equal(new Store(d).get('old').opacity, 60);
});

test('색·고정·투명도만 바꾸면 수정 시각은 그대로다', () => {
  const s = new Store(dir());
  const n = s.create({ updatedAt: 1000 });
  s.update(n.id, { color: 'blue', pinned: true, opacity: 70 });
  assert.equal(n.updatedAt, 1000);
  s.update(n.id, { title: '수정' });
  assert.ok(n.updatedAt > 1000);
});

test('잘못된 설정은 버리고 기본값을 쓴다', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'notes.json'), JSON.stringify({ notes: [], settings: { fontSize: 'big', font: 'none', lastColor: 'pink' } }));
  const s = new Store(d);
  assert.deepEqual(s.settings, { fontSize: 14, font: 'malgun', lastColor: 'pink', skipUpdate: '' });
  s.setSettings({ font: 'gaegu', fontSize: 25 });
  s.flush();
  assert.deepEqual(new Store(d).settings, { fontSize: 14, font: 'gaegu', lastColor: 'pink', skipUpdate: '' });
});

test('손상된 파일을 보관하면 어디에 두었는지 알려 준다', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'notes.json'), '{깨짐');
  const [kept] = new Store(d).damaged;
  assert.equal(fs.readFileSync(kept, 'utf8'), '{깨짐');
  assert.deepEqual(new Store(dir()).damaged, []);
});
