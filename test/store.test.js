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
