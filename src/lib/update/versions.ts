/** Release versions: "1.2.3" or "v1.2.3". Pre-releases are not offered as updates. */
export type Version = [number, number, number]

export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Negative when a is older than b, 0 when equal, positive when newer. Unparseable versions sort oldest. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b)
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/** The newest release tag in `git ls-remote --tags` output ("<sha>\trefs/tags/v1.2.3" per line), or null. */
export function latestTag(lsRemote: string): string | null {
  let best: string | null = null
  for (const line of lsRemote.split('\n')) {
    const tag = /\trefs\/tags\/([^\s^]+)$/.exec(line.trim())?.[1]
    if (tag && parseVersion(tag) && (!best || compareVersions(tag, best) > 0)) best = tag
  }
  return best
}

/** One version's entry in CHANGELOG.md: the text under "## 1.2.3" (or "## [1.2.3]", "## v1.2.3 - date"). */
export function changelogSection(markdown: string, version: string): string | null {
  const want = version.replace(/^v/, '')
  const lines = markdown.split('\n')
  const start = lines.findIndex(l => {
    const m = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/.exec(l)
    return m?.[1] === want
  })
  if (start < 0) return null
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  const body = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim()
  return body || null
}
