'use strict';
const pad = (n) => String(n).padStart(2, '0');
const WEEK = '일월화수목금토';

// 마감 표시: "12/31(목) 18:00 · D-3"
function dueInfo(due, now = Date.now()) {
  const d = new Date(due);
  const t = new Date(now);
  const day = (x) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / 86400000;
  const left = day(d) - day(t);
  const year = d.getFullYear() === t.getFullYear() ? '' : `${d.getFullYear()}/`;
  const when = `${year}${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const late = due <= now;
  const tag = left > 0 ? `D-${left}` : left < 0 ? `D+${-left}` : late ? '시간 지남' : '오늘';
  return { text: `${when} · ${tag}`, state: late ? 'late' : left <= 3 ? 'soon' : '' };
}

function toInputValue(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const imageUrl = (name) => `memo-image://i/${name}`;

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}
