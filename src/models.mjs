// src/models.mjs —— 模型条目的过滤与价格语义
//
// 这里只回答三件事：这个模型能不能列、这条价格表示什么、上下文窗口多大。
// 目录的解析与降级在 `src/catalog.mjs`。

import { BASE, SDK } from "./context.mjs"
import { contextOf as lookupContext } from "./model-context.mjs"

/**
 * 默认条目工厂：和 `context.mjs` 的 `staticModels()` 造出来的形状完全一致。
 *
 * 不写 `cost`：`cost` 是美元列表价语义，而云端目录只给 credits/百万 token；
 * 把 credits 换算成美元没有依据，写成 `{input:0,output:0}` 又等于对全世界宣称
 * 「这些模型列表价 $0」。同理：`free` 只在厂商自己声明 0 价时写，不从 `rate` 反推。
 *
 * `limit` 只写 `context`：缺失/为 0 的项宿主会自己去查模型库，宁可不写，
 * 也不填一个没人验证过的上限。
 */
export function defaultEntry(id, name, vision, opts = {}) {
  const { rate = 0, free = false, context } = opts
  return {
    id,
    name,
    api: { id, url: BASE, npm: SDK },
    status: "active",
    ...(typeof context === "number" ? { limit: { context } } : {}),
    capabilities: {
      temperature: true,
      reasoning: true,
      toolcall: true,
      attachment: !!vision,
      // 五个模态键必须显式写布尔。省略 image 不等于 text —— 宿主会拿 models.dev
      // 的裸 id 投票补，同名模型在别家标过 image 就会被当成能收图。
      input: { text: true, image: !!vision, audio: false, video: false, pdf: false },
      output: { text: true },
    },
    ...(free ? { free: true } : {}),
    ...(!free && Number(rate) > 0 ? { rate: Number(rate) } : {}),
  }
}

/**
 * 倍率换算：上游给的是「积分/百万 token」，magpie 要的是倍数。
 *
 * 3000 是实测值（2026-11-09 官方客户端模型列表 vs 目录 pricing 逐条对表）：
 *
 *   deepseek-v4.1-flash  300 → 0.10x      glm-5.2          1140 → 0.38x
 *   glm-5.3-flash        120 → 0.04x      kimi-k2.7-code    920 → 0.31x
 *   kimi-k3             3000 → 1.00x      Phana-5.5o       2000 → 0.67x
 *   Phana-5.5s          1000 → 0.33x      Phano-6a         5000 → 1.67x
 *   Phanthy-fast           0 → 0.00x      Phanthy-pro      1000 → 0.33x
 */
export const MULT_BASE = 3000

/** 不像 chat 模型的 id：embedding / rerank / 语音 —— 列出来选中必报错 */
const NOT_CHAT = /embed|rerank|tts|whisper/i

/**
 * 生图模型的 id 特征（与 magpie 的 `catalog.DrawsID` 对齐的主要几个词）。
 * `gemini-*-image` 与 `gpt-5-image` 不在此列 —— 它们在 chat 里回图，是正经 chat 模型。
 */
const IMAGE_LIKE = /(^|[-_/])(image|imagen|imagine|dall-e|flux|seedream|cogview|sdxl|stable-diffusion|wanx|kolors|hidream|banana|sensenova-u1)/i

/**
 * 要不要把生图模型也列进 models？默认不列。
 *
 * magpie 0.1.1707 起支持插件提供图像模型，但 `pluginCatalog` 不会把它们从 chat
 * 列表里摘掉 —— 列出来 = chat 列表里多一条选不得的条目。想供图就设成 true，
 * 并在条目上把 `capabilities.output` 写成 `{ text: false, image: true }`。
 */
const LIST_IMAGE_MODELS = false

/**
 * 上游给的模型能不能被用户真正选中。
 * 实测：有的平台「注册表」有 26 个、真正能调的只有 9 个 —— 比少给更糟的是多给。
 */
export function isUsable(m) {
  const id = String(m?.id ?? "")
  if (!id) return false
  if (NOT_CHAT.test(id)) return false
  if (!LIST_IMAGE_MODELS && IMAGE_LIKE.test(id)) return false
  const tags = Array.isArray(m?.tags) ? m.tags : []
  if (tags.some((t) => /vip|lock|pay|premium/i.test(String(t?.value ?? t)))) return false
  return true
}

/**
 * 价格三分支 —— `free` 不能从 `rate` 反推。
 *
 * 实测（HOOKS.md 十一之二）：`rate === 0` 的 51 条里，只有 13 条真免费，
 * 另外 38 条是「套餐内不按次计费」—— 照样吃套餐额度。标成 free 会让
 * Free first 一直派到它们身上。
 *
 *   input_points > 0   → 有倍率，free 不设
 *   input_points === 0 → 厂商声明免费 → free: true，且不给 rate
 *   input_points 缺失  → 价格未知 → 不列（不猜，也不谎标免费）
 */
export function priceOf(pointEntry) {
  const raw = pointEntry?.inputPoints
  const known = raw != null && String(raw).trim() !== "" && Number.isFinite(Number(raw))
  if (!known) return { known: false }
  const n = Number(raw)
  return n === 0 ? { known: true, free: true, rate: 0 } : { known: true, free: false, rate: n / MULT_BASE }
}

/**
 * 上下文窗口：查 magpie 的模型库，不要填保守值。
 *
 * 填大了上游 400，而这个 400 会被当成「模型不可用」；填小了 agent 认为放不下，
 * 长输入被拒。查不到就返回 undefined：`defaultEntry` 不会写 `limit`，宿主用它
 * 自己的默认。
 */
export function contextOf(modelId, opts = {}) {
  return lookupContext(modelId, opts)
}
