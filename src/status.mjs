// 把上游错误状态翻译成宿主能够正确处理的状态，同时保留请求本身的错误语义

/** 账户余额或配额已经不足 */
const MONEY =
  /(?:积分|点数|余额|额度|配额|钱包)[^。．!！\n]{0,10}(?:不足|用尽|耗尽|不够|已用完|为零|为 ?0)|(?:不足|用尽|耗尽|不够)[^。．!！\n]{0,6}(?:积分|点数|余额|额度)|欠费|请充值|需要充值|充值通道|充值后|insufficient\s+(?:credit|credits|balance|funds?|points?|quota)|(?:credit|credits|balance|funds?|points?|quota)\s+(?:is\s+|are\s+)?(?:insufficient|exhausted|empty|zero|too\s+low)|out\s+of\s+(?:credits?|funds?|points?|balance|quota)|no\s+(?:credits?|balance|quota)(?:\s+(?:left|remaining))?|insufficient_quota|exceeded\s+your\s+current\s+quota/i

/**
 * 上游用下划线拼的业务码（`insufficient_credits`、`model_not_allowed`）不会被
 * `\s+` 正则命中 —— 单独一组，别把它们漏进「参数错误」。
 */
const NO_CREDITS = /insufficient_credits|out\s+of\s+credits|credits\s+exhausted/i

/**
 * **模型不在当前账号的套餐内** —— 与「积分用尽」是两件事。
 *
 * 官方桌面端 2026-11 的判据（`App-Y9eSJNhB.js`）：
 *   `/model_not_allowed|not allowed for this plan/` → 切回默认模型，提示「不在你的套餐内」；
 *   `402 && businessErrorCode !== "insufficient_credits"` → 同样按套餐处理。
 *
 * 插件把这类错误原样透传时的后果：magpie 看到 402 就当**整个账号**没额度，
 * 可钱包里明明还有积分 —— 用户看到的正是「积分到账但模型仍不可用」。
 * 所以先判它，再判余额；词表里它只能落 404（只搁置这个模型）。
 */
const MODEL_ENTITLEMENT =
  /model_not_allowed|model_not_entitled|not\s+(?:allowed|permitted)\s+for\s+(?:this|your)\s+plan|not\s+in\s+(?:your|the)\s+plan|不在(?:你的|当前)?套餐内|(?:该|此)?模型[^。．!！\n]{0,12}套餐/i

/** 账号没有可用套餐（到期 / 未订阅）—— 也不是积分用尽，按词表落 403 */
const PLAN_REQUIRED =
  /missing_or_expired_plan|\bplan_required\b|no\s+active\s+plan|not\s+subscribed|subscription\s+required|missing_entitlement|套餐(?:已)?到期|未订阅|无可用套餐/i

/**
 * **账号被服务端禁用 / 冻结** —— 不是登录过期，重登不会恢复。
 *
 * 官方桌面端把它列为不可重试的业务错误（`App-Y9eSJNhB.js`：
 * `account_frozen` / `disabled_account`）。网页登录页对应的文案是「此账户已被禁用」。
 * （`identity_not_verified` 是「未实名认证」，语义不同，不并进来。）
 *
 * 如果原样当 401 透传，magpie 会把整个账号摘掉并提示「重新登录」——
 * 用户按提示重登，网页仍然只有「此账户已被禁用」，永远出不来。
 * 所以先判它：落 403 + `X-Magpie-Sign-In: kept`，把真实原因交给用户。
 */
const ACCOUNT_DISABLED =
  /disabled_account|account_disabled|account_frozen|account[^。．!！\n]{0,24}(?:has been\s+|is\s+)?(?:disabled|frozen|suspended)|(?:账户|账号)[^。．!！\n]{0,12}(?:已被)?(?:禁用|冻结|封禁)|此账户已被禁用/i

/** 上游超时：宿主应按可重试的 504 处理 */
const UPSTREAM_TIMEOUT = /\btimeout\b|\btimed?\s*out\b|超时/i

