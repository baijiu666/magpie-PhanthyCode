// src/resume-window.mjs —— 【本地补丁】登录页丢掉 `next` 时的「继续授权」窗口
//
// 要解决的事（真机 2026-11-14）：
//   加第二个号时，插件把浏览器送到 `/oauth/authorize?...`，服务端把未登录的请求 302 到
//   `/login?next=<授权URL>`。用户在这个一次性 profile 里登录成功之后，站点**没有**回到
//   `next`，而是停在 `/account`（或 `/`）—— 于是 `127.0.0.1:<port>/oauth/callback` 从没被
//   访问过，`listener.wait()` 只能等满 300 秒，magpie 界面上就是「一直获取不到账号信息」。
//   对比第一个号那次是正常的：`/login?next=…` → `/oauth/authorize` → 换票成功。
//
// 本地补丁不改协议、不碰换票：只做两件**同 profile** 的事：
//   ① 提供一页本机「继续授权」页（按钮 href 就是同一次 authorize URL）——登录完成后
//      点一下，浏览器带着这个 profile 里的会话再打一次 authorize，服务端立刻发 code；
//   ② 允许调用方在同一个 `user-data-dir` 里再开一个窗口（自动补跳用）。
//
// 安全边界（不要为了「顺手」放宽）：
//   · 只打开调用方给的那一条 URL；本模块不拼、不改、不校验业务参数（origin 由调用方保证）。
//   · 这里打开的浏览器进程**绝不做**清理动作：profile 属于 authorize 起的那个主窗口，
//     副窗口自己退出（Windows 上参数被转发给已有实例后立即退出）时删目录 = 把主窗口的
//     登录态连根拔掉。所以本模块只返回句柄，不提供 removeDir。
//   · 「继续授权」页不参与 state 校验、不做任何跳转以外的动作；state 仍是唯一凭据。

import { spawn as nodeSpawn } from "node:child_process"

/** 「继续授权」页在 loopback 上的路径（与 `/oauth/callback` 同一个端口）。 */
export const RESUME_PATH = "/oauth/resume"

/**
 * 这一页只在本地回环上被打开，唯一的外部资源就是那次 authorize URL。
 * 不加载任何脚本：`default-src 'none'`；样式用内联，所以额外放开 `style-src`。
 */
export const RESUME_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

/**
 * 这一页自己先自动试一次的等待秒数。
 *
 * 为什么用 `<meta refresh>` 而不是脚本/自动重试定时器：这一页是在 40 秒「还没结果」时才
 * 被打开的，用户这时**大概率已经登完**了 —— 让同一页自己再打一次 authorize 通常就直接
 * 完成；而由插件定时去开新窗口会在用户正在输验证码时抢焦点，比不修还烦。
 */
const AUTO_RETRY_SECONDS = 25

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/**
 * 渲染「继续授权」页。
 *
 * @param {{ authorizeUrl?: string, done?: boolean, error?: string }} [options]
 *   authorizeUrl 为空 = 授权 URL 还没拼好（正常不会发生，请求只会在 authorize 返回后到达）。
 * @returns {string} 完整 HTML
 */
