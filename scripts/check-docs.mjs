#!/usr/bin/env node

import { readFileSync, existsSync, readdirSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, dirname, resolve, relative, sep } from "node:path"

const ROOT = process.cwd()
const VERBOSE = process.argv.includes("--verbose")

const COLORS = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

let pass = 0
const fails = []
const warns = []
const ok = (msg) => { pass++; if (VERBOSE) console.log(COLORS.green(`✓ ${msg}`)) }
const fail = (msg, detail) => { fails.push(detail ? `${msg}\n${indent(detail)}` : msg) }
const warn = (msg, detail) => { warns.push(detail ? `${msg}\n${indent(detail)}` : msg) }
const indent = (s) => String(s).split("\n").map((line) => "    " + line).join("\n")

const pkgPath = join(ROOT, "package.json")
if (!existsSync(pkgPath)) {
  console.error(COLORS.red("✗ 没有 package.json —— 请在仓库根目录跑"))
  process.exit(2)
}
const PKG = JSON.parse(readFileSync(pkgPath, "utf8"))
const VERSION = String(PKG.version || "")
if (!VERSION) {
  console.error(COLORS.red("✗ package.json 没有 version"))
  process.exit(2)
}

function trackedFiles() {
  try {
    return execFileSync("git", ["ls-files"], { encoding: "utf8", cwd: ROOT })
      .split("\n").map((s) => s.trim()).filter(Boolean)
  } catch {
    console.error(COLORS.red("✗ 不是 git 仓库（或 git 不可用）—— 本脚本靠 git ls-files 定位文件"))
    process.exit(2)
  }
}

const FILES = trackedFiles().filter((f) => existsSync(join(ROOT, f)))
const isText = (f) => /\.(md|mjs|js|json|yml|yaml|py|sh)$/.test(f)
const read = (f) => readFileSync(join(ROOT, f), "utf8").replace(/\r\n/g, "\n")

const SKIP_VERSION_CHECK = [
  "CHANGELOG.md",
  "MAINTENANCE.md",
  "node_modules/",
  "tests/",
  "tmp/",
]

const SYNC = process.argv.includes("--sync")

;(() => {
  const PATTERNS = [
    /magpie-plugin-scaffold([#@])v(\d+\.\d+\.\d+)/g,
    /magpie-plugin-scaffold\/[^\s@]*@v(\d+\.\d+\.\d+)/g,
  ]
  const bad = []
  const synced = []

  for (const f of FILES.filter(isText)) {
    if (SKIP_VERSION_CHECK.some((s) => f === s || f.startsWith(s))) continue
    const text = read(f)
    const hits = []
    for (const re of PATTERNS) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(text))) {
        if (m[m.length - 1] === VERSION) continue
        const line = text.slice(0, m.index).split("\n").length
        hits.push({ line, raw: m[0], from: m[m.length - 1] })
      }
    }
    if (hits.length === 0) continue

    if (SYNC) {
      let replaced = text
      for (const re of PATTERNS) {
        re.lastIndex = 0
        replaced = replaced.replace(re, (all) =>
          all.endsWith(`v${VERSION}`) ? all : all.replace(/v\d+\.\d+\.\d+$/, `v${VERSION}`),
        )
      }
      if (replaced !== text) {
        writeFileSync(join(ROOT, f), replaced)
        synced.push(...hits.map((h) => `${f}:${h.line}  ${h.raw} → 已对齐 ${VERSION}`))
      }
    } else {
      bad.push(...hits.map((h) => `${f}:${h.line}  ${h.raw}  ≠  ${VERSION}`))
    }
  }

  if (SYNC) {
    if (synced.length === 0) ok(`文档里的版本号已经是当前版本（${VERSION}）`)
    else {
      console.log(COLORS.yellow(`已同步 ${synced.length} 处版本号 → ${VERSION}`))
      for (const s of synced) console.log(COLORS.dim(`  ${s}`))
      console.log(COLORS.dim("  记得把这些改动一起提交（它们属于本次发版）。"))
    }
    return
  }

  if (bad.length === 0) ok(`文档里的自身版本号与 package.json 一致（${VERSION}）`)
  else fail(`文档里有 ${bad.length} 处版本号不是当前版本（${VERSION}）—— 读者会把旧版当新版\n跑 \`node scripts/check-docs.mjs --sync\` 一键对齐`, bad.join("\n"))
})()

