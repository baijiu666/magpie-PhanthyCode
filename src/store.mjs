// src/store.mjs —— 插件自己的缓存
//
// 三条规矩，缺一条就会出事：
//   ① 只写 `~/.cache/magpie`，不碰 `~/.config/magpie`。后者是 magpie 的目录，
//      插件对它只有读的份，写它等于改别人的状态。
//   ② 文件名里必须带「谁的数据」。宿主是同一个进程跑所有账号，用模块级变量或
//      单文件存 per-account 状态，第二个账号进来就会串号。
//   ③ 这里的东西全都可删。删掉整个目录，插件只应「重新登录一次 + 重新拉一遍模型」，
//      而不是崩。所以读失败一律当「没有」，不要抛。
//
// 不要在这里存 token 的明文副本。要存就存 magpie 给的那份的引用（`auth.*`），
// 或者只存「是否已失效」这类派生事实。

import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/** 插件前缀：本插件的包名短名，避免和别人撞文件 */
const PREFIX = "phanthycode"

function cacheDir() {
  return join(homedir(), ".cache", "magpie")
}

function safePathPart(value) {
  const text = String(value ?? "")
  return /^[A-Za-z0-9_-]+$/.test(text) ? text : createHash("sha256").update(text).digest("hex").slice(0, 32)
}

/**
 * 文件名拼装。`siteId` 用于「一个包两个供应商」的情形（`cn` / `intl`）；
 * `account` 传了就按账号隔离 —— 凡是每账号不同的数据都必须传它。
 */
export function fileOf(kind, { siteId, account } = {}) {
  const parts = [PREFIX, safePathPart(kind)]
  if (siteId) parts.push(safePathPart(siteId))
  const name = parts.join("-") + (account ? `__${safePathPart(account)}` : "") + ".json"
  return join(cacheDir(), name)
}

/** 读 JSON。文件不在、内容坏了、权限不对 —— 一律返回 fallback，不抛。 */
export function readJson(file, fallback = null) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"))
    return v ?? fallback
  } catch {
    return fallback
  }
}

/**
 * 原子写。临时文件与目标同目录、同分区，进程号加随机值避免并发写互相覆盖；
 * 写完后 rename 原子替换，失败时清理临时文件并保留旧文件。
 */
export function writeJson(file, value) {
  let tmp = null
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" })
    renameSync(tmp, file)
    return true
  } catch {
    if (tmp) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // 清理失败不改变原写入结果，也不影响主流程
      }
    }
    return false
  }
}

/** 按指定时区生成日期与时间；非法时区由 Intl 明确抛出 RangeError。 */
export function calendar(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]))
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    hour: Number(parts.hour),
  }
}

/** 删一个文件。不存在也算成功。 */
export function removeJson(file) {
  try {
    rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}
