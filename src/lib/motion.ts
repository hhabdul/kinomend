/**
 * Action shots: one character performs a preset action (a right cross into a heavy bag first), drawn frame by
 * frame on the ChatGPT plan and finished in code: registration, a quality gate, a living camera, effects, light
 * and event sound. Shared by the browser and the server; nothing here touches files.
 */

export type PoseGuides = 'blender' | 'off'

/**
 * Who draws the frames. 'plan': GPT Image on the ChatGPT plan draws every drawing (about 37 pictures a shot, more with
 * redraws). 'blender': Blender draws the character itself as a toon cel (no pictures; only the background is painted).
 * 'redraw': Blender poses every frame as a toon cel, then the plan redraws them six to a picture in a hand-drawn style
 * (about 3 pictures a shot, plus the background).
 */
export type DrawnBy = 'plan' | 'blender' | 'redraw'

/** Blender draws the frames (on their own, or for the plan to redraw): the character's look comes from the words. */
export const blenderDraws = (by: DrawnBy) => by === 'blender' || by === 'redraw'

/** Frames the plan redraws in one picture (a 3x2 grid). Every picture after the first gives one cell to a drawing to match. */
export const REDRAW_PER_PICTURE = 6
/** Pictures the plan makes to redraw a shot's frames, first tries only (the prop rides in a spare cell). */
export const redrawPictures = (frames: number) => frames <= REDRAW_PER_PICTURE ? Math.min(frames, 1) : 1 + Math.ceil((frames - REDRAW_PER_PICTURE) / (REDRAW_PER_PICTURE - 1))

/** How the character looks when Blender draws it: read from the description once, then used for every frame. */
export type CelLook = {
  skin: string
  eyes: string
  build: 'lean' | 'average' | 'heavy'
  hair: { color: string; style: 'short' | 'spiky' | 'long' | 'ponytail' | 'buzz'; undercut: boolean; braid: boolean }
  top: { kind: 'none' | 'tank' | 'tshirt' | 'long-sleeve' | 'hoodie'; color: string; collar: boolean }
  belt: { color: string } | null
  bottoms: { kind: 'shorts' | 'trousers'; color: string }
  hands: { kind: 'gloves' | 'wraps' | 'bare'; color: string; accent: string | null }
  shoes: { color: string }
}

export type ActionPreset = {
  id: string
  label: string
  /** One line for the form. */
  hint: string
  seconds: number
  /** The prop the action needs, drawn once per shot (e.g. a heavy bag). */
  prop: string
}

export const ACTIONS: ActionPreset[] = [
  { id: 'right-cross', label: 'Right cross into a heavy bag', hint: 'Guard, load, a straight right into a hanging bag, recoil.', seconds: 2.3, prop: 'heavy bag' },
]

export type ActionBrief = {
  action: string
  /** Who performs it, in words (used to draw the model sheet when no sheet is given). */
  character: string
  /** Where it happens, in words (used to paint the background when none is given). */
  setting: string
  /** Library pictures the user picked instead of drawing them. */
  sheet?: string
  background?: string
  /** Blender pose guides: every drawing is traced over a 3D mannequin and checked against it. */
  poseGuides: PoseGuides
  /** Who draws the frames (absent on shots made before Blender could draw them: the plan). */
  drawnBy?: DrawnBy
}

export const drawnBy = (b: Pick<ActionBrief, 'drawnBy'>): DrawnBy => b.drawnBy ?? 'plan'

export type ActionStatus = 'working' | 'done' | 'failed' | 'stopped'
export type ActionStage = 'assets' | 'guides' | 'heroes' | 'drawings' | 'compositing' | 'done'

export type Candidate = {
  /** "job:<id>#n" in the library. */
  ref: string
  /** Scores against the pose guide (absent without guides). */
  iou?: number
  lowerIou?: number
  soleFront?: number
  soleRear?: number | null
  floorGap?: number
  /** Where registration placed the cel, in shot pixels (with guides). */
  place?: { left: number; top: number; width: number }
  /** How much of the square the figure fills (without guides: keeps the size steady). */
  height?: number
  fails: string[]
}

