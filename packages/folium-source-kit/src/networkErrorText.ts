// packages/folium-source-kit/src/networkErrorText.ts
// 网络错误文字的识别：上游 request 把网络错误 reject 成普通对象并丢掉 err.code 时，按 Node 的错误文字认。

// Node 里 code 为 ECONNRESET 的几种 message：读时被重置、对端直接挂断、TLS 握手前被断开。
const CONNECTION_RESET_PATTERN = /ECONNRESET|socket hang up|socket disconnected before secure TLS connection/i;

// 请求没拿到任何 HTTP 响应的几类网络层失败：被重置、超时、拒绝连接、DNS 失败、路由不可达、写到已关闭的连接。
const NETWORK_FAILURE_PATTERN = /ECONNRESET|socket hang up|socket disconnected before secure TLS connection|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|timeout of \d+ms exceeded/i;

const toMessageText = (text: unknown): string => {
    if (typeof text === 'string') return text;
    if (text instanceof Error) return text.message;
    if (typeof text === 'number' || typeof text === 'boolean') return String(text);
    return '';
};

/** 错误文字是否表示连接被对端重置。 */
export const isConnectionResetMessage = (text: unknown): boolean => CONNECTION_RESET_PATTERN.test(toMessageText(text));

/** 错误文字是否表示网络层失败（没有拿到 HTTP 响应）；这类失败换个时刻重发往往就能成功。 */
export const isNetworkFailureMessage = (text: unknown): boolean => NETWORK_FAILURE_PATTERN.test(toMessageText(text));
