'use strict';
const $ = (id) => document.getElementById(id);
$('text').textContent = `새 버전(${new URLSearchParams(location.search).get('version')})을 내려받는 중입니다.`;
$('cancel').onclick = () => window.close();
memo.onProgress((percent) => {
  $('bar').value = percent;
  $('percent').textContent = `${percent}%`;
});
