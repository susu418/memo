'use strict';
// 위메모와 윈도우 스티키 메모의 저장 파일을 읽어 이 앱의 메모 모양으로 바꾼다.
// 원본은 열지 않고 임시 폴더에 복사해 복사본만 읽는다. Electron에 의존하지 않아 단독으로 테스트할 수 있다.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BOLD = 1, ITALIC = 2, UNDERLINE = 4, STRIKE = 8;
const BULLET = '• ';

// 글자와 서식 구간을 차례로 쌓는다
class Rich {
  text = '';
  marks = [];
  add(s, flags = 0) {
    const last = this.marks.at(-1);
    if (flags && s) {
      if (last && last[2] === flags && last[0] + last[1] === this.text.length) last[1] += s.length;
      else this.marks.push([this.text.length, s.length, flags]);
    }
    this.text += s;
  }
  // 끝의 빈 줄과 공백을 잘라 낸다
  done() {
    const text = this.text.trimEnd();
    const marks = this.marks.map(([s, n, f]) => [s, Math.min(n, text.length - s), f]).filter((m) => m[1] > 0);
    return { text, marks };
  }
}

// ── 위메모 본문(HTML) ──
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const BLOCK = /^(p|div|li|ul|ol|h[1-6]|blockquote|pre|table|tr)$/;
const VOID = /^(br|img|input|hr|wbr|col|meta|link)$/;
const FLAGS = { b: BOLD, strong: BOLD, i: ITALIC, em: ITALIC, u: UNDERLINE, s: STRIKE, strike: STRIKE, del: STRIKE };
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (all, dec, hex, name) => {
  if (name) return ENTITY[name.toLowerCase()] ?? all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
}).replace(/\u00a0/g, ' ');

const attr = (attrs, name) => {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return m ? decode(m[1] ?? m[2] ?? m[3]) : '';
};

function styleFlags(style, flags) {
  const weight = style.match(/font-weight\s*:\s*(\w+)/i)?.[1];
  const slant = style.match(/font-style\s*:\s*(\w+)/i)?.[1];
  const deco = style.match(/text-decoration(?:-line)?\s*:\s*([^;]+)/i)?.[1] ?? '';
  if (weight) flags = /^bold/i.test(weight) || Number(weight) >= 600 ? flags | BOLD : flags & ~BOLD;
  if (slant) flags = slant === 'normal' ? flags & ~ITALIC : flags | ITALIC;
  if (/underline/i.test(deco)) flags |= UNDERLINE;
  if (/line-through/i.test(deco)) flags |= STRIKE;
  return flags;
}

