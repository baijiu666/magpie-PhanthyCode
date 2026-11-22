// src/http.mjs —— 插件共享的请求外壳：请求头 / 超时 / 错误出口
//
// 这里只放与厂商无关的协议工具。上游地址、鉴权方式和业务码仍留在各插件的 api.mjs。

import os from "node:os"

import { isAccountDisabled, isModelUnserved } from "./status.mjs"

/**
 * 错误码词表：status 决定宿主如何分流，code 供程序判断，message 给人看。
 *
 * **唯一真源是 `ERROR-CODES.md §3`**（v1.2）。这里的键必须与那份文档一一对应：
 *   · `quota_exhausted` / `plan_required`（402 / 套餐类 403）已在 §3 登记（v1.1）
 *   · `account_disabled`（403 账号被服务端禁用）在 §3 登记（v1.2）
 *   · `device_binding_conflict`（409 账号级设备绑定）同样在 §3 登记（v1.1）
 * 加码要改那份文档 + 这份表 + `scripts/check-error-codes.mjs`（它直接从本文件读词表）。
 */
export const CODES = Object.freeze({
  signInRequired: "sign_in_required", // 401 没凭据 / 从未登录
  sessionExpired: "session_expired", // 401 凭据失效
  auditBlocked: "audit_blocked", // 400 内容被风控拦
  invalidRequest: "invalid_request", // 400 参数不合法
  modelNotFound: "model_not_found", // 404 只搁置这个模型
  concurrencyConflict: "concurrency_conflict", // 409
  deviceBindingConflict: "device_binding_conflict", // 409 账号级设备绑定（终态）
  quotaExhausted: "quota_exhausted", // 402 额度用尽（不杀账号、不重试）
  planRequired: "plan_required", // 403 套餐到期 / 未订阅
  accountDisabled: "account_disabled", // 403 账号被服务端禁用 / 冻结（重登无用）
  rateLimited: "rate_limited", // 429
  upstreamUnavailable: "upstream_unavailable", // 503 上游 5xx
  upstreamTimeout: "upstream_timeout", // 504 超时 / 流被截断
  upstreamError: "upstream_error", // 502 默认桶
  internalError: "internal_error", // 502 插件自己的 bug
  notImplemented: "not_implemented", // 501 不支持的端点 / 能力
})

/** 词表允许的取值集合（脚本与测试共用） */
export const CODE_VALUES = Object.freeze(Object.values(CODES))

/**
 * 官方桌面端 2.51.0 的两条 User-Agent。
 *
 * 数据面 / 注册 / 换票（sidecar `FtK`）：
 *   `User-Agent: phanthy-code-cli/${APP_VERSION}`，APP_VERSION = 2.51.0。
 *
 * 推理面（sidecar 的 Anthropic client `jR()`）：
 *   `claude-cli/${Kr} (${USER_TYPE}, ${ENTRYPOINT})`，`Kr = "2.1.92"`，
 *   `USER_TYPE = external`、`ENTRYPOINT = cli`。
 *
 * 旧值 `Bun/1.3.14` 是 2.48.0 时期**注册请求**的实测值（Bun 运行时默认 UA），
 * 不是 2.51.0 的 sidecar 路径。2.51.0 起两条路径分别用上面两个 UA；混用会被
 * 网关按「非当前官方客户端」处理（旧版 `phanthy-code-cli/2.1.0` 曾命中
 * `403 TM.00000001`，所以这里必须带 2.51.0 版本号）。
 *
 * 判据：`node scripts/check-ua.mjs` 退出 0 **且** `tests/loader-ua.test.mjs`
 * 断言注入的 `magpie/x` 不会出现在 `fetchImpl` 收到的 init 里。
 */
export const OFFICIAL_DATA_UA = "phanthy-code-cli/2.51.0"

/** 推理面 UA（sidecar Anthropic client，见上） */
export const OFFICIAL_INFERENCE_UA = "claude-cli/2.1.92 (external, cli)"

/** 兼容旧引用：数据面 UA */
export const OFFICIAL_UA = OFFICIAL_DATA_UA

/** 官方桌面端在同一批请求里带的来源标记（同一处二进制证据） */
export const OFFICIAL_CLIENT_SOURCE = "desktop"

/**
 * 官方桌面端版本 —— 注册 body 的 `version` 和 `x-phanthy-client-version` 都用它。
 *
 * 2026-11-12 的桌面端是 **2.51.0**（`PhanthyWork.exe` 文件版本 / `Mo()` 的
 * `return "2.51.0"`）。旧值 2.48.0 已经落后两个小版本：服务端把「来源=桌面端
 * 但版本对不上」的客户端当异常，风控会记账。
 *
 * ⚠ 它**不是**插件版本（package.json 是 0.2.x）；改它等于冒充另一个桌面端版本，
 *   官方发新版要跟着改。
 */
