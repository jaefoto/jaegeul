'use strict';
const { feedbackUrl } = require('../product.json');
// 이 앱은 제품키나 승인 없이 연다. main.cjs가 창을 만든 뒤 열 문서를 전달하는 순서를 맞추고, 사용자가 보내기를 누른 피드백만 전송한다.
function createLicenseClient({ onState = () => {}, clientInfo, url = feedbackUrl, fetchImpl = fetch }) {
  return {
    allows: () => true, start() { onState({ status: 'active' }); }, dispose() {},
    async sendFeedback(value) {
      if (typeof value?.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(value.requestId) ||
          typeof value.message !== 'string' || !value.message.trim() || Array.from(value.message).length > 2000) {
        throw new Error('피드백은 1~2,000자로 작성해 주세요.');
      }
      const { requestId, message } = value;
      let status;
      try {
        const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, message: message.trim(), clientInfo }) });
        status = response.status;
        const result = status === 200 ? await response.json() : undefined;
        if (result?.status === 'accepted' && result.feedbackId === requestId) return { status: 'accepted', feedbackId: requestId };
      } catch { /* 연결 실패와 잘못된 응답은 아래에서 같은 안내로 알린다. */ }
      throw new Error(status === 429 ? '요청이 많습니다. 잠시 후 다시 보내 주세요.' : '전송을 확인하지 못했습니다. 내용은 유지됩니다. 잠시 후 다시 보내 주세요.');
    },
  };
}
module.exports = { createLicenseClient };
