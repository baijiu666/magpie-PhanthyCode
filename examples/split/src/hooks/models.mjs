// examples/split/src/hooks/models.mjs —— ⑦ 每账号的模型目录
//
// 这一类钩子最典型：**异步取数 + 三态降级**。同类的还有 `auth.loader`、`auth.usage`。
// 它跟「纯声明」那类的区别是：这里每一处 return 都是在决定「出错时用户的界面长什么样」。

import { isUsable, priceOf } from "../../../../src/models.mjs"
import { fileOf, readJson, writeJson } from "../../../../src/store.mjs"

export function makeModels(c) {
  return async (provider, { auth } = {}) => {
    const fallback = c.staticModels()
    if (!auth || auth.type !== "oauth") return fallback

    const snapshotFile = fileOf("snapshot", { siteId: c.PROVIDER })
    // ① 上游整个挂了 → 退回上次快照，**不要返回空表**（空表 = 卡片从列表里消失）
    const snapshot = readJson(snapshotFile, null)

    try {
      const live = await c.fetchLiveModels(auth)
      if (!live.length) return snapshot?.models ?? fallback

      // ② 计费接口单独一个 try：它挂了只影响「有没有倍率」，不该影响列表本身
      const points = await c.fetchPoints(auth).catch(() => ({}))
      const pointsOk = points instanceof Map ? points.size > 0 : Object.keys(points || {}).length > 0

      const models = {}
      for (const m of live) {
        if (!isUsable(m)) continue
        const pointId = m.pointId ?? m.id
        const price = priceOf(points instanceof Map ? points.get(pointId) : points?.[pointId])
        // 计费成功但这条没价格 → 不列（用户选了不知道花多少）
        if (pointsOk && !price.known) continue
        const base = fallback[m.id] ?? Object.values(fallback)[0] ?? {}
        models[m.id] = {
          ...base,
          id: m.id,
          name: m.name ?? m.id,
          capabilities: {
            ...(base.capabilities ?? {}),
            attachment: !!m.vision,
            input: { text: true, image: !!m.vision },
          },
          ...(price.free ? { free: true } : {}),
          ...(!price.free && Number(price.rate) > 0 ? { rate: Number(price.rate) } : {}),
        }
      }

      // 只缓存成功的这一次；空表别覆盖好的快照
      if (Object.keys(models).length) writeJson(snapshotFile, { at: new Date().toISOString(), models })
      return models
    } catch (e) {
      // ③ 登录真的失效 → 抛给 magpie，它会把这个账号标成要重登
      //    ⚠ 只有「确定失效」才抛。模型级的 4xx 要翻成 404，见 src/api.mjs 的 asModelError
      if (/401|403|unauthorized|expired|登录失败/i.test(String(e?.message ?? e))) {
        throw Object.assign(new Error("登录已失效"), { signIn: "expired" })
      }
      return snapshot?.models ?? fallback
    }
  }
}