export const OFFICIAL_APP_VERSION = "2.51.0"

/**
 * 官方桌面端 2.51.0 的 `x-phanthy-cli-device` 设备指纹头。
 *
 * sidecar 静态反编译（`claude-sidecar.exe`，2026-11-12）：
 *
 *   base64url(JSON.stringify({
 *     version: 1, platform, arch, osRelease, cliVersion,
 *     ipCandidates: [IPv4…],
 *   }))
 *
 * 服务端「用量」页的 **来源 / OS** 两列就是由它和 `x-phanthy-client-source`
 * 推导的。插件以前只发 `x-phanthy-client-source: desktop`、不发这个头：
 * 服务端看到「桌面端但没有 OS」的异常组合，风控/封号会把它算进去。
 *
 * 字段与官方客户端保持一致；`ipCandidates` 是本机 IPv4 候选地址（官方同样采集），
 * 不含任何对话内容。测试可注入 platform/arch/release/interfaces 固定输出。
 *
 * @param {{platform?: string, arch?: string, release?: string, interfaces?: object}} [options]
 * @returns {string} base64url(JSON)
 */
export function officialDeviceHeader({
  platform = process.platform,
  arch = process.arch,
  release = os.release(),
  interfaces = os.networkInterfaces(),
} = {}) {
  let ipCandidates = []
  try {
    ipCandidates = Object.values(interfaces ?? {})
      .flatMap((rows) => rows ?? [])
      .filter((row) => row?.family === "IPv4")
      .map((row) => row.address)
  } catch {
    // 网卡枚举失败不是请求错误：空数组比整条请求失败好
  }
  return Buffer.from(
    JSON.stringify({
      version: 1,
      platform: String(platform ?? ""),
      arch: String(arch ?? ""),
      osRelease: String(release ?? ""),
      cliVersion: OFFICIAL_APP_VERSION,
      ipCandidates,
    }),
    "utf8",
  ).toString("base64url")
}

let cachedDeviceHeader

/** 进程内只算一次设备指纹（网卡枚举不便宜，且运行期不会变） */
export function defaultDeviceHeader() {
  cachedDeviceHeader ??= officialDeviceHeader()
  return cachedDeviceHeader
}

/**
 * 构造公共请求头。UA 默认取 {@link OFFICIAL_UA}；调用方可用 extra 显式覆盖任意默认值。
 *
 * @param {Record<string, string>} [extra] 额外请求头，同名项优先
 * @returns {Record<string, string>}
 */
export function baseHeaders(extra = {}) {
  return {
    "user-agent": OFFICIAL_UA,
    "x-app": "cli",
    "x-phanthy-client-source": OFFICIAL_CLIENT_SOURCE,
    "x-phanthy-client-version": OFFICIAL_APP_VERSION,
    "x-phanthy-cli-device": defaultDeviceHeader(),
    accept: "application/json",
    ...extra,
  }
}

/**
 * 构造带 UTF-8 JSON Content-Type 的 Response。
 *
 * @param {*} body 可 JSON 序列化的响应体
 * @param {number} [status] HTTP 状态码
 * @param {HeadersInit} [headers] 额外响应头，同名项优先
 * @returns {Response}
 */
export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

/**
 * 构造 OpenAI 形状的 JSON 错误响应，并携带宿主需要的状态与登录提示。
 *
 * @param {*} message 错误说明；空值使用默认文案
 * @param {number} status HTTP 状态码，决定宿主换号 / 换模型 / 退避
 * @param {string} code CODES 中的错误码
 * @param {HeadersInit & {signIn?: string}} [extra] 额外响应头与登录提示
 * @returns {Response}
 */
export function errorResponse(message, status, code, extra = {}) {
  const text = String(message ?? "").trim() || "上游没有返回内容"
  const { signIn, ...headers } = extra
  return jsonResponse(
    { error: { message: text, type: code, code, status } },
    status,
    signIn ? { "x-magpie-sign-in": signIn, ...headers } : headers,
  )
}

/**
 * 构造上游业务异常；status 为真值时附加到 Error 上。
 *
 * @param {*} message 异常说明
 * @param {number} [status] 上游 HTTP 状态码
 * @returns {Error & {status?: number}}
 */
export function upstreamError(message, status = 0) {
  const error = new Error(String(message ?? ""))
  if (status) error.status = status
  return error
}

/**
 * 尽量读取响应体：JSON 原样解析，非 JSON 放入 _text，空体或读取失败返回 {}。
 *
 * @param {Response} response 待读取的响应
 * @returns {Promise<*>}
 */
