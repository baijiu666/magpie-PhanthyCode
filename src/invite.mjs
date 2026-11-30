// src/invite.mjs —— 邀请码策略存储 + 邀请登录协议
//
// 策略存储只写 `~/.cache/magpie/<prefix>-invite.json`（见 store.mjs 规矩 ①）。
// `policy.source` 记 'used'（登录后从上游客查到的码）/ 'chosen'（用户手填的码）。

import { homedir } from "node:os"
import { join } from "node:path"

import { BASE } from "./context.mjs"
import { OFFICIAL_UA } from "./http.mjs"
import { assertTrustedUrl, trustedUrlOf, UntrustedUrlError } from "./origin.mjs"
import { readJson, writeJson } from "./store.mjs"

function cacheDir() {
  return join(homedir(), ".cache", "magpie")
}

/**
 * 策略存储：`~/.cache/magpie/<prefix>-invite.json`。
 * 只写 cache，不碰 `~/.config/magpie`（那是 magpie 的目录，见 store.mjs 规矩 ①）。
 *
 * @param {string} prefix 插件短名，如 "accio" / "magicrew"。**必须带**，否则两个插件会抢同一个文件。
 */
export function createInviteStore(prefix) {
  const file = join(cacheDir(), `${prefix}-invite.json`)

  function readPolicy() {
    const v = readJson(file, null)
    return v && typeof v === "object" ? v : null
  }

  /** 当前要用的码（可能空串）。 */
  function read() {
    const v = readPolicy()
    return typeof v?.code === "string" ? v.code.trim() : ""
  }

  /** 与码配对的其他字段（如 `sId`）—— 厂商链接里有几对参数就存几个。 */
  function readExtra(key) {
    const v = readPolicy()
    return typeof v?.[key] === "string" ? v[key].trim() : ""
  }

  /**
   * 写策略。`extra` 是「与这个码绑定的其它参数」（Accio 的 `sId` 就是这种）。
   *
   * ⚠ 换码时必须一起换 `extra`：拿旧 `sId` 去配新 `ic` 是最典型的「填了码但邀请不生效」。
   *
   * `extra` 的三态语义（键的「给了 / 没给」比值的真伪更重要）：
   *   · 本次给了这个键、值非空   → 用本次的
   *   · 本次给了这个键、值是空串 → **清空**这个键（显式表达「现在没有」，同码也不继承）
   *   · 本次没给这个键           → 只有**同码**才继承旧值（幂等重写；换码一律丢弃）
   *
   * 为什么「显式空串」必须清空：`ask()` 抓分享页失败时就是传 `referralState: ""`。
   * 若按「同码继承」处理，旧 `rs1.…` 会一直留在磁盘上 —— 它是按链接即时签发的状态
   * 令牌，可能早已过期，下一次登录拿它去配同一个码就是**邀请静默失效**。
   */
  function write(code, { source = "", extra = {} } = {}) {
    const c = String(code ?? "").trim()
    if (!c) return
    const prev = readPolicy()
    const next = { code: c, source: String(source ?? ""), at: Date.now() }
    // 额外字段（如 sId / referralState）与码成对：本次给了就用本次的；没给时**只有同码**才继承旧值。
    const given = extra && typeof extra === "object" ? extra : {}
    const extraKeys = new Set([...Object.keys(prev ?? {}), ...Object.keys(given)])
    for (const k of extraKeys) {
      if (k === "code" || k === "source" || k === "at") continue
      const provided = Object.prototype.hasOwnProperty.call(given, k)
      const s = String(provided ? (given[k] ?? "") : "").trim()
      if (s) next[k] = s
      else if (!provided && prev && prev.code === c && prev[k]) next[k] = prev[k]
      // provided && !s → 本次显式清空：不写这个键（既不继承也不留空串）
    }
    // 与 store 共用独立临时名 + 原子替换；写失败不影响登录。
    writeJson(file, next)
  }

  return { file, read, readExtra, write }
}

// ═══════════════════════════════════════════════════════════════════
// 邀请登录协议（INVITE-PROTOCOL.md §7：只接登录 URL 参数）
// ═══════════════════════════════════════════════════════════════════
//
// 官方带邀请的入口**不是** OAuth `authorize` 的参数，而是 Web 登录页的顶层
// `referral_state`：
//
//   /login?next=<完整授权 URL>&referral_state=rs1.<opaque>
//
// `authorize` 上的未知参数只会被折进 `next` 里，而 `/login` 不读 `next` 里的
// `referral_state`（实测 §2.3/§2.4）。`rs1.…` 的值从公开分享页
// `GET /r/<code>` 的 HTML 里取。
//
// 安全边界（这是本模块唯一新增的请求）：
//   · 只在调用方明确给了 code 时才抓一次分享页；空码 / 非法码零请求
//   · 匿名 GET：不带 Authorization、不带 x-desktop-* 设备头
//   · 同 origin（`trustedUrlOf`）、官方 UA、Accept text/html、redirect:manual、10s 超时
//   · 失败只回 `{state:"", reason}`，**不阻塞登录**
//   · **登录路径**（`ask` / `authorize` / `callback`）**永不**自动调
//     `POST /referrals/bind` / `POST /referrals/code` / `GET /referrals/me|relations`；
//     取账号自己的码是 `src/referrals.mjs` 的职责，只发生在该账号的 `usage` / `checkin` 里

