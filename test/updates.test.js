'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createUpdates, RELEASE_PAGE } = require('../src/updates');

// 업데이트 도구와 창을 흉내 낸다. answers: 안내 창에서 누를 버튼(차례대로)
function setup({ latest = '1.9.1', answers = [], download, saved = true, installError } = {}) {
  const log = { asked: [], opened: [], progress: [], installed: 0, skipped: '', order: [] };
  let cancel;
  const token = { cancel: () => { token.cancelled = true; token.stop?.(new Error('cancelled')); } };
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => {
      if (latest instanceof Error) throw latest;
      return latest && { isUpdateAvailable: latest !== '1.9.0', updateInfo: { version: latest }, cancellationToken: token };
    },
    downloadUpdate: download ?? (async () => { updater.emit('download-progress', { percent: 45.6 }); log.order.push('download'); }),
    quitAndInstall: (...args) => { if (installError) updater.emit('error', installError); else { log.installed++; log.order.push('install'); log.args = args; } },
  });
  updater.on('error', () => {});
  const updates = createUpdates({
    updater, version: '1.9.0',
    ask: async (o) => { log.asked.push(o.message); return { response: answers.shift() ?? 0 }; },
    openPage: async (url) => { log.opened.push(url); },
    openProgress: (_v, onCancel) => { cancel = onCancel; log.shown = true; return { set: (p) => log.progress.push(p), focus: () => { log.focused = true; }, close: () => { log.shown = false; } }; },
    save: () => { log.order.push('save'); return saved; },
    skipped: () => log.skipped,
    skip: (v) => { log.skipped = v; },
  });
  return { updates, updater, log, token, cancel: () => cancel() };
}

test('업데이트: 예를 누르면 내려받고, 저장한 뒤에 설치하고 다시 켠다', async () => {
  const { updates, updater, log } = setup();
  assert.equal(await updates.check(), true);
  assert.match(log.asked[0], /1\.9\.1/);
  assert.deepEqual(log.order, ['download', 'save', 'install']);
  assert.deepEqual([log.args, log.progress, log.shown, log.opened], [[true, true], [45], false, []]);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
});

test('업데이트: 아니오를 누른 버전은 스스로 다시 묻지 않지만, 직접 누르면 묻는다', async () => {
  const { updates, log } = setup({ answers: [1, 1] });
  await updates.check({ auto: true });
  assert.deepEqual([log.skipped, log.installed, log.asked.length], ['1.9.1', 0, 1]);
  assert.equal(await updates.check({ auto: true }), true);
  assert.equal(log.asked.length, 1);
  await updates.check();
  assert.equal(log.asked.length, 2);
});

test('업데이트: 최신이거나 확인에 실패하면 직접 눌렀을 때만 알린다', async () => {
  for (const [latest, ok, text] of [['1.9.0', true, /최신 버전/], [new Error('오프라인'), false, /확인하지 못했/], [null, false, /확인하지 못했/]]) {
    const { updates, log } = setup({ latest });
    assert.equal(await updates.check({ auto: true }), ok);
    assert.equal(log.asked.length, 0);
    assert.equal(await updates.check(), ok);
    assert.match(log.asked[0], text);
    assert.equal(log.installed, 0);
  }
});

test('업데이트: 메모를 저장하지 못하면 설치하지 않는다', async () => {
  const { updates, log } = setup({ saved: false });
  await updates.check();
  assert.equal(log.installed, 0);
  assert.match(log.asked[1], /저장하지 못해/);
});

test('업데이트: 내려받기나 설치 시작에 실패하면 릴리즈 페이지를 열지 묻는다', async () => {
  const broken = { download: async () => { throw new Error('sha512 checksum mismatch'); } };
  for (const options of [broken, { installError: new Error('차단됨') }]) {
    const yes = setup({ ...options, answers: [0, 0] });
    await yes.updates.check();
    assert.match(yes.log.asked[1], /업데이트하지 못했습니다/);
    assert.deepEqual([yes.log.opened, yes.log.shown], [[RELEASE_PAGE], false]);
    const no = setup({ ...options, answers: [0, 1] });
    await no.updates.check();
    assert.deepEqual(no.log.opened, []);
  }
});

test('업데이트: 내려받는 중 다시 누르면 진행 창을 보여 주고, 취소하면 조용히 멈춘다', async () => {
  const s = setup({ download: () => new Promise((_ok, stop) => { s.token.stop = stop; }) });
  const running = s.updates.check();
  while (!s.log.shown) await new Promise(setImmediate);
  assert.equal(await s.updates.check(), false);
  assert.equal(s.log.focused, true);
  s.cancel();
  await running;
  assert.deepEqual([s.token.cancelled, s.log.installed, s.log.asked.length, s.log.shown], [true, 0, 1, false]);
});
