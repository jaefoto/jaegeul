'use strict';
const product = require('../product.json');

// Unsupported actions stay
// visible and disabled, rather than silently invoking an unrelated command.
function buildMenuTemplate(platform, dispatch) {
  const command = (label, id, accelerator, extra = {}) => ({
    label, id, ...(accelerator ? { accelerator } : {}), ...extra, click: () => dispatch(id),
  });
  const disabled = (label, accelerator) => ({ label, enabled: false, ...(platform === 'darwin' && accelerator ? { accelerator } : {}) });
  const separator = () => ({ type: 'separator' });
  return [
    ...(platform === 'darwin' ? [{ label: product.editor, submenu: [
      command(`${product.editor} 정보`, 'help.about'), command('업데이트 확인…', 'help.checkUpdates'),
      command('피드백 보내기…', 'help.feedback'), separator(),
      { role: 'hide', label: `${product.editor} 가리기` },
      { role: 'hideOthers', label: '기타 가리기' }, { role: 'unhide', label: '모두 보기' },
      separator(), { role: 'quit', label: `${product.editor} 종료` },
    ] }] : []),
    { label: '파일', submenu: [
      command('새 문서', 'file.new', 'CmdOrCtrl+N'), disabled('문서마당...', 'Control+Alt+N'), separator(),
      command('불러오기...', 'file.open', 'CmdOrCtrl+O'),
      command('저장하기', 'file.save', 'CmdOrCtrl+S'),
      command('다른 이름으로 저장하기...', 'file.saveAs', 'CmdOrCtrl+Shift+S'),
      disabled('블록 저장...'), command('PDF로 저장하기...', 'file.exportPdf'), separator(),
      command('편집 용지...', 'page.setup', 'F7'),
      command('인쇄...', 'file.print', 'CmdOrCtrl+P'), separator(),
      command('문서 정보…', 'document.statistics'), disabled('CCL 넣기...'), separator(),
      disabled('최근 사용 문서'), separator(), { role: 'close', label: '문서 닫기', accelerator: 'CmdOrCtrl+W' },
    ] },
    { label: '편집', submenu: [
      command('되돌리기', 'edit.undo', 'CmdOrCtrl+Z'), command('다시 실행', 'edit.redo', 'CmdOrCtrl+Shift+Z'), separator(),
      command('오려 두기', 'edit.cut', 'CmdOrCtrl+X'), command('복사하기', 'edit.copy', 'CmdOrCtrl+C'),
      command('붙이기', 'edit.paste', 'CmdOrCtrl+V'), disabled('골라 붙이기...', 'Alt+CmdOrCtrl+V'), disabled('모양 복사...', 'Alt+C'),
      disabled('붙여넣고 스타일 적용', 'Shift+Alt+CmdOrCtrl+V'), separator(), disabled('지우기', 'CmdOrCtrl+E'), disabled('조판 부호 지우기...'),
      command('모두 선택', 'edit.selectAll', 'CmdOrCtrl+A'), separator(), disabled('글자 바꾸기'), separator(),
      { label: '찾기', submenu: [
        command('찾기', 'edit.find', 'CmdOrCtrl+F'), command('찾아 바꾸기', 'edit.replace', 'CmdOrCtrl+Shift+H'),
        disabled('찾아가기...'), separator(), command('다음 찾기', 'edit.findNext', 'CmdOrCtrl+G'),
        command('이전 찾기', 'edit.findPrevious', 'CmdOrCtrl+Shift+G'),
      ] },
      disabled('정렬...'), separator(), disabled('글쓰기 도구'), disabled('자동 완성'), disabled('받아쓰기 시작…'),
    ] },
    { label: '보기', submenu: [
      { label: '화면 확대/축소', submenu: [
        command('확대', 'view.zoomIn', 'CmdOrCtrl+Plus'), command('축소', 'view.zoomOut', 'CmdOrCtrl+-'),
        command('100%', 'view.zoomReset', 'CmdOrCtrl+0'), separator(),
        command('폭 맞춤', 'view.fitWidth'), command('쪽 맞춤', 'view.fitPage'),
      ] },
      disabled('쪽 윤곽'), separator(),
      { label: '표시/숨기기', submenu: [command('문단 부호', 'view.paragraphMarks'), command('문서 개요', 'view.outline'), command('문서 정보 창', 'view.properties')] },
      disabled('메모'), disabled('한자 발음'), disabled('컬러/회색조'), separator(),
      disabled('도구 상자'), disabled('문서 창'), separator(), { role: 'togglefullscreen', label: '전체 화면' },
    ] },
    { label: '입력', submenu: [
      disabled('도형'), separator(), disabled('그림'), disabled('차트'), disabled('수식...'),
      disabled('기기에서 가져오기'), separator(), disabled('개체'), disabled('캡션 넣기'), separator(),
      disabled('상용구'), disabled('글자 겹치기...'), disabled('주석'), disabled('날짜/시간/파일 이름'),
      disabled('덧말 넣기...'), disabled('문서 끼워 넣기...'), separator(), disabled('문자표...', 'CmdOrCtrl+F10'),
      disabled('한글/한자 변환...'), separator(), disabled('메모'), disabled('상호 참조...'),
      disabled('책갈피...'), disabled('하이퍼링크...'),
    ] },
    { label: '서식', submenu: [
      command('글자 모양...', 'format.font', 'CmdOrCtrl+L'), command('문단 모양...', 'format.paragraph', 'CmdOrCtrl+T'),
      disabled('문단 첫 글자 장식...'), separator(), disabled('문단 번호 모양...'),
      disabled('문단 번호 적용/해제'), disabled('글머리표 적용/해제', 'Control+Shift+Backspace'), separator(), disabled('개요 번호 모양...'),
      disabled('개요 적용/해제'), separator(), disabled('한 수준 증가', 'Control+-'), disabled('한 수준 감소', 'Control+Plus'), separator(), disabled('스타일...', 'F6'),
      command('글씨 크게', 'format.fontSizeIncrease', platform === 'darwin' ? 'CmdOrCtrl+Shift+E' : undefined, { visible: false, acceleratorWorksWhenHidden: true }),
      command('글씨 작게', 'format.fontSizeDecrease', platform === 'darwin' ? 'CmdOrCtrl+Shift+R' : undefined, { visible: false, acceleratorWorksWhenHidden: true }),
    ] },
    { label: '쪽', submenu: [
      command('편집 용지', 'page.setup', 'F7'), disabled('글자 방향 설정...'), disabled('바탕쪽...'), separator(),
      disabled('머리말/꼬리말...'), command('쪽 번호 매기기...', 'page.number'), disabled('새 번호로 시작...'), disabled('감추기...'), separator(),
      command('쪽 나누기', 'insert.pageBreak', platform === 'darwin' ? 'Control+Return' : 'CmdOrCtrl+Return'), disabled('단 나누기', 'Control+Shift+Return'), separator(), disabled('단'), disabled('다단 설정 나누기', 'Control+Alt+Return'),
      disabled('구역 설정...'), disabled('구역 나누기', 'Alt+Shift+Return'), separator(), disabled('원고지...'), disabled('라벨'),
      ...(platform === 'darwin' ? [command('쪽 나누기 (호환)', 'insert.pageBreak', 'CmdOrCtrl+Return', { id: 'insert.pageBreak.compat', visible: false, acceleratorWorksWhenHidden: true })] : []),
    ] },
    { label: '보안', enabled: false, submenu: [
      disabled('문서 암호 설정...'), disabled('문서 암호 변경 및 해제...'), separator(),
      disabled('배포용 문서 암호 변경/해제...'), separator(), disabled('문서 보안 설정...'),
    ] },
    { label: '도구', submenu: [
      disabled('맞춤법...', 'F8'), disabled('빠른 교정'), separator(), disabled('메일 머지'),
      disabled('제목 차례 표시'), disabled('차례 숨기기'), disabled('차례 만들기...'), separator(),
      disabled('교정 부호'), separator(), disabled('사용자 설정...'), disabled('스킨 설정...'), separator(),
    ] },
    { label: '표', submenu: [
      { label: '표', submenu: [command('표 만들기', 'insert.table')] }, disabled('차트 만들기'), separator(),
      disabled('표/셀 속성'), disabled('셀 테두리/배경'), separator(), disabled('표 나누기'), disabled('표 붙이기'), separator(),
      { label: '줄/칸 추가하기...', submenu: [command('아래에 행 추가', 'table.addRow'), command('오른쪽에 열 추가', 'table.addColumn')] },
      { label: '줄/칸 지우기...', submenu: [command('행 지우기', 'table.deleteRow'), command('열 지우기', 'table.deleteColumn'), command('표 지우기', 'table.delete')] },
      separator(), disabled('셀 나누기...'), disabled('셀 합치기'), separator(), disabled('셀 높이를 같게'), disabled('셀 너비를 같게'),
      separator(), disabled('표 뒤집기...'), separator(), disabled('블록 계산식'), disabled('쉬운 계산식'), disabled('계산식...'),
    ] },
    { label: '창', submenu: [{ role: 'minimize', label: '최소화' }, { role: 'front', label: '맨 앞으로' }] },
    { label: '도움말', submenu: [
      command('도움말', 'help.shortcuts'), separator(), command(`${product.editor} 정보`, 'help.about'),
      command('도움말 (호환)', 'help.shortcuts', 'F1', { id: 'help.shortcuts.compat', visible: false, acceleratorWorksWhenHidden: true }),
    ] },
  ];
}

module.exports = { buildMenuTemplate };
