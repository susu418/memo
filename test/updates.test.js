'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isNewer, latestVersion } = require('../src/updates');

test('버전은 글자가 아니라 숫자로 비교한다', () => {
  assert.equal(isNewer('1.10.0', '1.9.9'), true);
  assert.equal(isNewer('2.0.0', '1.9.9'), true);
  assert.equal(isNewer('1.8.0', '1.8.0'), false);
  assert.equal(isNewer('1.7.9', '1.8.0'), false);
});

test('최신 릴리즈의 태그에서 버전을 읽고, 실패는 오류로 알린다', async () => {
  const reply = (ok, body) => async () => ({ ok, status: ok ? 200 : 404, json: async () => body });
  assert.equal(await latestVersion(reply(true, { tag_name: 'v1.9.0' })), '1.9.0');
  await assert.rejects(latestVersion(reply(false, {})), /404/);
  await assert.rejects(latestVersion(reply(true, { tag_name: 'nightly' })), /버전/);
});
