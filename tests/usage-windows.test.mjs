// tests/usage-windows.test.mjs —— 额度报告的三个数据面接口分开缓存（离线）
//
// /usage 60 秒刷新一次；钱包（/work/rewards）和套餐（/usage/summary）变化慢，
// 分别按 2 / 10 分钟 SWR 缓存。这里用可控时钟验证：61 秒时只重打 /usage。

import test from "node:test"
import assert from "node:assert/strict"

import { buildUsageReport } from "../src/usage-windows.mjs"
import { createUsageCache } from "../src/usage-cache.mjs"

const json = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

test("usage 60s 刷新，钱包 2min / 套餐 10min 不重复请求", async () => {
  let clock = 0
  const calls = { usage: 0, wallet: 0, summary: 0 }
  const fetchImpl = async (url) => {
    const pathname = new URL(String(url)).pathname
    if (pathname === "/api/oauth/usage/summary") {
      calls.summary += 1
      return json({ plan: { name: "体验版", expires_at: "2026-12-08T12:34:16.243Z" } })
    }
    if (pathname === "/api/oauth/usage") {
      calls.usage += 1
      return json({ current_plan: { total_credits: 100, used_credits: 10 }, extra_usage: { is_enabled: false } })
    }
    if (pathname === "/api/work/rewards") {
      calls.wallet += 1
      return json({
        wallet: {
          availablePoints: 90,
          totalPoints: 100,
          reservedPoints: 0,
          expiringWithin30Days: 0,
          nextExpiry: null,
        },
      })
    }
    throw new Error(`unexpected URL ${url}`)
  }

  const walletCache = createUsageCache({ ttlMs: 2 * 60_000, failTtlMs: 5_000, now: () => clock })
  const summaryCache = createUsageCache({ ttlMs: 10 * 60_000, failTtlMs: 5_000, now: () => clock })
  const opts = { auth: { access: "access-test" }, fetchImpl, key: "acct", walletCache, summaryCache }

  const first = await buildUsageReport(opts)
  assert.ok(Array.isArray(first.windows) && first.windows.length > 0)
  assert.deepEqual(calls, { usage: 1, wallet: 1, summary: 1 })

  clock = 61_000
  const second = await buildUsageReport(opts)
  assert.ok(Array.isArray(second.windows) && second.windows.length > 0)
  assert.deepEqual(calls, { usage: 2, wallet: 1, summary: 1 }, "钱包/套餐仍在缓存里")
})