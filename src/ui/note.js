'use strict';
const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get('id');
const COLORS = { yellow: '형광 노랑', green: '초록', pink: '분홍', purple: '보라', blue: '파랑', gray: '회색', white: '무채색' };
const FONTS = { malgun: '맑은 고딕', pretendard: '프리텐다드', 'gowun-dodum': '고운돋움', 'gowun-batang': '고운바탕', gaegu: '개구' };
let note;
let settings;

function save(patch) {
  Object.assign(note, patch);
  memo.update(id, patch);
}
const saveTodos = () => { save({ todos: note.todos }); renderProgress(); };

function renderProgress() {
  const items = note.todos.filter((t) => t.text.trim());
  const done = items.filter((t) => t.done).length;
  $('progress').hidden = !items.length;
  $('count').textContent = `${done}/${items.length}`;
  $('fill').style.width = items.length ? `${(done / items.length) * 100}%` : '0';
  // 완료 버튼은 할 일을 모두 마쳤거나 이미 완료한 메모에만 보인다. 그 밖에는 ⋯ 메뉴에서 완료한다
  const ready = items.length > 0 && done === items.length;
  $('done').hidden = !note.doneAt && !ready;
  $('done').classList.toggle('ready', !note.doneAt && ready);
}

function renderTodos(focusAt = -1, caret = null) {
  $('todos').replaceChildren(...note.todos.map((t, i) => {
    const check = el('input', { type: 'checkbox', className: 'check', checked: t.done, title: '완료 표시' });
    const keep = (v) => { t.text = v.text; t.marks = v.marks; };
    const { root } = richInput({
      value: t,
      label: '할 일',
      onChange: (v) => { keep(v); saveTodos(); },
      onEnter: (v, [from, to]) => { // 커서 자리에서 두 개의 할 일로 나눈다
        const rest = sliceRich(v, to);
        const moveDone = from === 0 && !!rest.text && t.done; // 맨 앞에서 나누면 완료 표시도 글자와 함께 내려간다
        keep(sliceRich(v, 0, from));
        if (moveDone) t.done = false;
        note.todos.splice(i + 1, 0, { ...rest, done: moveDone });
        saveTodos();
        renderTodos(i + 1, 0);
      },
      onLines: (lines, v, [from, to]) => { // 여러 줄 붙여넣기는 줄마다 할 일로 나눈다
        const items = lines.map((text) => ({ text, marks: [] }));
        const last = items.length - 1;
        const caretAt = items[last].text.length;
        items[last] = joinRich(items[last], sliceRich(v, to));
        keep(joinRich(sliceRich(v, 0, from), items[0]));
        note.todos.splice(i + 1, 0, ...items.slice(1).map((x) => ({ ...x, done: false })));
        saveTodos();
        renderTodos(i + last, caretAt);
      },
    });
    const li = el('li', { className: t.done ? 'todo done' : 'todo' }, check, root,
      el('button', { textContent: '✕', title: '할 일 삭제', onclick: () => { note.todos.splice(i, 1); saveTodos(); renderTodos(); } }));
    check.setAttribute('aria-label', `완료: ${t.text}`);
    check.onchange = () => { t.done = check.checked; li.classList.toggle('done', t.done); saveTodos(); };
    root.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === 'Backspace' && !t.text) {
        e.preventDefault();
        note.todos.splice(i, 1);
        saveTodos();
        renderTodos(Math.max(0, i - 1));
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const to = i + (e.key === 'ArrowUp' ? -1 : 1);
        if (!e.altKey || !note.todos[to]) return;
        e.preventDefault();
        const at = selectionIn(root)?.[0] ?? 0;
        [note.todos[i], note.todos[to]] = [note.todos[to], note.todos[i]];
        saveTodos();
        renderTodos(to, at);
      }
    };
    return li;
  }));
  const target = $('todos').children[focusAt]?.querySelector('.rich');
  if (target) setCaret(target, caret ?? note.todos[focusAt].text.length);
}