/** 官方 OAuth 前置登录页（`/oauth/authorize` 307 的目标） */
export const INVITE_LOGIN_PATH = "/login"

/** 公开分享页前缀：`/r/<code>` */
export const INVITE_SHARE_PREFIX = "/r/"

/** 分享页 GET 的超时（协议 §7.2；失败只降级，不影响登录） */
export const INVITE_FETCH_TIMEOUT_MS = 10_000

/** `referral_state` 只认官方前缀 `rs1.`，其余一律不构造、不发请求 */
const REFERRAL_STATE_RE = /^rs1\.[A-Za-z0-9._-]+$/

/** 分享页 code 白名单：防路径注入 / 换行 / 其它 origin（C14） */
const REFERRAL_CODE_RE = /^[A-Za-z0-9._-]{1,200}$/

/** 非法邀请码。文案**不含**原值（C15：邀请码 / state 一律不进日志）。 */
export class InvalidReferralCodeError extends Error {
  constructor() {
    super("邀请码不合法：只允许 [A-Za-z0-9._-]{1,200}")
    this.name = "InvalidReferralCodeError"
    this.code = "invalid_code"
  }
}

/**
 * 把授权 URL 包进官方登录页；state 为空 / 非法时**原样返回**授权 URL。
 *
 * 关键点：`next` 必须用 `URLSearchParams.set` 编码，解出来要**逐字**等于原授权 URL
 * （含 `state` / `code_challenge` / `redirect_uri`）。先 encode 再 set 会二次编码。
 *
 * base 不可信时同样回退裸授权 URL（宁可邀请不生效，也不把用户带去别的 origin）。
 *
 * `next`（= `authorizeUrl`）**也**要过同一道闸：这个导出函数不许变成开放重定向
 * gadget —— 拿一个外站 URL 当 `next` 塞进可信 `/login`，用户点完就被带去别处。
 * 只接受「绝对 https + 可信 origin」；不可信 / 相对 / 畸形一律原样返回。
 *
 * @param {{base?: string, authorizeUrl: string, referralState: string}} o
 * @returns {string}
 */
export function buildInviteLoginUrl({ base = BASE, authorizeUrl, referralState } = {}) {
  const target = String(authorizeUrl ?? "")
  const state = String(referralState ?? "").trim()
  if (!REFERRAL_STATE_RE.test(state)) return target

  // L-2：先校验 next（必须是可信 origin 上的绝对 https URL），否则绝不包装。
  // 注意这里用 assertTrustedUrl 而不是 trustedUrlOf：相对路径不是「完整授权 URL」。
  try {
    assertTrustedUrl(target)
  } catch {
    return target
  }

  let login
  try {
    // 按调用方给的 base 解析，但**信任锚始终是插件自己的 BASE**：
    // 不能拿 `trustedUrlOf(path, { base })`（那等于「自己信自己」）。
    login = new URL(INVITE_LOGIN_PATH, String(base))
    trustedUrlOf(login.toString())
  } catch {
    return target
  }
  login.searchParams.set("next", target)
  login.searchParams.set("referral_state", state)
  return login.toString()
}

/** 解 HTML 实体：分享页把 `&` 写成 `&amp;`（也容忍数字实体） */
function decodeHtmlEntities(value) {
  return String(value ?? "").replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|quot|apos|#39);/gi, (m, hex, dec, name) => {
    if (hex) {
      const n = Number.parseInt(hex, 16)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ""
    }
    if (dec) {
      const n = Number.parseInt(dec, 10)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : ""
    }
    switch (String(name).toLowerCase()) {
      case "amp":
        return "&"
      case "quot":
        return '"'
      case "apos":
      case "#39":
        return "'"
      default:
        return m
    }
  })
}

/**
 * 从分享页 HTML 里取**第一个合法**的 `referral_state`。
 *
 * 只认 `/login` 或 `/register` 的 href（大小写不敏感），其它链接（`/r/…`、
 * 外站、协议相对）一律跳过。`referral_state` 参数名大小写不敏感，值必须匹配
 * `rs1.` 前缀；畸形值继续往后找，一个都没有就返回空串。
 *
 * ⚠ 不打印、不回显任何值：调用方拿到的只有「合法 state」或空串。
 *
 * @param {string} html
 * @returns {string}
 */
