'use strict';
// 앱보다 먼저 실행되어, 테스트에서 트레이 메뉴를 누르고 업데이트 도구를 흉내 낼 수 있게 한다
const { EventEmitter } = require('node:events');
const { Tray } = require('electron');
const original = Tray.prototype.setToolTip;
Tray.prototype.setToolTip = function (...args) { global.testTray = this; return original.apply(this, args); };

global.testUpdater = new EventEmitter();
const id = require.resolve('electron-updater');
require.cache[id] = { id, filename: id, loaded: true, exports: { autoUpdater: global.testUpdater } };