function initFormat() {
  document.execCommand('styleWithCSS', false, false);
  const buttons = [...document.querySelectorAll('[data-cmd]')];
  const editing = () => document.activeElement?.classList.contains('rich');
  // 완료한 항목에 화면에서만 긋는 줄이 취소선 서식으로 잡히지 않도록 잠시 끄고 처리한다
  const command = (run) => {
    document.body.classList.add('no-strike');
    try { return run(); } finally { document.body.classList.remove('no-strike'); }
  };
  const refresh = () => command(() => {
    for (const b of buttons) b.setAttribute('aria-pressed', editing() && document.queryCommandState(b.dataset.cmd));
    $('bullet').setAttribute('aria-pressed', document.activeElement === $('body') && hasBullets($('body')));
  });
  for (const b of buttons) {
    b.onmousedown = (e) => e.preventDefault(); // 선택한 글자가 풀리지 않도록
    b.onclick = () => {
      if (!editing()) setCaret($('body'), note.body.length);
      command(() => document.execCommand(b.dataset.cmd));
      refresh();
    };
  }
  $('bullet').onmousedown = (e) => e.preventDefault();
  $('bullet').onclick = () => {
    if (editing() && document.activeElement !== $('body')) { toast('글머리 기호는 메모 본문에서 쓸 수 있습니다.'); return; }
    if (!editing()) setCaret($('body'), note.body.length);
    toggleBullets($('body'));
    refresh();
  };
  document.addEventListener('selectionchange', refresh);
  document.addEventListener('input', refresh);
}

function addTodo() {
  note.todos.push({ text: '', done: false });
  saveTodos();
  renderTodos(note.todos.length - 1);
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

function imageBox(name) {
  const img = el('img', { alt: '첨부 이미지', draggable: false });
  const view = el('button', { className: 'view', title: '클릭하면 원본 크기로 열기', onclick: () => memo.openImage(name) }, img);
  const del = el('button', { className: 'del', textContent: '✕', title: '이미지 삭제', onclick: async () => {
    if (!(await memo.removeImage(id, name))) return;
    note.images = note.images.filter((n) => n !== name);
    box.remove();
    $('images').parentElement.classList.toggle('has-images', note.images.length > 0);
  } });
  const box = el('figure', { className: 'image' }, view, del);
  const size = (w, h) => { box.style.setProperty('--w', w); box.style.setProperty('--h', h); };
  size(1, 0); // 불러오기 전에는 자리를 차지하지 않는다
  img.onload = () => size(img.naturalWidth, img.naturalHeight);
  img.onerror = () => { box.classList.add('missing'); view.replaceWith('이미지 파일을 열 수 없습니다.'); };
  img.src = imageUrl(name);
  return box;
}

function renderImages() {
  $('images').replaceChildren(...note.images.map(imageBox));
  $('images').parentElement.classList.toggle('has-images', note.images.length > 0);
}

async function addImages(files) {
  for (const file of files) {
    const { name, error } = await memo.addImage(id, new Uint8Array(await file.arrayBuffer()));
    if (error) { toast(error); continue; }
    note.images.push(name);
    const box = imageBox(name);
    box.querySelector('img').addEventListener('load', () => box.scrollIntoView({ block: 'nearest' }), { once: true });
    $('images').append(box);
    $('images').parentElement.classList.add('has-images');
  }
}

function initImages() {
  renderImages();
  $('addImage').onclick = () => $('file').click();
  $('file').onchange = async () => { await addImages([...$('file').files]); $('file').value = ''; };
  document.addEventListener('paste', (e) => {
    // 엑셀·워드는 글자와 그림을 함께 복사하므로, 글자가 있으면 글자로 붙여넣는다
    const files = [...e.clipboardData.files];
    if (!files.length || e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    addImages(files);
  });
  const hasFiles = (e) => e.dataTransfer.types.includes('Files');
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    document.body.classList.add('dropping');
  });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  document.addEventListener('drop', (e) => {
    document.body.classList.remove('dropping');
    if (!hasFiles(e)) return;
    e.preventDefault();
    addImages([...e.dataTransfer.files]);
  });
}

function render() {
  document.body.dataset.color = note.color;
  document.body.classList.toggle('finished', !!note.doneAt);
  $('pin').setAttribute('aria-pressed', note.pinned);
  $('done').textContent = note.doneAt ? '↩ 다시 진행' : '✓ 완료';
  $('done').title = note.doneAt ? '진행 중으로 되돌리기' : '메모 전체를 완료 처리 (Ctrl+Enter)';
  $('doneItem').textContent = note.doneAt ? '다시 진행' : '메모 완료';
  for (const b of $('colors').children) b.setAttribute('aria-pressed', b.dataset.color === note.color);
  const info = note.due ? dueInfo(note.due) : null;
  $('dueBtn').textContent = info ? `⏰ ${info.text}` : '⏰ 마감';
  $('dueBtn').className = info ? `due ${note.doneAt ? '' : info.state}` : '';
}

