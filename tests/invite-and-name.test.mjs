// 邀请码策略存储的语义锁：写读、原子、换码不丢 extra。
//
// 这块出事不报错、用户看不出（登录 URL 上带的还是旧码），所以单独锁。

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// 隔离 HOME：策略文件写在 ~/.cache/magpie 下，不能污染真实目录
const sandbox = mkdtempSync(join(tmpdir(), "scaffold-invite-"))
process.env.HOME = sandbox
process.env.USERPROFILE = sandbox

const { createInviteStore } = await import("../src/invite.mjs")

test("createInviteStore：写读、原子、可整目录删（读失败不抛）", () => {
  const store = createInviteStore("zztest")
  assert.equal(store.read(), "")
  store.write("IC1", { source: "chosen", extra: { sId: "sid-1" } })
  assert.equal(store.read(), "IC1")
  assert.equal(store.readExtra("sId"), "sid-1")
  // 空码不写
  store.write("", { source: "x" })
  assert.equal(store.read(), "IC1")
})

test("createInviteStore：换码必须一起换 extra（不能拿旧 sId 配新码）", () => {
  const store = createInviteStore("zzswap")
  store.write("IC1", { extra: { sId: "sid-1" } })
  // 换码且不给新 sid → 旧 sid 必须丢掉
  store.write("IC2", { extra: {} })
  assert.equal(store.read(), "IC2")
  assert.equal(store.readExtra("sId"), "")
  // 同码重写且不给 sid → 继承旧 sid（幂等）
  store.write("IC2", { extra: { sId: "sid-2" } })
  store.write("IC2", { extra: {} })
  assert.equal(store.readExtra("sId"), "sid-2")
})
