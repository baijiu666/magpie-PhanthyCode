// src/account-name.mjs —— 判断一个值是不是内部身份 ID
//
// 卡片的账号名是给人看的，身份标识是 `uid`。`iam::…`、`urn:…`、uuid、裸 hash、
// 华为 IAM 的 `hw061571365626786` 都只能进 `uid`：写进 `accountId` 会永久留在卡片上
// （续期与合并都会原样保留），用户看到的是三串看不懂的 ID。
//
// 真实事故（CodeArts 0.2.4）：账号名取了 refresh token 里的 `principal_urn`，
// 三个账号显示成 `iam::01a1642a…:user:hw0615…` 三行。

// 判据都是能一眼看出的形状，不做语义猜测。
const IDENTIFIER_PATTERNS = [
  /::/, // iam::<domain>:user:<name> / arn:…:…
  /^urn:/i, // urn:…
  /^hw[0-9a-z]{8,}$/i, // 华为 IAM 的账号名：hw061571365626786
  /^[0-9a-f]{8}-[0-9a-f]{4}-/i, // uuid
  /^[0-9a-f]{16,}$/i, // 裸 hash / 32 位 domain id
]

/** 这个值像内部 ID 吗？像就不该当名字显示。 */
export function looksLikeIdentifier(v) {
  const s = String(v ?? "").trim()
  if (!s) return false
  return IDENTIFIER_PATTERNS.some((re) => re.test(s))
}
