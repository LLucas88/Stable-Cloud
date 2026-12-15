// Do not forward provider response bodies: they can contain keys or account data.
// Keep actionable permanent failures distinct from retryable service outages.
export function upstreamError(status: number) {
  if (status === 402) return { status: 402, code: 'upstream_insufficient_balance', message: '模型供应商余额不足或付款受限（上游 HTTP 402）。请联系网关管理员检查供应商账户；这不是 Stable 账号额度不足，重复请求无法解决。' };
  if (status === 401 || status === 403) return { status: 502, code: 'upstream_authentication_failed', message: `模型供应商凭据或权限异常（上游 HTTP ${status}）。请联系网关管理员检查模型连接配置。` };
  if (status === 404) return { status: 502, code: 'upstream_model_not_found', message: '模型供应商接口或模型不存在（上游 HTTP 404）。请联系网关管理员检查模型连接配置。' };
  if ([400, 413, 422].includes(status)) return { status, code: 'upstream_invalid_request', message: `模型供应商拒绝请求参数（上游 HTTP ${status}）。请检查请求内容，勿原样重复请求。` };
  return { status: status === 429 ? 503 : 502, code: 'upstream_error', message: `模型服务拒绝或未完成本次请求（上游 HTTP ${status}）。` };
}
