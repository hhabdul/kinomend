import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/client/api'
import { useApp } from '../AppState'
import { Dialog } from '../Chrome'
import { Icon } from '../Icon'
import { onRovingKeys, rovingTab } from '../roving'

type Item = { ref: string; url: string; kind: 'audio' | 'video'; title: string }

/** Sound files the music lane takes, for the file picker. Videos give their sound. */
const ACCEPT = 'audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.oga,.opus,.aif,.aiff,.caf,video/*'

/**
 * Music for the music lane: a sound file from this computer (WAV, MP3, M4A, FLAC and the rest), or any
 * sound or video with sound already in the library. Each one can be heard before it's added.
 */
export function AddMusicDialog({ onClose, onPick, onMake }: { onClose: () => void; onPick: (ref: string, title?: string) => Promise<unknown> | void; /** Opens the music maker instead. */ onMake?: () => void }) {
  const { jobs, toast } = useApp()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState<string | null>(null)
  const [kind, setKind] = useState<'audio' | 'video'>('audio')
  const [playing, setPlaying] = useState<string | null>(null)
  const [limit, setLimit] = useState(40)
  const player = useRef<HTMLAudioElement | null>(null)
  // However the dialog goes away, its preview stops with it.
  useEffect(() => {
    const preview = player
    return () => { preview.current?.pause() }
  }, [])

  const all = useMemo(() => jobs
    .filter(j => j.status === 'done' && !j.trashedAt)
    .flatMap(j => j.outputs.map((o, i) => ({ o, i, j })))
    .filter(({ o }) => o.kind === 'audio' || o.kind === 'video')
    .map(({ o, i, j }): Item => ({ ref: `job:${j.id}#${i + 1}`, url: o.url, kind: o.kind as Item['kind'], title: (o.kind === 'audio' && j.prompt.trim()) || j.modelTitle })), [jobs])
  const counts = { audio: all.filter(x => x.kind === 'audio').length, video: all.filter(x => x.kind === 'video').length }
  const items = all.filter(x => x.kind === kind)

  const stop = () => { player.current?.pause(); setPlaying(null) }
  const listen = (x: Item) => {
    if (playing === x.ref) { stop(); return }
    player.current?.pause()
    const a = new Audio(x.url)
    player.current = a
    a.onended = () => setPlaying(cur => (cur === x.ref ? null : cur))
    a.play().then(() => { if (player.current === a) setPlaying(x.ref) }).catch(e => {
      // Pressing another sound before this one started isn't a failure.
      if ((e as Error).name === 'AbortError' || player.current !== a) return
      toast({ text: 'That sound couldn’t be played here.', tone: 'error' })
    })
  }
  const close = () => { stop(); onClose() }
  const pick = (ref: string, title?: string) => { stop(); onPick(ref, title) }

  const upload = async (file: File | undefined) => {
    if (!file) return
    setUploading(file.name)
    try {
      const r = await api.upload(file)
      pick(r.url, file.name.replace(/\.[^.]+$/, ''))
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' })
    } finally {
      setUploading(null)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <Dialog title="Add music" onClose={close} className="wide">
      <div className="ed-music-from">
        <button className="secondary" onClick={() => input.current?.click()} disabled={!!uploading} aria-busy={!!uploading}>
          <Icon name="plus" />{uploading ? `Adding ${uploading}` : 'From your computer'}
        </button>
        {onMake && <button className="secondary" onClick={() => { stop(); onMake() }}><Icon name="beat" />Make your own</button>}
        <span className="tiny faint">WAV, MP3, M4A, AAC, FLAC, OGG or Opus, or a video for its sound.</span>
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={e => upload(e.target.files?.[0])} />
      </div>
      <div className="segmented" role="tablist" aria-label="From your library" style={{ margin: '.2rem 0 1rem' }} onKeyDown={onRovingKeys}>
        <button role="tab" id="am-tab-audio" aria-controls="am-panel" aria-selected={kind === 'audio'} tabIndex={rovingTab(kind === 'audio')} onClick={() => setKind('audio')}>Sounds <span className="faint num">{counts.audio}</span></button>
        <button role="tab" id="am-tab-video" aria-controls="am-panel" aria-selected={kind === 'video'} tabIndex={rovingTab(kind === 'video')} onClick={() => setKind('video')}>Videos <span className="faint num">{counts.video}</span></button>
      </div>
      <div role="tabpanel" id="am-panel" aria-labelledby={kind === 'audio' ? 'am-tab-audio' : 'am-tab-video'}>
      {items.length ? (
        <ul className="ed-sound-list">
          {items.slice(0, limit).map(x => (
            <li key={x.ref}>
              <button className="icon-button" onClick={() => listen(x)} aria-label={playing === x.ref ? `Stop ${x.title}` : `Listen to ${x.title}`}>
                <Icon name={playing === x.ref ? 'stop' : 'play'} />
              </button>
              <span className="ed-sound-name">{x.title}</span>
              <button className="secondary" onClick={() => pick(x.ref)}>Add</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ed-empty-note">{kind === 'audio' ? 'No sounds in your library yet. Add one from your computer, or make one in the Audio studio.' : 'No videos in your library yet.'}</p>
      )}
      {items.length > limit && <div className="center-actions"><button className="secondary" onClick={() => setLimit(l => l + 40)}>Show more</button></div>}
      </div>
    </Dialog>
  )
}