function parseHtml(html) {
  html = html.replace(/\r\n?/g, '\n').replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  const structured = /<(br|p|div|li)\b/i.test(html); // 줄을 태그로 나눈 본문에서는 개행 문자가 줄바꿈이 아니다
  let rich = new Rich(); // 지금 글을 쌓는 곳: 본문 또는 할 일
  const todos = [];
  const images = [];
  let lostImages = 0;
  const stack = []; // 열린 태그: { name, flags, count(숫자 목록의 다음 번호), body(할 일이 끝나면 돌아갈 곳) }
  let inline = false; // 현재 줄에 내용이 있는지
  let broken = false; // 문단이 끝나 다음 내용은 새 줄에서 시작해야 하는지
  let br = false; // 뒤에 내용이 와야 줄바꿈이 되는 <br>

  const flagsNow = () => stack.at(-1)?.flags ?? 0;
  const text = (s, flags = 0) => {
    if (broken) rich.add('\n');
    if (br) rich.add('\n');
    broken = br = false;
    inline = true;
    rich.add(s, flags);
  };
  const open = () => {
    if (broken || inline) rich.add('\n');
    broken = br = inline = false;
  };
  const chars = (raw) => {
    if (!raw || (structured && /^\s*\n\s*$/.test(raw))) return;
    text(decode(structured ? raw.replace(/\n/g, ' ') : raw), flagsNow());
  };

  let at = 0;
  for (const m of html.matchAll(TAG)) {
    chars(html.slice(at, m.index));
    at = m.index + m[0].length;
    if (!m[2]) continue;
    const name = m[2].toLowerCase();
    const attrs = m[3];
    const list = name === 'ul' || name === 'ol';
    if (m[1]) {
      const i = stack.findLastIndex((t) => t.name === name);
      const outer = i < 0 ? null : stack.splice(i).find((t) => t.body)?.body;
      if (outer) { rich = outer; broken = rich.text !== ''; inline = br = false; continue; }
      if (list) { if (inline) { broken = true; inline = br = false; } }
      else if (BLOCK.test(name)) { broken = true; inline = br = false; }
      continue;
    }
    if (name === 'br') { if (broken || br) rich.add('\n'); broken = false; br = inline = true; continue; }
    if (name === 'img') {
      const data = attr(attrs, 'src').match(/^data:image\/[\w.+-]+;base64,(.+)$/is);
      if (data) images.push(Buffer.from(data[1], 'base64')); else lostImages++;
      continue;
    }
    if (name === 'input') {
      if (stack.some((t) => t.body)) continue; // 할 일의 완료 표시는 항목에서 읽는다
      if (/checkbox/i.test(attr(attrs, 'type'))) text(/(^|\s)checked(\s|=|\/|$)/i.test(attrs) ? '☑ ' : '☐ ');
      continue;
    }
    if (name === 'li' && attr(attrs, 'data-type') === 'taskItem') {
      stack.push({ name, flags: flagsNow(), body: rich });
      rich = new Rich();
      todos.push({ rich, done: attr(attrs, 'data-checked') === 'true' });
      broken = br = inline = false;
      continue;
    }
    // 목록 자체는 줄을 만들지 않고, 안의 항목이 만든다
    if (list) { if (inline) { broken = true; inline = br = false; } }
    else if (BLOCK.test(name)) open();
    if (name === 'li') {
      const parent = stack.findLast((t) => t.name === 'ul' || t.name === 'ol');
      rich.add(parent?.name === 'ol' ? `${parent.count++}. ` : BULLET);
    }
    if (!VOID.test(name)) stack.push({ name, count: Number(attr(attrs, 'start')) || 1, flags: styleFlags(attr(attrs, 'style'), flagsNow() | (FLAGS[name] ?? 0)) });
  }
  chars(html.slice(at));
  // 할 일은 한 줄이므로 줄바꿈을 공백으로 바꾼다
  const cleaned = todos.map((t) => ({ ...t.rich.done(), done: t.done })).filter((t) => t.text.trim())
    .map(({ text: s, marks, done }) => ({ text: s.replace(/\n/g, ' '), done, marks }));
  return { ...(stack.find((t) => t.body)?.body ?? rich).done(), todos: cleaned, images, lostImages };
}

// ── 스티키 메모 본문 ── 줄마다 "\id=GUID"로 시작하고, 서식은 \b … \b0 처럼 적는다
const CODE = /\\(?:(\\)|(b|i|ul|strike|l)(0?)(?![a-z0-9])|(ltrpar|rtlpar)(?![a-z0-9]))/g;
const CODE_FLAG = { b: BOLD, i: ITALIC, ul: UNDERLINE, strike: STRIKE };

function parseSticky(raw) {
  const rich = new Rich();
  raw.split(/\r\n|\r|\n/).forEach((full, i) => {
    if (i) rich.add('\n');
    const line = full.replace(/^\\id=[0-9a-f-]{36} ?/i, '');
    let flags = 0; // 서식은 줄이 바뀌면 풀린다
    let at = 0;
    for (const m of line.matchAll(CODE)) {
      rich.add(line.slice(at, m.index), flags);
      at = m.index + m[0].length;
      if (m[1]) { rich.add('\\', flags); continue; }
      if (line[at] === ' ') at++; // 기호 바로 뒤의 공백 하나는 구분용
      if (m[2] === 'l') { if (!m[3]) rich.add(BULLET); }
      else if (m[2]) flags = m[3] ? flags & ~CODE_FLAG[m[2]] : flags | CODE_FLAG[m[2]];
    }
    rich.add(line.slice(at), flags);
  });
  return rich.done();
}

// ── 색상 ──
const THEMES = { yellow: 'yellow', green: 'green', pink: 'pink', purple: 'purple', blue: 'blue', gray: 'gray', charcoal: 'gray', white: 'white' };

function nearestColor(hex) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex ?? '');
  if (!m) return 'yellow';
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16));
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range < 16) return max >= 245 ? 'white' : 'gray';
  const hue = (60 * (max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range) + 360) % 360;
  if (hue >= 20 && hue < 70) return 'yellow';
  if (hue >= 70 && hue < 170) return 'green';
  if (hue >= 170 && hue < 250) return 'blue';
  if (hue >= 250 && hue < 300) return 'purple';
  return 'pink';
}