;(() => {
  const maintenancePath = join(ROOT, "MAINTENANCE.md")
  if (!existsSync(maintenancePath)) { warn("没有 MAINTENANCE.md，跳过台账数字核对"); return }
  const text = readFileSync(maintenancePath, "utf8").replace(/\r\n/g, "\n")

  const countLines = (p) => {
    const s = readFileSync(p, "utf8")
    if (s === "") return 0
    return s.replace(/\n$/, "").split("\n").length
  }
  const countSrc = () => {
    const d = join(ROOT, "src")
    if (!existsSync(d)) return { files: 0, lines: 0 }
    const fs = readdirSync(d).filter((f) => f.endsWith(".mjs"))
    return { files: fs.length, lines: fs.reduce((n, f) => n + countLines(join(d, f)), 0) }
  }
  const countTests = () => {
    const d = join(ROOT, "tests")
    if (!existsSync(d)) return { files: 0 }
    return { files: readdirSync(d).filter((f) => f.endsWith(".test.mjs")).length }
  }

  const src = countSrc()
  const tst = countTests()
  const num = (s) => Number(String(s).replace(/[,_\s]/g, ""))

  const checks = [
    { label: "src 模块数", re: /\|\s*`?src\/`?\s*模块\s*\|\s*([\d,]+)\s*个/, actual: src.files },
    { label: "tests 文件数", re: /\|\s*`?tests\/`?\s*\|\s*([\d,]+)\s*个/, actual: tst.files },
  ]

  const drift = []
  for (const c of checks) {
    const m = text.match(c.re)
    if (!m) continue
    const claimed = num(m[1])
    if (claimed !== c.actual) drift.push(`${c.label}: 写 ${claimed} / 实际 ${c.actual}`)
  }
  if (drift.length === 0) ok("MAINTENANCE.md 的规模数字与实测一致")
  else fail(`MAINTENANCE.md 台账过期 —— 接手的人会按旧数字判断现状`, drift.join("\n"))
})()

;(() => {
  const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
  const parseCn = (s) => {
    if (/^\d+$/.test(s)) return Number(s)
    if (s.length === 1) return CN[s] ?? NaN
    if (s.startsWith("十")) return 10 + (CN[s[1]] ?? 0)
    if (s.includes("十")) {
      const [a, b] = s.split("十")
      return (CN[a] ?? NaN) * 10 + (b ? (CN[b] ?? 0) : 0)
    }
    return NaN
  }

  const bad = []
  for (const f of FILES.filter((x) => x.endsWith(".md"))) {
    const lines = read(f).split("\n")
    for (let i = 0; i < lines.length; i++) {
      const head = lines[i].match(/^#{1,4}\s+.*?([0-9]+|[零一二两三四五六七八九十]+)\s*条(?=$|[的会在，、。：；（）()\s])/)
      if (!head) continue
      const claimed = parseCn(head[1])
      if (!Number.isFinite(claimed) || claimed < 2) continue
      let rows = 0
      let seenHeader = false
      for (let j = i + 1; j < lines.length && j < i + 200; j++) {
        const line = lines[j]
        if (/^\s*$/.test(line)) { if (rows > 0) break; else continue }
        if (/^#{1,4}\s/.test(line)) break
        if (!/^\s*\|/.test(line)) { if (rows > 0) break; else continue }
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) { seenHeader = true; continue }
        if (!seenHeader) continue
        rows++
      }
      if (rows > 0 && rows !== claimed) {
        bad.push(`${f}:${i + 1}  标题写「${claimed} 条」，表内 ${rows} 行`)
      }
    }
  }
  if (bad.length === 0) ok("标题里的「N 条」与表内行数一致")
  else fail(`标题的条数与表格不符 —— 这是读者最容易被误导的地方`, bad.join("\n"))
})()

;(() => {
  const dead = []
  const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g
  const FILE_EXT = /\.(?:md|mjs|js|json|yml|yaml|py|sh)$/i

  for (const f of FILES.filter((x) => x.endsWith(".md"))) {
    const text = read(f)
    const baseDir = dirname(join(ROOT, f))
    linkRe.lastIndex = 0
    let m
    while ((m = linkRe.exec(text))) {
      const target = m[1].split("#")[0].split("?")[0]
      if (!target || /^[a-z]+:/i.test(target)) continue
      if (target.startsWith("/")) continue
      if (!FILE_EXT.test(target)) continue
      const abs = resolve(baseDir, target)
      if (!abs.startsWith(ROOT)) continue
      if (existsSync(abs)) continue
      const line = text.slice(0, m.index).split("\n").length
      dead.push(`${f}:${line}  → ${m[1]}`)
    }
  }
  if (dead.length === 0) ok("文档里的相对链接都指向存在的文件")
  else fail(`有 ${dead.length} 条相对链接指向不存在的文件`, dead.join("\n"))
})()

console.log()
if (VERBOSE) console.log(COLORS.dim(`—— ${FILES.length} 个被跟踪文件，版本 ${VERSION} ——`))
console.log(`${COLORS.bold("通过")} ${pass} · ${COLORS.yellow(`警告 ${warns.length}`)} · ${COLORS.red(`失败 ${fails.length}`)}`)
for (const w of warns) console.log(COLORS.yellow(`\n⚠ ${w}`))
for (const f of fails) console.log(COLORS.red(`\n✗ ${f}`))
if (fails.length > 0) {
  console.log(COLORS.dim("\n修法：这些行都是「写死了会变的东西」。能算的就别写死（改成命令或链接），"))
  console.log(COLORS.dim("      必须写死的就让它随发版一起改 —— scripts/release.mjs 里加一步即可。"))
  process.exit(1)
}
console.log(COLORS.green("\n文档时新性检查全过"))
