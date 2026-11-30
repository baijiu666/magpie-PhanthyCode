// src/browser-login.mjs —— 查找本机的 Chromium 内核浏览器
//
// 只做发现：返回第一个真实存在的浏览器路径；打开窗口与取 Cookie 的流程不在本模块。
//
// 任意 Chromium 内核浏览器都行（Chrome / Edge / 360 / QQ / Brave / Vivaldi…），
// 不止 Chrome；国产浏览器在 Windows 上很常见，漏了它们这条登录路对用户就不存在。
// Windows 的候选顺序：Chrome → 国产 Chromium → Edge 最后（Edge 策略最多、最容易被组织禁用）。

import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

const WIN_EXES = [
  "chrome.exe",
  "360ChromeX.exe",
  "360chrome.exe",
  "360se.exe",
  "QQBrowser.exe",
  "Brave.exe",
  "vivaldi.exe",
  "opera.exe",
  "SogouExplorer.exe",
  "2345Explorer.exe",
  "liebao.exe",
  "Maxthon.exe",
  "UCBrowser.exe",
  "Quark.exe",
  "msedge.exe",
]

/**
 * Windows 注册表 App Paths 查浏览器；查不到返回空串。
 *
 * 这段是同步的（`execFileSync`），15 个 exe × 2 个根 × 2 个 tail = 60 次
 * `reg query`，每次 1 行中文「错误: 系统找不到指定的注册表项或值。」，
 * 同步阻塞约 1 秒。所以 `stdio[2]` 必须丢弃 stderr、`windowsHide` 必须开、
 * 整体 `timeout` 必须有上限。
 *
 * @param {string} exe 可执行文件名（如 `msedge.exe`）
 * @param {{platform?:string, exec?:Function, exists?:(p:string)=>boolean}} [o] 仅测试注入
 * @returns {string} 命中的绝对路径；没有返回空串
 */
