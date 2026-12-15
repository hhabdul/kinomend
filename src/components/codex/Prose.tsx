import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'

/** Opens a library result; `index` is the output (0 = first). */
export type OpenJob = (id: string, index?: number) => void

/** A path inside the studio: one leading slash, no backslash or second slash that a browser reads as another site. */
export const isStudioPath = (href: string) => /^\/(?![/\\])[^\s\\]*$/.test(href)


/**
 * The Director's replies as light Markdown: paragraphs, lists, **bold**, `code`, links and job
 * references ("job:abc123"), which open that result. Built as React elements, never raw HTML.
 */
export function Prose({ text, onJob }: { text: string; onJob: OpenJob }) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/).filter(b => b.trim())
  return (
    <div className="prose">
      {blocks.map((b, i) => {
        const lines = b.split('\n')
        const bullets = lines.every(l => /^\s*([-*•]|\d+[.)])\s+/.test(l))
        if (bullets) {
          const ordered = /^\s*\d/.test(lines[0])
          const items = lines.map((l, k) => <li key={k}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''), onJob)}</li>)
          return ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
        const heading = /^#{1,4}\s+/.test(lines[0])
        if (heading && lines.length === 1) return <p key={i} className="prose-h">{inline(lines[0].replace(/^#{1,4}\s+/, ''), onJob)}</p>
        return <p key={i}>{lines.map((l, k) => <Fragment key={k}>{k > 0 && <br />}{inline(l.replace(/^#{1,4}\s+/, ''), onJob)}</Fragment>)}</p>
      })}
    </div>
  )
}

const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|"?job:(?:motion-)?[a-z0-9]+(?:#\d+)?"?)/gi

function inline(s: string, onJob: OpenJob): ReactNode[] {
  return s.split(TOKEN).filter(Boolean).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link) {
      const href = link[2]
      const job = /^job:((?:motion-)?[a-z0-9]+)(?:#(\d+))?/i.exec(href)
      if (job) return <button key={i} className="link" onClick={() => onJob(job[1], outputIndex(job[2]))}>{link[1]}</button>
      if (/^https?:\/\//.test(href)) return <a key={i} href={href} target="_blank" rel="noreferrer">{link[1]}</a>
      if (isStudioPath(href)) return <Link key={i} href={href}>{link[1]}</Link>
      return link[1]
    }
    const job = /^"?job:((?:motion-)?[a-z0-9]+)(?:#(\d+))?"?$/i.exec(part)
    if (job) return <button key={i} className="link mono" onClick={() => onJob(job[1], outputIndex(job[2]))}>Open result</button>
    return part
  })
}

/** "#2" in a job reference means the second output. */
const outputIndex = (n: string | undefined) => Math.max(0, (Number(n) || 1) - 1)