/** 上游暂时不可用：宿主应退避后重试，而不是当成渠道永久异常 */
const UPSTREAM_UNAVAILABLE =
  /temporarily\s+unavailable|暂时(?:不可用|无法使用)|临时(?:不可用|无法使用)|上游(?:服务)?不可用|服务(?:暂时|临时)?不可用|(?:upstream|service|gateway)(?:\s+is)?\s+(?:temporarily\s+)?unavailable/i

/** 上游渠道自身异常，换用其他渠道可能恢复 */
const CHANNEL_DOWN =
  /bad[_ ]response[_ ]status[_ ]code|bad\s+response\s+status\s+code|no\s+available\s+channels?|无可用渠道|所有渠道|上游(?:服务)?(?:错误|异常|失败)|网关(?:错误|异常)|upstream\s+(?:error|failure)/i

/** 模型未提供服务，不应误判为整个账户登录失效 */
const MODEL_UNSERVED =
  /(?:模型|该模型|此模型)[^。．!！\n]{0,60}(?:不存在|不支持|不可用|无权|未开通|未授权|已下线|已停用)|无权(?:访问|使用)(?:该|此)?模型|(?:no such|unknown|invalid|unsupported)\s+model|model[^。\n]{0,80}(?:not\s+(?:supported|accessible|available|found|enabled|allowed|permitted|exist)|does\s?n[o']?t\s+exist)|model_not_found|model_not_allowed|model_not_entitled|missing_entitlement|not\s+(?:authorized|permitted)\s+to\s+(?:use|access)\s+(?:this\s+)?model/i

/** 只有明确指出频率或请求数限制时才判定为限流 */
const RATE_LIMIT = /每分钟|每秒|一分钟内|频率限制|请求(?:数|频率)限制|rate.?limit|too many requests|per\s+(?:second|sec|minute|min)\b|\b[rt]p[ms]\b|throttl/i

/** 请求过长需要压缩输入，换渠道无法解决 */
const TOO_LONG =
  /max_tokens|max_output_tokens|max_completion_tokens|context[_ ](?:length|window|limit)|prompt\s+is\s+too\s+long|input\s+is\s+too\s+long|maximum\s+context|too\s+many\s+(?:input\s+|prompt\s+)?tokens|token\s+limit\s+exceeded|reduce\s+the\s+length\s+of\s+the\s+messages|上下文(?:长度)?(?:超|过长)|超(?:过|出)(?:了)?(?:模型)?(?:的)?(?:最大)?上下文/i

/** 这条错误文案是不是账户余额或配额不足 */
export function isMoneyRefusal(text) {
  return MONEY.test(String(text ?? "")) || NO_CREDITS.test(String(text ?? ""))
}

/** 这条错误文案是不是「模型不在当前套餐内」（与积分无关） */
export function isModelEntitlementRefusal(text) {
  return MODEL_ENTITLEMENT.test(String(text ?? ""))
}

/** 这条错误文案是不是「账号没有可用套餐」（到期 / 未订阅） */
export function isPlanRequired(text) {
  return PLAN_REQUIRED.test(String(text ?? ""))
}

/** 这条错误文案是不是「账号被服务端禁用 / 冻结」（不是登录过期） */
export function isAccountDisabled(text) {
  return ACCOUNT_DISABLED.test(String(text ?? ""))
}

/** 这条错误文案是不是上游超时 */
export function isUpstreamTimeout(text) {
  return UPSTREAM_TIMEOUT.test(String(text ?? ""))
}

/** 这条错误文案是不是上游暂时不可用 */
export function isUpstreamUnavailable(text) {
  return UPSTREAM_UNAVAILABLE.test(String(text ?? ""))
}

/** 这条错误文案是不是上游渠道自身异常 */
export function isChannelDown(text) {
  return CHANNEL_DOWN.test(String(text ?? ""))
}

/** 这条错误文案是不是模型未提供服务 */
export function isModelUnserved(text) {
  return MODEL_UNSERVED.test(String(text ?? ""))
}

/**
 * 把上游状态与错误文案映射为目标状态；返回 0 表示保持原响应。
 *
 * 不只 400/422 需要分类：官方把「模型不在套餐内」放在 **402**（或 403）里，
 * 正文带 `model_not_allowed` / `not allowed for this plan` / `plan_required`；
 * 「账号被禁用」还会以 **401** 出现。不读这些状态就只能当「登录过期」或
 * 「额度用尽」，而真实原因可能在别处。
 */
export function classifyRefusal(status, text) {
  const s = Number(status)
  if (s !== 400 && s !== 401 && s !== 402 && s !== 403 && s !== 422) return 0
  const t = String(text ?? "")
  if (!t) return 0

  // 401 只有「账号被禁用」需要改状态；其余 401（模型级 / 纯登录失效）保持原样，
  // 由 `withSignInHint` 决定加不加 `X-Magpie-Sign-In: kept`。
  if (s === 401) return ACCOUNT_DISABLED.test(t) ? 403 : 0

  // 顺序即优先级：请求过长先放行；账号禁用先于登录/模型/余额（它会让重登死循环）；
  // 套餐/模型范围先于余额；余额先于超时/渠道/限流
  if (TOO_LONG.test(t)) return 0
  if (ACCOUNT_DISABLED.test(t)) return 403
  if (MODEL_ENTITLEMENT.test(t)) return 404
  if (PLAN_REQUIRED.test(t)) return 403
  if (NO_CREDITS.test(t) || MONEY.test(t)) return 402
  if (UPSTREAM_TIMEOUT.test(t)) return 504
  if (UPSTREAM_UNAVAILABLE.test(t)) return 503
  if (CHANNEL_DOWN.test(t)) return 502
  if (MODEL_UNSERVED.test(t)) return 404
  if (RATE_LIMIT.test(t)) return 429
  return 0
}

/**
 * 把非 JSON 响应体压缩成一句可展示的摘要。
 * HTML 只保留标题与状态，普通文本最多保留前 200 个字符。
 */
export function upstreamText(text, status) {
  const t = String(text ?? "").trim()
  if (!t) return ""
  if (t.startsWith("<")) {
    const title = (t.match(/<title[^>]*>([^<]{0,80})<\/title>/i)?.[1] || "").trim()
    const shown = title && title !== String(status) ? `（${title}）` : ""
    return `上游返回 HTML 错误页${shown}，不是接口响应（HTTP ${status}）`
  }
  return t.slice(0, 200)
}

const REASON = {
  402: "Payment Required",
  404: "Not Found",
  429: "Too Many Requests",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
}

/**
 * 默认只读 400/422 的正文 —— 200 的流不能碰，其它错误状态也不必为分类付出读流代价。
 * 对话通道要额外带上 402/403（套餐类拒绝就藏在这两种状态里），见 `index.mjs` 的 loader。
 */
export const DEFAULT_REFUSAL_STATUSES = Object.freeze([400, 422])

/**
 * 只改写能明确分类的拒绝。
 * 非目标状态直接返回同一对象；目标状态也只读取 clone，原响应始终可读。
 *
 * @param {Response} res
 * @param {{statuses?: readonly number[]}} [options]
 */
export async function rewriteRefusal(res, { statuses = DEFAULT_REFUSAL_STATUSES } = {}) {
  const status = Number(res?.status)
  if (!Array.isArray(statuses) || !statuses.includes(status)) return res

  let text
  try {
    text = await res.clone().text()
  } catch {
    return res
  }

  const mapped = classifyRefusal(status, text)
  // 0 = 认不出；mapped === status = 语义没变（如 402 的 insufficient_credits、
  // 403 的 plan_required），都不该为此重建响应。
  if (!mapped || mapped === status) return res

  const headers = new Headers(res.headers)
  // 新响应体已经不同于原响应，旧的长度与编码声明不再成立
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.set("x-magpie-vendor-status", String(status))

  return new Response(text, {
    status: mapped,
    statusText: REASON[mapped] ?? "",
    headers,
  })
}