export async function readBody(response) {
  try {
    const text = await response.text()
    if (!text) return {}
    try {
      return JSON.parse(text)
    } catch {
      return { _text: text }
    }
  } catch {
    return {}
  }
}

/**
 * 从常见错误字段或 HTML 原文中提取简短说明，结果最多 400 个字符。
 *
 * @param {*} body readBody 的结果或任意错误体
 * @returns {string}
 */
export function errorText(body) {
  if (body == null) return ""
  if (typeof body === "string") return body.slice(0, 400)
  const parts = []
  for (const key of ["errmsg", "message", "msg", "error_description", "error", "detail", "code"]) {
    const v = body[key]
    if (v == null || v === "") continue
    parts.push(typeof v === "object" ? JSON.stringify(v) : String(v))
  }
  if (!parts.length && body._text) {
    parts.push(String(body._text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300))
  }
  return parts.join(" · ").slice(0, 400)
}

/**
 * 只读响应体前 `limit` 字节，读够就 cancel。
 *
 * 用于 403 的 `request_not_authorized` 窥探：错误体可能很大，旧实现
 * `clone().arrayBuffer()` 会整包读进内存再截断。传 `res.clone()` 进来，
 * 原响应不被消费。
 *
 * @param {Response} res
 * @param {number} [limit]
 * @returns {Promise<string>}
 */
export async function readPrefix(res, limit = 65_536) {
  const max = Number(limit)
  if (!res?.body || !Number.isFinite(max) || max <= 0) return ""
  let reader
  try {
    reader = res.body.getReader()
  } catch {
    return ""
  }
  const chunks = []
  let total = 0
  try {
    while (total < max) {
      const { done, value } = await reader.read()
      if (done) break
      const buf = Buffer.from(value)
      const take = Math.min(buf.length, max - total)
      if (take > 0) chunks.push(buf.subarray(0, take))
      total += take
      if (take < buf.length) break
    }
  } catch {
    // 读失败按已读到的前缀继续；调用方只做正则匹配
  } finally {
    // 不 await cancel：clone() 是 tee，取消一个分支可能等另一分支被消费；
    // 调用方通常只关心前缀，原响应还要继续读。
    try {
      void reader.cancel().catch(() => {})
    } catch {}
  }
  return Buffer.concat(chunks).toString("utf8")
}

/**
 * 选择请求取消信号：调用方 signal 优先，否则在 timeoutMs 为正数时创建超时信号。
 *
 * @param {AbortSignal} [signal] 调用方提供的信号
 * @param {number} [timeoutMs] 超时毫秒数
 * @returns {AbortSignal | undefined}
 */
export function abortSignal(signal, timeoutMs) {
  if (signal) return signal
  return Number(timeoutMs) > 0 ? AbortSignal.timeout(timeoutMs) : undefined
}

/**
 * 计算 429 后的等待毫秒数：Retry-After 支持秒数或 HTTP-date。
 * 缺省退避为 5s → 20s → 20s；所有结果钳制在 1–60 秒，避免立即重试或无限等待。
 *
 * @param {Response} response 上游响应
 * @param {number} [attempt] 从 0 开始的第几次等待
 * @param {{now?: () => number}} [options] 可注入当前时间，便于测试 HTTP-date
 * @returns {number}
 */
export function retryAfter(response, attempt = 0, { now = Date.now } = {}) {
  const header = response?.headers?.get?.("retry-after")
  const seconds = header == null
    ? NaN
    : /^\d+$/.test(header.trim())
      ? Number(header)
      : (Date.parse(header) - now()) / 1000
  const fallback = [5000, 20_000][attempt] ?? 20_000
  return Math.min(60_000, Math.max(1000, Number.isFinite(seconds) ? seconds * 1000 : fallback))
}

/**
 * 判断上游 401 / 403 是否明确表示登录失效。
 *
 * 401 的纯模型错误不杀账号；401 同时提到鉴权时仍算失效。
 * 403 只有出现明确登录文本才算失效，模型无权限和 bot 拦截都不算。
 *
 * @param {number|string} status 上游 HTTP 状态码
 * @param {*} body readBody 的结果或任意错误体
 * @returns {boolean}
 */
export function isLoginBroken(status, body) {
  const text = errorText(body).toLowerCase()
  // 账号被禁用 / 冻结**不是**登录过期：重登不会恢复，宿主也不该把账号摘掉后再让用户
  // 反复登录（网页登录页只会一直显示「此账户已被禁用」）。改写后的状态是 403 + kept。
  if (isAccountDisabled(text)) return false
  if (Number(status) === 401) {
    const authish = /token|key|session|login|登录/.test(text)
    if (authish) return true
    return !isModelUnserved(text)
  }
  if (Number(status) === 403) return /not_logged_in|login|session|csrf|登录|未登录/.test(text)
  return false
}
