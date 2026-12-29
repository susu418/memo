'use strict';
// 테스트에서 트레이 메뉴를 누를 수 있도록 만들어진 트레이를 기억해 둔다
const { Tray } = require('electron');
const original = Tray.prototype.setToolTip;
Tray.prototype.setToolTip = function (...args) { global.testTray = this; return original.apply(this, args); };
