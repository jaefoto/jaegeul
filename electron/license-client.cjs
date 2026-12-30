'use strict';
// 이 앱은 제품키나 승인 없이 연다. main.cjs가 창을 만든 뒤 열 문서를 전달하는 순서만 맞춘다.
function createLicenseClient({ onState = () => {} }) {
  return { allows: () => true, start() { onState({ status: 'active' }); }, dispose() {} };
}
module.exports = { createLicenseClient };