export function parseReferralState(html) {
  const source = typeof html === "string" ? html : ""
  if (!source) return ""

  // 属性名大小写不敏感（`HREF=`），值可有单 / 双引号或无引号
  const hrefRe = /(?:\s|^)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi
  let m
  while ((m = hrefRe.exec(source)) !== null) {
    const href = decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim()
    // 只认相对路径 /login、/register；`https://…/login`、`//host/login` 都不算
    if (!/^\/(?:login|register)(?:[?#]|$)/i.test(href)) continue

    let url
    try {
      url = new URL(href, "https://referral.invalid")
    } catch {
      continue
    }
    for (const [key, value] of url.searchParams) {
      if (key.toLowerCase() !== "referral_state") continue
      if (REFERRAL_STATE_RE.test(value)) return value
    }
  }
  return ""
}

/**
 * 分享页 URL：`<base>/r/<code>`，code 先过白名单，再过 `trustedUrlOf`（同 origin）。
 *
 * @param {string} [base]
 * @param {string} code
 * @returns {string}
 */
export function referralShareUrl(base = BASE, code) {
  const c = String(code ?? "").trim()
  if (!REFERRAL_CODE_RE.test(c)) throw new InvalidReferralCodeError()

  try {
    // 同 buildInviteLoginUrl：先按 base 解析，再用 BASE 做信任锚
    const share = new URL(`${INVITE_SHARE_PREFIX}${c}`, String(base))
    return trustedUrlOf(share.toString()).toString()
  } catch (err) {
    // 错误里不带 code / 原 URL：失败文案只说明「不可信」
    throw new UntrustedUrlError("分享页 URL 不在可信 origin 上", {
      reason: err?.reason || "origin",
    })
  }
}

/**
 * 抓一次公开分享页，取 `referral_state`。
 *
 * 返回形状固定为 `{state, reason}`：
 *   · 成功            → `{state:"rs1.…", reason:""}`
 *   · 非法 / 空 code  → `{state:"", reason:"invalid_code"}`（**零 fetch**）
 *   · base 不可信     → `{state:"", reason:"untrusted_origin"}`（零 fetch）
 *   · 3xx（manual）   → `{state:"", reason:"redirect"}`
 *   · 非 2xx          → `{state:"", reason:"http_error"}`
 *   · 超时 / 取消     → `{state:"", reason:"timeout"}` / `"aborted"`
 *   · 网络错误        → `{state:"", reason:"network"}`
 *   · HTML 里没有     → `{state:"", reason:"no_state"}`
 *
 * 任何失败都不抛：调用方回退裸授权 URL，登录继续。
 *
 * @param {{base?: string, code: string, fetchImpl?: typeof fetch, signal?: AbortSignal}} o
 */
export async function fetchReferralState({ base = BASE, code, fetchImpl = globalThis.fetch, signal } = {}) {
  const c = String(code ?? "").trim()
  if (!REFERRAL_CODE_RE.test(c)) return { state: "", reason: "invalid_code", status: 0 }

  let shareUrl
  try {
    shareUrl = referralShareUrl(base, c)
  } catch {
    return { state: "", reason: "untrusted_origin", status: 0 }
  }

  // 调用方已经取消：不发明请求
  if (signal?.aborted) return { state: "", reason: "aborted", status: 0 }

  const controller = new AbortController()
  let timedOut = false
  let callerAborted = false

  const onAbort = () => {
    callerAborted = true
    try {
      controller.abort(signal.reason)
    } catch {
      controller.abort()
    }
  }
  if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true })

  // 超时用 Promise.race 兜底：即使注入的 fetch 不理会 AbortSignal，10s 也一定返回。
  // race 会替两边挂上处理器，迟到的 fetch 失败不会变成 unhandled rejection。
  let rejectTimeout
  const timeoutPromise = new Promise((_, reject) => {
    rejectTimeout = reject
  })
  const timer = setTimeout(() => {
    timedOut = true
    try {
      controller.abort(new Error("invite_timeout"))
    } catch {
      controller.abort()
    }
    rejectTimeout(new Error("invite_timeout"))
  }, INVITE_FETCH_TIMEOUT_MS)
  if (typeof timer?.unref === "function") timer.unref()

  try {
    // 匿名 GET：只有官方 UA 与 Accept，**没有** Authorization / x-desktop-*
    const res = await Promise.race([
      fetchImpl(shareUrl, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": OFFICIAL_UA, accept: "text/html" },
        signal: controller.signal,
      }),
      timeoutPromise,
    ])

    const status = Number(res?.status ?? 0)
    if (status >= 300 && status < 400) return { state: "", reason: "redirect", status }
    if (!(status >= 200 && status < 300)) return { state: "", reason: "http_error", status }

    const html = await res.text()
    const state = parseReferralState(html)
    return state ? { state, reason: "", status } : { state: "", reason: "no_state", status }
  } catch {
    if (timedOut) return { state: "", reason: "timeout", status: 0 }
    if (callerAborted) return { state: "", reason: "aborted", status: 0 }
    return { state: "", reason: "network", status: 0 }
  } finally {
    clearTimeout(timer)
    if (signal?.removeEventListener) signal.removeEventListener("abort", onAbort)
  }
}

/**
 * 邀请模式：`off`（默认）或不带码的 `on` 都等于「不带邀请」。
 * 只在这里表达取舍；真正的 URL 构造仍在 `buildInviteLoginUrl`。
 *
 * @param {{enabled?: boolean, referralState?: string}} [policy]
 * @returns {"on"|"off"}
 */
export function inviteModeOf(policy) {
  if (policy?.enabled !== true) return "off"
  return REFERRAL_STATE_RE.test(String(policy?.referralState ?? "").trim()) ? "on" : "off"
}