export type DrawingRecord = {
  frame: number
  /** Library job ids sent for this drawing, oldest first (one per round). */
  jobs: string[]
  candidates: Candidate[]
  chosen?: string
  /** No candidate passed after every round: the shot uses the best one and says so. */
  escalated?: boolean
  error?: string
  /** Bumped when every round came back unusable, so Try again sends fresh runs (new keys) instead of re-reading them. */
  attempt?: number
}

export type ActionShot = {
  id: string
  title: string
  brief: ActionBrief
  status: ActionStatus
  stage: ActionStage
  /** Plain words for what is happening now. */
  note: string
  error?: string
  /** The ChatGPT plan's picture limit ran out: the shot carries on by itself at this time. */
  waitingUntil?: number
  /** How many times in a row the shot has waited for the limit, and what the plan last said. */
  limitWaits?: number
  limitReason?: string
  createdAt: number
  updatedAt: number
  /** Library media links of the pictures the shot is built on. */
  assets: { sheet?: string; background?: string; prop?: string }
  /** Library jobs sent for the assets, so a restart waits on them instead of sending again. */
  assetJobs: { sheet?: string; background?: string; prop?: string }
  drawings: Record<string, DrawingRecord>
  /** The finished video in the library. */
  output?: { url: string; jobId: string; seconds: number }
  /** How the shot was made: picture runs, pictures the plan made (older shots don't have it), how many passed the gate first time, minutes. */
  usage: { runs: number; pictures?: number; firstTry: number; ms: number }
  /** Which Blender made the guides (for the record), or null without guides. */
  blender?: string | null
  /** Blender-drawn shots: the character's look, read from the description. */
  look?: CelLook
  /** Why Blender used its own colours instead of the words' (Try again reads the words again). */
  lookNote?: string
  /** Pictures taken from an earlier shot instead of drawn again (which ones). */
  reused?: ('sheet' | 'background' | 'prop')[]
}

export type MotionAbilities = {
  /** Blender found on this Mac, with its version, or why it can't be used. */
  blender: { found: boolean; version?: string; reason?: string }
  /** The ChatGPT plan is connected (drawings run on it at no cost per run); 'unknown' when it couldn't be checked. */
  plan: boolean | 'unknown'
  /** Why the plan couldn't be checked. */
  planError?: string
}

export const isWorking = (s: Pick<ActionShot, 'status'>) => s.status === 'working'

export const STAGE_LABEL: Record<ActionStage, string> = {
  assets: 'Character, setting and prop',
  guides: 'Pose guides',
  heroes: 'Key drawings',
  drawings: 'In-between drawings',
  compositing: 'Camera, effects and sound',
  done: 'Done',
}

/**
 * A step's name for this shot: Blender-drawn shots read their colours in the first step and draw in the second; shots
 * the plan redraws have Blender pose the frames, then the plan draw them.
 */
export const stageLabel = (stage: ActionStage, by: DrawnBy) =>
  blenderDraws(by) && stage === 'assets' ? 'Colours and background'
  : by === 'blender' && stage === 'guides' ? 'Blender draws the frames'
  : by === 'redraw' && stage === 'guides' ? 'Blender poses the frames'
  : by === 'redraw' && stage === 'drawings' ? 'ChatGPT draws the frames'
  : STAGE_LABEL[stage]

/** One drawing as the browser sees it: the chosen picture and how it got there. */
/** `blenderFrame`: no redraw came back usable, so the shot kept Blender's own frame (a redraw shot only). */
export type PublicDrawing = { frame: number; url?: string; escalated: boolean; blenderFrame: boolean; tries: number; score?: number }
export type PublicActionShot = Omit<ActionShot, 'drawings' | 'assetJobs'> & { drawings: PublicDrawing[] }

/** How many drawings a preset makes (the right cross: 17), for progress before the shot reports its own. */
export const DRAWINGS_PER_SHOT: Record<string, number> = { 'right-cross': 17 }