function applyFont() {
  document.documentElement.style.setProperty('--fs', `${settings.fontSize}px`);
  document.documentElement.dataset.font = settings.font;
  $('fontBtn').textContent = FONTS[settings.font];
  for (const b of $('fonts').children) b.setAttribute('aria-pressed', b.dataset.font === settings.font);
}

function showFonts(show) {
  $('fonts').hidden = !show;
  $('fontBtn').setAttribute('aria-expanded', show);
}

let previewing = false; // 투명도를 조절해 창이 활성인데도 투명하게 보이는 중
function hidePopups() {
  $('menu').hidden = true;
  $('duePop').hidden = true;
  showFonts(false);
  if (previewing) { previewing = false; memo.sharpen(id); }
}

function showOpacity() {
  $('opacity').value = note.opacity;
  $('opacityText').textContent = `${note.opacity}%`;
}

function toggleDone() {
  const done = !note.doneAt;
  note.doneAt = done ? Date.now() : null;
  memo.done(id, done);
  render();
  renderProgress();
}

function openDue() {
  const next = new Date(Date.now() + 86400000); // 기본값: 내일 오전 9시
  next.setHours(9, 0, 0, 0);
  $('dueInput').value = toInputValue(note.due ?? next.getTime());
  $('duePop').hidden = false;
  $('dueInput').focus();
}

function setDue(due) { save({ due }); hidePopups(); render(); }

async function init() {
  ({ note, settings } = await memo.get(id));
  if (!note) return;
  for (const [c, name] of Object.entries(COLORS)) {
    const b = el('button', { className: 'swatch', title: name, onclick: () => { save({ color: c }); render(); } });
    b.dataset.color = c;
    b.setAttribute('aria-label', name);
    $('colors').append(b);
  }
  for (const [f, name] of Object.entries(FONTS)) {
    const b = el('button', { textContent: name, onclick: () => { showFonts(false); memo.setSettings({ font: f }); } });
    b.dataset.font = f;
    $('fonts').append(b);
  }
  $('title').value = note.title;
  richInput({
    value: { text: note.body, marks: note.bodyMarks },
    label: '메모를 입력하세요',
    multiline: true,
    onChange: (v) => save({ body: v.text, bodyMarks: v.marks }),
  }, $('body'));
  applyFont();
  showOpacity();
  render();
  renderTodos();
  renderProgress();
  initImages();
  initFormat();

  $('title').oninput = (e) => save({ title: e.target.value });
  $('title').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing && !e.ctrlKey) { e.preventDefault(); setCaret($('body'), 0); } };
  $('add').onclick = addTodo;
  $('new').onclick = () => memo.create();
  $('close').onclick = () => memo.close(id);
  $('pin').onclick = () => { save({ pinned: !note.pinned }); render(); };
  $('menuBtn').onclick = () => { const show = $('menu').hidden; hidePopups(); $('menu').hidden = !show; };
  $('opacity').oninput = (e) => { previewing = true; save({ opacity: Number(e.target.value) }); showOpacity(); };
  $('fontBtn').onclick = () => showFonts($('fonts').hidden);
  $('smaller').onclick = () => memo.setSettings({ fontSize: settings.fontSize - 1 });
  $('bigger').onclick = () => memo.setSettings({ fontSize: settings.fontSize + 1 });
  $('listBtn').onclick = () => { hidePopups(); memo.showList(); };
  $('doneItem').onclick = () => { hidePopups(); toggleDone(); };
  $('trash').onclick = () => memo.trash(id);
  $('done').onclick = toggleDone;
  $('dueBtn').onclick = () => { const show = $('duePop').hidden; hidePopups(); if (show) openDue(); };
  $('dueClear').onclick = () => setDue(null);
  $('dueSave').onclick = () => {
    const ms = new Date($('dueInput').value).getTime();
    if (Number.isFinite(ms)) setDue(ms); else $('dueInput').focus();
  };
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#menu, #duePop, #menuBtn, #dueBtn')) hidePopups();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePopups();
    if (!e.ctrlKey || e.altKey || e.isComposing) return;
    const run = { KeyN: () => memo.create(), KeyW: () => memo.close(id), KeyL: e.shiftKey ? () => $('bullet').click() : addTodo, KeyT: () => document.querySelector('[data-cmd=strikeThrough]').click(), Enter: toggleDone }[e.code];
    if (run) { e.preventDefault(); run(); }
  });
  memo.onReopened(() => { note.doneAt = null; render(); renderProgress(); });
  memo.onSettings((s) => { settings = s; applyFont(); });
  setInterval(render, 30000); // D-day 표시 갱신
  setCaret($('body'), note.body.length);
}
init();
