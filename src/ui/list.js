'use strict';
const $ = (id) => document.getElementById(id);
const TABS = { active: '진행 중', done: '완료', trash: '휴지통' };
const EMPTY = { active: '진행 중인 메모가 없습니다.\n‘새 메모’를 눌러 시작하세요.', done: '완료한 메모가 여기에 모입니다.', trash: '휴지통이 비어 있습니다.' };
let tab = 'active';
let notes = [];
const selected = new Set(); // 한꺼번에 삭제하려고 고른 메모 id

const tabOf = (n) => (n.deletedAt ? 'trash' : n.doneAt ? 'done' : 'active');
const SORT = {
  // 마감이 있는 메모를 급한 순으로 먼저, 나머지는 최근 수정 순
  active: (a, b) => (a.due || b.due ? (a.due ?? 8e15) - (b.due ?? 8e15) : 0) || b.updatedAt - a.updatedAt,
  done: (a, b) => b.doneAt - a.doneAt,
  trash: (a, b) => b.deletedAt - a.deletedAt,
};

function card(n) {
  const todos = n.todos.filter((t) => t.text.trim());
  const lines = [...todos.map((t) => `${t.done ? '☑' : '☐'} ${t.text}`), ...n.body.split('\n').filter((s) => s.trim())];
  const name = n.title.trim() || (lines.length ? lines.shift() : n.images.length ? '이미지 메모' : '새 메모');
  const meta = el('div', { className: 'meta' });
  if (n.due) {
    const info = dueInfo(n.due);
    meta.append(el('span', { className: `due ${tab === 'active' ? info.state : ''}`, textContent: `⏰ ${info.text}` }));
  }
  if (todos.length) meta.append(el('span', { textContent: `할 일 ${todos.filter((t) => t.done).length}/${todos.length}` }));
  if (n.images.length) meta.append(el('span', { textContent: `이미지 ${n.images.length}` }));
  const stamp = new Date(n.deletedAt || n.doneAt || n.updatedAt);
  meta.append(el('span', { textContent: `${stamp.getMonth() + 1}/${stamp.getDate()} ${{ active: '수정', done: '완료', trash: '삭제' }[tab]}` }));

  const parts = [el('div', { className: 'name', textContent: name }), el('div', { className: 'preview', textContent: lines.slice(0, 6).join('\n') }), meta];
  if (n.images.length) parts.splice(2, 0, el('img', { className: 'thumb', src: imageUrl(n.images[0]), alt: '', onerror: (e) => e.target.remove() }));
  const box = el('div', { className: `card ${tab}` });
  box.dataset.color = n.color;
  if (tab === 'trash') {
    box.append(el('div', { className: 'main' }, ...parts), el('div', { className: 'acts' },
      el('button', { textContent: '복원', onclick: () => memo.restore(n.id) }),
      el('button', { textContent: '영구 삭제', onclick: () => memo.remove(n.id) })));
  } else {
    const check = el('input', { type: 'checkbox', className: 'check', checked: selected.has(n.id), title: '여러 메모를 골라 한꺼번에 삭제', onchange: () => {
      if (check.checked) selected.add(n.id); else selected.delete(n.id);
      renderSelected();
    } });
    check.setAttribute('aria-label', `선택: ${name}`);
    box.append(check, el('button', { className: 'main', title: '메모 열기', onclick: () => memo.open(n.id) }, ...parts),
      el('div', { className: 'acts' },
        ...(tab === 'done' ? [el('button', { textContent: '복구', title: '진행 중으로 되돌리기', onclick: () => memo.done(n.id, false) })] : []),
        el('button', { textContent: '삭제', onclick: () => memo.trash(n.id) })));
  }
  return box;
}

function renderSelected() {
  $('trashSelected').hidden = !selected.size;
  $('trashSelected').textContent = `선택 삭제 ${selected.size}`;
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  const hit = notes.filter((n) => !q || [n.title, n.body, ...n.todos.map((t) => t.text)].join('\n').toLowerCase().includes(q));
  for (const b of $('tabs').children) {
    const t = b.dataset.tab;
    b.textContent = `${TABS[t]} ${hit.filter((n) => tabOf(n) === t).length}`;
    b.setAttribute('aria-pressed', t === tab);
  }
  const shown = hit.filter((n) => tabOf(n) === tab).sort(SORT[tab]);
  // 다른 탭이나 검색으로 가려진 메모는 선택에서 빼, 보이지 않는 메모가 지워지지 않게 한다
  for (const id of selected) if (tab === 'trash' || !shown.some((n) => n.id === id)) selected.delete(id);
  renderSelected();
  $('trashBar').hidden = tab !== 'trash' || !notes.some((n) => n.deletedAt);
  const top = $('list').scrollTop;
  $('list').replaceChildren(...(shown.length ? shown.map(card)
    : [el('div', { className: 'blank', innerText: q ? '검색 결과가 없습니다.' : EMPTY[tab] })]));
  $('list').scrollTop = top;
}

async function reload() { ({ notes } = await memo.list()); render(); }

$('tabs').onclick = (e) => { if (e.target.dataset.tab) { tab = e.target.dataset.tab; render(); } };
$('search').oninput = render;
$('new').onclick = () => memo.create();
$('import').onclick = async () => { // 처리하는 동안 두 번 눌리지 않게 한다
  $('import').disabled = true;
  try { await memo.importNotes(); } finally { $('import').disabled = false; }
};
$('trashSelected').onclick = () => memo.trashMany([...selected]);
$('empty').onclick = () => memo.remove(null);
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && e.code === 'KeyN') { e.preventDefault(); memo.create(); }
  if (e.ctrlKey && e.code === 'KeyF') { e.preventDefault(); $('search').focus(); }
});
memo.onListChanged(reload);
setInterval(render, 60000);
reload();
