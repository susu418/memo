'use strict';
// 새 버전을 확인하고, 사용자가 원하면 내려받아 설치한 뒤 다시 켠다.
// 창과 업데이트 도구는 밖에서 받으므로 Electron 없이 테스트할 수 있다.
const RELEASE_PAGE = 'https://github.com/susu418/memo/releases/latest';

// 오류 내용이 길면(응답 전문 등) 첫 줄만 보여 준다
const reason = (e) => String(e?.message ?? e).split('\n')[0].slice(0, 200);

// updater: electron-updater의 autoUpdater, version: 현재 버전, ask: 안내 창, openPage: 브라우저로 열기,
// openProgress(버전, 취소했을 때): 진행 창 → { set(%), focus(), close() }, save: 메모 저장(성공하면 true),
// skipped/skip: 사용자가 ‘아니오’를 누른 버전 읽기/쓰기
function createUpdates({ updater, version, ask, openPage, openProgress, save, skipped, skip }) {
  let busy = false;
  let progress = null;

  updater.autoDownload = false; // 물어보기 전에는 받지 않는다
  updater.autoInstallOnAppQuit = false; // 종료할 때 몰래 설치하지 않는다
  updater.disableDifferentialDownload = true; // 지난 릴리즈를 지우므로 바뀐 부분만 받을 수 없다
  updater.logger = null;

  async function download(latest, token) {
    let cancelled = false;
    const show = (p) => progress?.set(Math.floor(p.percent));
    progress = openProgress(latest, () => { cancelled = true; token.cancel(); });
    updater.on('download-progress', show);
    try {
      await updater.downloadUpdate(token);
      return !cancelled;
    } catch (e) {
      if (cancelled) return false;
      throw e;
    } finally {
      updater.removeListener('download-progress', show);
      progress.close();
      progress = null;
    }
  }

  function install() {
    let error = null;
    const failed = (e) => { error ??= e; };
    updater.on('error', failed);
    updater.quitAndInstall(true, true); // 설치 창 없이 설치하고 다시 켠다
    updater.removeListener('error', failed);
    if (error) throw error;
  }

  // 확인에 성공하면 true. auto(앱이 스스로 확인)일 때는 새 버전이 있을 때만 창을 띄운다
  async function check({ auto = false } = {}) {
    if (busy) { progress?.focus(); return false; }
    busy = true;
    try {
      let result;
      try {
        result = await updater.checkForUpdates();
        if (!result) throw new Error('설치된 앱에서만 확인할 수 있습니다.');
      } catch (e) {
        if (!auto) await ask({ type: 'error', message: '업데이트를 확인하지 못했습니다.', detail: `인터넷 연결을 확인하고 다시 시도해 주세요.\n\n${reason(e)}` });
        return false;
      }
      if (!result.isUpdateAvailable) {
        if (!auto) await ask({ message: '최신 버전입니다.', detail: `현재 버전: ${version}` });
        return true;
      }
      const latest = result.updateInfo.version;
      if (auto && skipped() === latest) return true;
      const { response } = await ask({
        type: 'question', buttons: ['예', '아니오'], defaultId: 0, cancelId: 1,
        message: `새 버전(${latest})이 있습니다.\n지금 업데이트할까요?`,
        detail: `현재 버전: ${version}\n내려받은 뒤 메모를 저장하고, 설치가 끝나면 다시 켜집니다.`,
      });
      if (response !== 0) { skip(latest); return true; }
      try {
        if (!(await download(latest, result.cancellationToken))) return true;
        if (!save()) {
          await ask({ type: 'error', message: '메모를 저장하지 못해 업데이트를 멈췄습니다.', detail: '저장 문제를 해결한 뒤 다시 시도해 주세요.' });
          return true;
        }
        install();
      } catch (e) {
        const { response: open } = await ask({
          type: 'error', buttons: ['예', '아니오'], defaultId: 0, cancelId: 1,
          message: '업데이트하지 못했습니다.\n직접 내려받는 페이지를 열까요?', detail: `지금 버전은 그대로 쓸 수 있습니다.\n\n${reason(e)}`,
        });
        if (open === 0) await openPage(RELEASE_PAGE);
      }
      return true;
    } finally {
      busy = false;
    }
  }

  return { check };
}

module.exports = { createUpdates, RELEASE_PAGE };
