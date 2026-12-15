/**
 * Copies text to the clipboard. When the browser keeps the clipboard closed (no permission, not focused, not a secure
 * page), it selects the same words where they're shown instead, so one ⌘C (Ctrl+C) copies them. "failed" only when
 * there was nothing on screen to select.
 */
export async function copyText(text: string, shown?: Element | null): Promise<'copied' | 'selected' | 'failed'> {
  try {
    await navigator.clipboard.writeText(text)
    return 'copied'
  } catch {
    const sel = window.getSelection()
    if (!shown || !sel) return 'failed'
    const range = document.createRange()
    range.selectNodeContents(shown)
    sel.removeAllRanges()
    sel.addRange(range)
    return 'selected'
  }
}