export function registryAppPath(exe, { platform = process.platform, exec = execFileSync, exists = existsSync } = {}) {
  if (platform !== "win32") return ""
  for (const root of ["HKCU", "HKLM"]) {
    for (const tail of [
      `SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
      `SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`,
    ]) {
      try {
        const out = exec("reg", ["query", `${root}\\${tail}`, "/ve"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        })
        const line = out.split("\n").find((l) => /REG_SZ/i.test(l))
        const path = line?.split("REG_SZ")[1]?.trim()
        if (path && exists(path)) return path
      } catch {}
    }
  }
  return ""
}

/**
 * 候选浏览器（按优先级）。不做存在性检查，方便测试与排序。
 * @param {{platform?:string, env?:Record<string,string>, lookup?:(exe:string)=>string}} [o]
 * @returns {{name:string, path:string}[]}
 */
export function browserCandidates({ platform = process.platform, env = process.env, lookup = registryAppPath } = {}) {
  const h = env.HOME || env.USERPROFILE || ""
  const local = env.LOCALAPPDATA || ""
  const roaming = env.APPDATA || ""
  const pf = env.PROGRAMFILES || ""
  const pf86 = env["PROGRAMFILES(X86)"] || env["ProgramFiles(x86)"] || ""
  const add = (list, name, path) => {
    if (path) list.push({ name, path })
  }

  if (platform === "win32") {
    const list = []
    for (const exe of WIN_EXES) {
      const fromRegistry = lookup(exe)
      if (fromRegistry) add(list, exe.replace(/\.exe$/i, ""), fromRegistry)
    }
    add(list, "Chrome", join(pf, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chrome", join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chrome", join(local, "Google", "Chrome", "Application", "chrome.exe"))
    add(list, "Chromium", join(local, "Chromium", "Application", "chrome.exe"))
    add(list, "Chromium", join(pf, "Chromium", "Application", "chrome.exe"))
    add(list, "360极速浏览器X", join(local, "360ChromeX", "Chrome", "Application", "360ChromeX.exe"))
    add(list, "360浏览器", join(local, "360Chrome", "Chrome", "Application", "360chrome.exe"))
    add(list, "360安全浏览器", join(roaming, "secoresdk", "360se6", "Application", "360se.exe"))
    add(list, "QQ浏览器", join(local, "Tencent", "QQBrowser", "Application", "QQBrowser.exe"))
    add(list, "Brave", join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
    add(list, "Brave", join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"))
    add(list, "Vivaldi", join(local, "Vivaldi", "Application", "vivaldi.exe"))
    add(list, "Opera", join(local, "Programs", "Opera", "opera.exe"))
    add(list, "Opera", join(roaming, "Opera Software", "Opera Stable", "opera.exe"))
    add(list, "搜狗浏览器", join(local, "SogouExplorer", "SogouExplorer.exe"))
    add(list, "2345浏览器", join(local, "2345Explorer", "2345Explorer.exe"))
    add(list, "猎豹浏览器", join(local, "liebao", "liebao.exe"))
    add(list, "Maxthon", join(roaming, "Maxthon3", "Bin", "Maxthon.exe"))
    add(list, "UC浏览器", join(local, "UCBrowser", "Application", "UCBrowser.exe"))
    add(list, "夸克浏览器", join(local, "Quark", "Quark.exe"))
    add(list, "Edge", join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
    add(list, "Edge", join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
    return dedupe(list)
  }

  if (platform === "darwin") {
    return [
      ["Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
      ["Chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
      ["Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
      ["Vivaldi", "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
      ["Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    ].map(([name, path]) => ({ name, path }))
  }

  return [
    ["Chrome", join(h, ".config/google-chrome/chrome")],
    ["Chromium", join(h, ".config/chromium/chrome")],
    ["Brave", join(h, ".config/BraveSoftware/Brave-Browser/brave")],
    ["Vivaldi", join(h, ".config/vivaldi/vivaldi")],
    ["Edge", join(h, ".config/microsoft-edge/msedge")],
  ].map(([name, path]) => ({ name, path }))
}

function dedupe(list) {
  const seen = new Set()
  return list.filter((x) => {
    const key = x.path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 真正去发现浏览器：先静态路径，全部没命中才查注册表。
 *
 * 静态路径绝大多数机器上就能命中；先查注册表等于每次登录白跑 60 次同步
 * `reg query`（「+」点一下卡约 1 秒 + 56 行中文错误）。
 */
function discoverBrowser({ platform = process.platform, env = process.env, exists = existsSync, lookup = registryAppPath } = {}) {
  const fromStaticPaths = browserCandidates({ platform, env, lookup: () => "" }).find((b) => exists(b.path))
  if (fromStaticPaths) return fromStaticPaths
  return browserCandidates({ platform, env, lookup }).find((b) => exists(b.path)) ?? null
}

// 默认发现结果的一次性记忆化，只对「完全不传参数」的默认调用生效。
// 带 exists / lookup / env / platform 的调用必须每次真跑，否则上一个用例的假
// exists 会被下一个用例复用。
let defaultBrowserCache = null
let defaultBrowserCached = false

/** 清空默认 `findBrowser()` 的记忆化（测试用；生产一个进程只发现一次）。 */
export function resetBrowserCache() {
  defaultBrowserCache = null
  defaultBrowserCached = false
}

/**
 * 第一个真实存在的候选；没有返回 null。
 *
 * 无参调用是生产路径：静态路径优先、只查一次注册表，并把结果记忆化。
 * 传了参数是一次性发现，不写缓存。
 *
 * @param {{platform?:string, env?:Record<string,string>, exists?:(p:string)=>boolean, lookup?:(exe:string)=>string}} [options]
 * @returns {{name:string, path:string} | null}
 */
export function findBrowser(options) {
  if (options !== undefined) return discoverBrowser(options)
  if (defaultBrowserCached) return defaultBrowserCache
  const found = discoverBrowser({
    platform: process.platform,
    env: process.env,
    exists: existsSync,
    lookup: registryAppPath,
  })
  // 只在找到时才记忆化：把 null 也缓存下来，用户装完 Chrome 还得重启 magpie 才认得。
  if (found) {
    defaultBrowserCache = found
    defaultBrowserCached = true
  }
  return found
}

export const _internal = {
  WIN_EXES,
  hasDefaultBrowserCache: () => defaultBrowserCached,
}
