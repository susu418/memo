'use strict';
// 메모 데이터 저장소. Electron에 의존하지 않아 단독으로 테스트할 수 있다.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { cleanPlaces } = require('./placement');
const { Images, isImageName } = require('./images');

const COLORS = ['yellow', 'green', 'pink', 'purple', 'blue', 'gray', 'white'];
const TRASH_DAYS = 30;
const DAY = 86400000;
const DEFAULT_SETTINGS = { fontSize: 14, lastColor: 'yellow' };

const isTime = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const cleanTodos = (v) =>
  v.filter((t) => t && typeof t.text === 'string').map((t) => ({ text: t.text, done: t.done === true }));

// 화면에서 바꿀 수 있는 항목과 검사 규칙
const EDITABLE = {
  title: (v) => typeof v === 'string',
  body: (v) => typeof v === 'string',
  color: (v) => COLORS.includes(v),
  pinned: (v) => typeof v === 'boolean',
  due: isTime,
  todos: Array.isArray,
};

function normalize(raw) {
  const n = {
    id: typeof raw.id === 'string' ? raw.id : randomUUID(),
    title: '', body: '', todos: [], color: 'yellow', pinned: false,
    due: null, notified: raw.notified === true,
    doneAt: isTime(raw.doneAt) ? raw.doneAt : null,
    deletedAt: isTime(raw.deletedAt) ? raw.deletedAt : null,
    open: raw.open === true,
    bounds: raw.bounds && typeof raw.bounds === 'object' ? raw.bounds : null,
    places: cleanPlaces(raw.places),
    images: Array.isArray(raw.images) ? raw.images.filter(isImageName) : [],
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now(),
  };
  for (const [k, ok] of Object.entries(EDITABLE)) if (k in raw && ok(raw[k])) n[k] = raw[k];
  n.todos = cleanTodos(n.todos);
  return n;
}

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'notes.json');
    this.backup = path.join(dir, 'notes.backup.json');
    fs.mkdirSync(dir, { recursive: true });
    this.images = new Images(dir);
    this.notes = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.timer = null;
    this.onError = null;
    this.load();
  }

  load() {
    for (const f of [this.file, this.backup]) {
      if (!fs.existsSync(f)) continue;
      let text;
      try {
        text = fs.readFileSync(f, 'utf8');
        const data = JSON.parse(text);
        if (!data || !Array.isArray(data.notes)) throw new Error('형식 오류');
        this.notes = data.notes.filter((n) => n && typeof n === 'object').map(normalize);
        this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
        return;
      } catch (e) {
        if (text === undefined) throw e; // 읽기 자체가 실패하면 빈 데이터로 덮어쓰지 않도록 중단
        // 손상된 파일은 지우지 않고 따로 보관한다
        fs.renameSync(f, `${f}.damaged-${Date.now()}`);
      }
    }
  }

  save() {
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify({ version: 1, settings: this.settings, notes: this.notes }, null, 1));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.backup);
      fs.renameSync(tmp, this.file);
      return true;
    } catch (e) {
      if (this.onError) this.onError(e);
      return false;
    }
  }

  get(id) { return this.notes.find((n) => n.id === id); }

  create(props = {}) {
    const n = normalize({ color: this.settings.lastColor, ...props });
    this.notes.push(n);
    this.save();
    return n;
  }

  update(id, patch) {
    const n = this.get(id);
    if (!n || !patch) return null;
    for (const [k, ok] of Object.entries(EDITABLE)) {
      if (!(k in patch) || !ok(patch[k])) continue;
      if (k === 'due' && patch.due !== n.due) n.notified = false;
      n[k] = k === 'todos' ? cleanTodos(patch.todos) : patch[k];
      if (k === 'color') this.settings.lastColor = patch.color;
    }
    n.updatedAt = Date.now();
    this.save();
    return n;
  }

  // 화면 위치, 열림 여부처럼 수정 시각을 바꾸지 않는 값
  setMeta(id, meta) {
    const n = this.get(id);
    if (n) { Object.assign(n, meta); this.save(); }
  }

  setDone(id, done) { this.setMeta(id, { doneAt: done ? Date.now() : null }); }
  trash(id) { this.setMeta(id, { deletedAt: Date.now(), open: false }); }
  restore(id) { this.setMeta(id, { deletedAt: null }); }
  remove(id) { this.discard((n) => n.id === id); }
  emptyTrash() { this.discard((n) => n.deletedAt); }

  // 메모를 완전히 지우고 딸린 이미지 파일도 지운다
  discard(match) {
    const gone = this.notes.filter(match);
    if (!gone.length) return;
    this.notes = this.notes.filter((n) => !gone.includes(n));
    this.save();
    this.images.remove(gone.flatMap((n) => n.images));
  }

  addImage(id, bytes) {
    const n = this.get(id);
    if (!n) throw new Error('메모를 찾을 수 없습니다.');
    const name = this.images.add(bytes);
    n.images.push(name);
    n.updatedAt = Date.now();
    this.save();
    return name;
  }

  removeImage(id, name) {
    const n = this.get(id);
    if (!n || !n.images.includes(name)) return;
    n.images = n.images.filter((x) => x !== name);
    n.updatedAt = Date.now();
    this.save();
    this.images.remove([name]);
  }

  purgeOld(now = Date.now()) {
    this.discard((n) => n.deletedAt && now - n.deletedAt >= TRASH_DAYS * DAY);
  }

  isEmpty(n) {
    return !n.title.trim() && !n.body.trim() && !n.todos.some((t) => t.text.trim()) && !n.due && !n.images.length;
  }

  // 알림을 울려야 할 메모를 꺼내고 울림 처리한다
  takeDue(now = Date.now()) {
    const due = this.notes.filter((n) => n.due && n.due <= now && !n.notified && !n.doneAt && !n.deletedAt);
    for (const n of due) n.notified = true;
    if (due.length) this.save();
    return due;
  }
}

module.exports = { Store, COLORS, TRASH_DAYS };
