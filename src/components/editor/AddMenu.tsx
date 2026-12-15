'use client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'

export type AddItem = { id: string; icon: string; label: string; hint: string; disabled?: boolean; run: () => void }

/** One Add button for everything that goes into the edit: a video or picture, words, music, a layout. */
export function AddMenu({ items }: { items: AddItem[] }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** Opens below the button when there isn't room above it. */
  const [down, setDown] = useState(false)
  useLayoutEffect(() => {
    if (!open || !list.current || !button.current) return
    const room = button.current.getBoundingClientRect().top - (document.querySelector('.globalnav')?.getBoundingClientRect().bottom ?? 0)
    setDown(room < list.current.offsetHeight + 12)
  }, [open])

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  const onKey = (e: React.KeyboardEvent) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }

  return (
    <div className="ed-add" ref={box} onKeyDown={onKey}>
      <button ref={button} className="secondary ed-add-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="plus" />Add<Icon name="down" className="ed-add-caret" />
      </button>
      {open && (
        <div className={`ed-add-menu${down ? ' down' : ''}`} role="menu" aria-label="Add" ref={list}>
          {items.map(it => (
            <button key={it.id} role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.run() }}>
              <Icon name={it.icon} />
              <span><strong>{it.label}</strong><span className="tiny faint">{it.hint}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)

/** Every key the editor knows, in three short groups. */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  const cmd = isMac() ? '⌘' : 'Ctrl'
  const groups: { title: string; keys: [string[], string][] }[] = [
    { title: 'Play', keys: [
      [['Space'], 'Play or pause'],
      [['←', '→'], 'One frame back or on (with Shift, a second)'],
      [['J', 'K', 'L'], 'Back a second, pause, play'],
      [['Home', 'End'], 'Start or end'],
      [['G'], 'Go to a time you type'],
      [['F'], 'Full screen preview'],
    ] },
    { title: 'Move around', keys: [
      [['↑', '↓'], 'Previous or next cut'],
      [['[', ']'], 'Previous or next marker'],
      [['=', '−'], 'Zoom in or out'],
      [['\\'], 'Show the whole video'],
      [[cmd, 'scroll'], 'Zoom on the pointer'],
    ] },
    { title: 'Edit', keys: [
      [['S'], 'Split at the playhead'],
      [['M'], 'Add a marker'],
      [['R'], 'Redo some seconds with AI'],
      [['N'], 'Snapping on or off'],
      [[cmd, 'D'], 'Duplicate'],
      [['Delete'], 'Delete what’s selected'],
      [[cmd, 'Z'], 'Undo (add Shift to redo)'],
      [['Esc'], 'Select nothing'],
    ] },
  ]
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} className="ed-keys-dialog">
      <div className="ed-keys-grid">
        {groups.map(g => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            <dl>
              {g.keys.map(([ks, what]) => (
                <div key={what}>
                  <dt>{ks.map(k => <kbd key={k}>{k}</kbd>)}</dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  )
}
