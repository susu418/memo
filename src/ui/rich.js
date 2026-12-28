'use strict';
// 굵게·기울임·밑줄이 되는 입력칸. HTML은 저장하지 않고 글자와 서식 구간만 다룬다.
// marks: [시작, 길이, 서식] 목록. 서식은 굵게 1 + 기울임 2 + 밑줄 4
const BOLD = 1, ITALIC = 2, UNDERLINE = 4;

function readRich(root) {
  let text = '';
  const marks = [];
  const walk = (node, flags) => {
    if (node.nodeType === 3) {
      const s = node.data.replace(/\u00a0/g, ' ');
      if (!s) return;
      const last = marks.at(-1);
      if (flags && last && last[2] === flags && last[0] + last[1] === text.length) last[1] += s.length;
      else if (flags) marks.push([text.length, s.length, flags]);
      text += s;
      return;
    }
    if (node.nodeName === 'BR') { text += '\n'; return; }
    if (node !== root && node.nodeType === 1) {
      const { fontWeight, fontStyle, textDecorationLine } = node.style;
      if (/^(B|STRONG)$/.test(node.nodeName)) flags |= BOLD;
      if (/^(I|EM)$/.test(node.nodeName)) flags |= ITALIC;
      if (node.nodeName === 'U' || textDecorationLine.includes('underline')) flags |= UNDERLINE;
      if (fontWeight) flags = fontWeight === 'bold' || fontWeight >= 600 ? flags | BOLD : flags & ~BOLD;
      if (fontStyle) flags = fontStyle === 'italic' ? flags | ITALIC : flags & ~ITALIC;
      if (/^(DIV|P)$/.test(node.nodeName) && text && !text.endsWith('\n')) text += '\n';
    }
    for (const c of node.childNodes) walk(c, flags);
  };
  walk(root, 0);
  return { text, marks };
}

function sliceRich({ text, marks = [] }, from, to = text.length) {
  return {
    text: text.slice(from, to),
    marks: marks.map(([s, n, f]) => [Math.max(s, from) - from, Math.min(s + n, to) - Math.max(s, from), f]).filter((m) => m[1] > 0),
  };
}

function joinRich(a, b) {
  return { text: a.text + b.text, marks: [...a.marks, ...b.marks.map(([s, n, f]) => [s + a.text.length, n, f])] };
}

function drawRich(root, { text, marks = [] }) {
  const nodes = [];
  let at = 0;
  for (const [s, n, f] of marks) {
    if (s > at) nodes.push(text.slice(at, s));
    let node = document.createTextNode(text.slice(s, s + n));
    for (const [flag, tag] of [[UNDERLINE, 'u'], [ITALIC, 'i'], [BOLD, 'b']]) if (f & flag) node = el(tag, {}, node);
    nodes.push(node);
    at = s + n;
  }
  if (at < text.length) nodes.push(text.slice(at));
  if (text.endsWith('\n')) nodes.push(el('br')); // 마지막 빈 줄에도 커서가 놓이도록
  root.replaceChildren(...nodes);
}

// 선택 영역을 글자 위치로 바꾼다
function selectionIn(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  const offset = (node, pos) => {
    const r = document.createRange();
    r.setStart(root, 0);
    r.setEnd(node, pos);
    return readRich(r.cloneContents()).text.length;
  };
  return [offset(range.startContainer, range.startOffset), offset(range.endContainer, range.endOffset)];
}

function setCaret(root, offset) {
  root.focus();
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(offset === 0);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let left = offset, n; (n = walker.nextNode()); left -= n.length) {
    if (left <= n.length) { range.setStart(n, left); range.collapse(true); break; }
  }
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}

// onChange(내용), onEnter(내용, [시작, 끝]), onLines(줄 목록, 내용, [시작, 끝])
function richInput({ value, label, multiline, onChange, onEnter, onLines }, root = el('div')) {
  root.classList.add('rich');
  root.contentEditable = 'true';
  root.setAttribute('role', 'textbox');
  root.setAttribute('aria-multiline', String(!!multiline));
  root.setAttribute('aria-label', label);
  root.dataset.placeholder = label;
  const get = () => {
    const v = readRich(root);
    // 끝의 줄바꿈 하나는 커서 자리용이므로 뺀다
    return v.text.endsWith('\n') ? sliceRich(v, 0, v.text.length - 1) : v;
  };
  const set = (v) => { drawRich(root, v); root.classList.toggle('empty', !v.text); };
  set(value);
  root.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'insertParagraph' && !(e.inputType === 'insertLineBreak' && !multiline)) return;
    e.preventDefault();
    if (multiline) document.execCommand('insertLineBreak');
    else onEnter(get(), selectionIn(root));
  });
  root.addEventListener('input', (e) => {
    const v = get();
    if (!multiline && v.text.includes('\n')) v.text = v.text.replace(/\n/g, ' ');
    if (e.inputType === 'insertFromDrop') set(v); // 끌어온 글자의 외부 서식 제거
    root.classList.toggle('empty', !readRich(root).text.replace(/^\n$/, ''));
    onChange(v);
  });
  root.addEventListener('paste', (e) => {
    const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!text.trim() && e.clipboardData.files.length) return; // 이미지는 메모 전체에서 처리
    e.preventDefault();
    if (!multiline) {
      const lines = text.split('\n').filter((l) => l.trim());
      if (lines.length > 1) onLines(lines, get(), selectionIn(root));
      else document.execCommand('insertText', false, text.replace(/\n/g, ''));
      return;
    }
    if (!text.includes('\n')) { document.execCommand('insertText', false, text); return; }
    const box = el('div');
    text.split('\n').forEach((line, i) => box.append(...(i ? [el('br')] : []), line));
    document.execCommand('insertHTML', false, box.innerHTML);
  });
  return { root, get, set };
}
