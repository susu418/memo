'use strict';
// GitHub 릴리즈에서 새 버전이 있는지 확인한다. Electron에 의존하지 않아 단독으로 테스트할 수 있다.
const LATEST_API = 'https://api.github.com/repos/susu418/memo/releases/latest';
const RELEASE_PAGE = 'https://github.com/susu418/memo/releases/latest';

// "v1.10.0" → [1, 10, 0]. 버전 모양이 아니면 null
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  return m && m.slice(1).map(Number);
}

function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

// 가장 최근 릴리즈의 버전("1.8.0")
async function latestVersion(fetch) {
  const res = await fetch(LATEST_API, { headers: { accept: 'application/vnd.github+json' }, cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`GitHub 응답 ${res.status}`);
  const version = parseVersion((await res.json()).tag_name);
  if (!version) throw new Error('릴리즈의 버전을 읽을 수 없습니다.');
  return version.join('.');
}

module.exports = { isNewer, latestVersion, RELEASE_PAGE };
