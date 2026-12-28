'use strict';
// 모니터 구성별 메모 위치. 구성이 바뀌어도 다른 구성에서 정한 위치는 덮어쓰지 않는다.
const MAX_LAYOUTS = 10;

const isBounds = (b) => !!b && [b.x, b.y, b.width, b.height].every(Number.isFinite);
const same = (a, b) => isBounds(a) && isBounds(b) && ['x', 'y', 'width', 'height'].every((k) => a[k] === b[k]);

// 연결된 모니터들의 배치·해상도·배율로 구성을 구분한다
function layoutKey(displays) {
  return displays.map(({ bounds: b, scaleFactor }) => `${b.x},${b.y},${b.width}x${b.height}@${scaleFactor}`).sort().join('|');
}

function isVisible(b, displays) {
  return isBounds(b) && displays.some(({ workArea: a }) =>
    b.x + b.width > a.x + 60 && b.x < a.x + a.width - 60 && b.y >= a.y - 10 && b.y < a.y + a.height - 40);
}

// 현재 구성에서 정한 위치 → 마지막 위치 → 없음(null) 순으로 찾는다
function findPlace(note, displays) {
  const found = [note.places?.[layoutKey(displays)], note.bounds].find((b) => isVisible(b, displays));
  return found ? { x: found.x, y: found.y, width: found.width, height: found.height } : null;
}

function withPlace(places, key, bounds) {
  const rest = Object.entries(places || {}).filter(([k]) => k !== key).slice(-(MAX_LAYOUTS - 1));
  return Object.fromEntries([...rest, [key, bounds]]);
}

function cleanPlaces(v) {
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, b]) => isBounds(b))) : {};
}

module.exports = { layoutKey, findPlace, withPlace, cleanPlaces, same };