export function renderResumePage({ authorizeUrl = "", done = false, error = "" } = {}) {
  const ready = typeof authorizeUrl === "string" && authorizeUrl !== ""
  const title = done ? "授权已完成" : ready ? "继续完成授权" : "正在准备授权…"

  const body = done
    ? `<p class="lead">magpie 已经拿到这个账号的授权，可以关闭这个窗口，回到 magpie 看账号列表。</p>`
    : ready
      ? `<p class="lead">如果登录后页面停在账号页、magpie 那边一直没反应，点下面的按钮把这一步补上 —— 它会带着刚才登录的会话再请求一次授权，magpie 立刻就能收到。</p>
     <p><a class="btn" href="${escapeHtml(authorizeUrl)}">继续授权</a></p>
     <p class="hint">本页会在 ${AUTO_RETRY_SECONDS} 秒后自动试一次，你也可以现在就点。<br>
        只对刚在这个窗口里登录的那个账号生效；换号请回到 magpie 重新点「+」。<br>
        点完不会回到这一页 —— 成功会直接显示「登录完成」。若浏览器提示无法访问此网站，说明这次登录已经结束（或已超时），回 magpie 重新点「+」。</p>`
      : `<p class="lead">${escapeHtml(error || "授权地址还没准备好，请回到 magpie 重新点一次「+」。")}</p>`

  // 只在「还能补」的时候自动跳；已完成/没 URL 都不跳。
  const autoRetry =
    ready && !done
      ? `<meta http-equiv="refresh" content="${AUTO_RETRY_SECONDS};url=${escapeHtml(authorizeUrl)}">`
      : ""

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${autoRetry}
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
         background: #f6f7f9; color: #1c1f23; }
  main { width: min(38rem, calc(100vw - 3rem)); background: #fff; border: 1px solid #e3e6ea;
         border-radius: 14px; padding: 2rem 2rem 1.6rem; box-shadow: 0 8px 28px rgba(16, 24, 40, .06); }
  h1 { margin: 0 0 .75rem; font-size: 1.35rem; font-weight: 650; letter-spacing: -.01em; }
  .lead { margin: 0 0 1.1rem; line-height: 1.65; font-size: .95rem; color: #3d444d; }
  .btn { display: inline-block; padding: .7rem 1.4rem; border-radius: 10px; background: #1f6feb;
         color: #fff; text-decoration: none; font-weight: 600; font-size: .95rem; }
  .btn:hover { background: #1a5fd0; }
  .hint { margin: 1rem 0 0; font-size: .82rem; color: #6b7480; line-height: 1.6; }
  .badge { display: inline-block; margin-bottom: .9rem; padding: .18rem .55rem; border-radius: 999px;
           font-size: .75rem; letter-spacing: .04em; text-transform: uppercase;
           background: ${done ? "#e7f6ec" : "#eef2f7"}; color: ${done ? "#1a7f37" : "#57606a"}; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e8eaed; }
    main { background: #171a1f; border-color: #262b32; box-shadow: none; }
    .lead { color: #b6bcc4; }
    .hint { color: #8b939d; }
    .btn { background: #2f81f7; }
    .btn:hover { background: #4c93f8; }
    .badge { background: ${done ? "#12301f" : "#20252c"}; color: ${done ? "#4ac26b" : "#a3adba"}; }
  }
</style></head>
<body><main>
  <span class="badge">${done ? "done" : "pending"}</span>
  <h1>${escapeHtml(title)}</h1>
  ${body}
</main></body></html>`
}

/**
 * 在**同一个** `user-data-dir` 里打开一个 URL。
 *
 * Windows 上如果那个 profile 已经有实例在跑，Chromium 会把 URL 转发过去、自己立刻退出
 * —— 正是我们想要的效果（同一个会话，新窗口）。所以这里**不**等进程、**不**杀进程、
 * **不**删目录：句柄只是个记录。
 *
 * @param {{
 *   browser?: {name?: string, path?: string} | null,
 *   userDataDir?: string | null,
 *   url?: string,
 *   spawn?: Function,
 * }} [options]
 * @returns {{ ok: boolean, error: string | null, pid: number | null, args: string[] }}
 */
export function openInProfile({
  browser = null,
  userDataDir = "",
  url = "",
  spawn: spawnImpl = nodeSpawn,
} = {}) {
  const result = { ok: false, error: null, pid: null, args: [] }

  if (typeof url !== "string" || url.trim() === "") {
    result.error = "缺少要打开的 URL"
    return result
  }
  if (typeof userDataDir !== "string" || userDataDir === "") {
    result.error = "缺少 user-data-dir（只有隔离窗口才能复用会话）"
    return result
  }
  if (!browser || typeof browser.path !== "string" || browser.path === "") {
    result.error = "没有可用的 Chromium 浏览器路径"
    return result
  }

  // `--new-window`：转发给已有实例时开新窗口，而不是悄悄在该窗口里加一个标签页。
  const args = [`--user-data-dir=${userDataDir}`, "--new-window", url]
  result.args = args
  try {
    const child = spawnImpl(browser.path, args, { stdio: "ignore", windowsHide: false })
    // 转发型启动会马上 exit，也可能是真的起了一个新实例 —— 两种情况都不需要额外动作，
    // 更**不能**挂清理：调用方的 close() 才是删 profile 的唯一出口。
    child?.on?.("error", () => {})
    result.ok = true
    result.pid = child?.pid ?? null
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  return result
}

export const _internal = { escapeHtml }