// ── 날짜 ──
// "2026-12-29 13:46:39" (PC 현지 시각)
function localTime(v) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?$/.exec(v ?? '');
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime() : null;
}
// .NET Ticks: 0001년부터 100나노초 단위. 자바스크립트 숫자로는 정확히 담지 못해 BigInt로 받는다
const fromTicks = (v) => (typeof v === 'bigint' && v > 621355968000000000n ? Number((v - 621355968000000000n) / 10000n) : null);

// ── 저장 파일 읽기 ──
const PARTS = ['', '-wal', '-journal']; // -shm은 -wal에서 다시 만들어지는 색인이라 복사하지 않는다
const stamp = (file) => PARTS.map((p) => {
  const s = fs.statSync(file + p, { throwIfNoEntry: false });
  return s ? `${s.size}:${s.mtimeMs}` : '';
}).join('|');

function withCopy(file, read) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-import-'));
  let db;
  try {
    const copy = path.join(dir, 'copy.sqlite');
    for (let left = 3; ; left--) {
      const before = stamp(file);
      for (const p of PARTS) {
        fs.rmSync(copy + p, { force: true });
        if (fs.existsSync(file + p)) fs.copyFileSync(file + p, copy + p);
      }
      if (stamp(file) === before) break; // 복사하는 사이에 저장되면 앞뒤가 안 맞으므로 다시 복사한다
      if (left === 1) throw new Error('프로그램이 저장 중입니다. 종료한 뒤 다시 시도해 주세요.');
    }
    db = new DatabaseSync(copy);
    return read((sql) => {
      const q = db.prepare(sql);
      q.setReadBigInts(true);
      return q.all();
    });
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const readWememo = (file) => withCopy(file, (all) => all('SELECT * FROM memo ORDER BY memoId').map((r) => {
  const { text, marks, todos, images, lostImages } = parseHtml(r.body ?? '');
  const created = localTime(r.created) ?? Date.now();
  const due = localTime(r.alarm);
  return {
    source: `wememo:${r.memoId}:${r.created ?? ''}`,
    title: r.title ?? '', body: text, bodyMarks: marks, todos, color: nearestColor(r.color),
    due, createdAt: created, updatedAt: created,
    images, lostImages, lostAlarm: !!r.alarm && due === null,
  };
}));

const readSticky = (file) => withCopy(file, (all) => {
  const media = all('SELECT * FROM Media').filter((m) => !m.DeletedAt && !m.IsOrphaned && m.LocalFileRelativePath)
    .sort((a, b) => Number((a.CreatedAt ?? 0n) - (b.CreatedAt ?? 0n)));
  return all('SELECT * FROM Note').filter((n) => !n.DeletedAt).map((n) => {
    const { text, marks } = parseSticky(n.Text ?? '');
    const created = fromTicks(n.CreatedAt) ?? Date.now();
    return {
      source: `sticky:${n.Id}`,
      title: '', body: text, bodyMarks: marks, color: THEMES[(n.Theme ?? '').toLowerCase()] ?? 'yellow', pinned: !!n.IsAlwaysOnTop,
      due: null, createdAt: created, updatedAt: fromTicks(n.UpdatedAt) ?? created,
      // 파일 이름만 써서 media 폴더 밖은 읽지 않는다
      images: media.filter((m) => m.ParentId === n.Id).map((m) => path.join(path.dirname(file), 'media', path.win32.basename(m.LocalFileRelativePath))),
      lostImages: 0, lostAlarm: false,
    };
  });
});

const PROGRAMS = [
  { name: '위메모', base: 'APPDATA', file: ['wememo', 'db.sqlite'], read: readWememo },
  { name: '스티키 메모', base: 'LOCALAPPDATA', file: ['Packages', 'Microsoft.MicrosoftStickyNotes_8wekyb3d8bbwe', 'LocalState', 'plum.sqlite'], read: readSticky },
];

// 이 PC에 저장 파일이 있는 프로그램만 돌려준다
function findSources(env = process.env) {
  return PROGRAMS.filter((p) => env[p.base]).map((p) => ({ name: p.name, file: path.join(env[p.base], ...p.file), read: p.read }))
    .filter((s) => fs.existsSync(s.file));
}

const readSource = (source) => source.read(source.file);

module.exports = { parseHtml, parseSticky, nearestColor, findSources, readSource };
