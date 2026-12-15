import { ACTIONS, DRAWINGS_PER_SHOT, redrawPictures, type ActionPreset } from './motion'

/**
 * Where Blender makes Kinomend's results precise, said once for every AI that drives the studio (the MCP server's
 * instructions, the Director's brief) and matched against prompts so the studio can point people there too.
 * Shared by the browser, the server and the MCP server; nothing here touches files.
 */

/**
 * The words that mean each action preset in a prompt. Every preset in ACTIONS has an entry (a test checks). Words with
 * an everyday meaning ("punch" in a drink or a design brief, "boxer" the dog, "heavy bag" of shopping) only count
 * next to a fighting verb or object, so the tip stays rare and right.
 */
export const ACTION_WORDS: Record<string, RegExp> = {
  'right-cross': new RegExp([
    'right cross',
    'straight right',
    // punching someone or something, not a drink, a hole punch or "more punch"
    '(?<!(?:fruit|rum|hole|more|extra|some|a|of|with|real) )punch(?:es|ing|ed)? (?:a|the|into|at|through|his|her|their|its)\\b',
    '(?:hits?|hitting|strikes?|striking|pounds?|pounding|works?|working) (?:a|the) (?:heavy|punching) bag',
    '(?:punching|boxing|kickboxing) (?:a|the) (?:heavy |punching )?bag',
    'boxer (?:throws?|throwing|punch(?:es|ing)?|hits?|hitting|strikes?|striking)',
    'throws? a (?:right|punch|cross|straight)',
  ].map(p => `\\b${p}`).join('|'), 'i'),
}

/** Lower-case, hyphens and runs of spaces read as one space, so "right-cross" and "right  cross" match too. */
const normal = (s: string) => s.slice(0, 4000).toLowerCase().replace(/[-‐-―]+/g, ' ').replace(/\s+/g, ' ')

/** The action preset a prompt describes, if any: its move can be made as an Action shot. */
export function actionFor(prompt: string): ActionPreset | null {
  const text = normal(prompt)
  return ACTIONS.find(a => ACTION_WORDS[a.id]?.test(text)) ?? null
}

/** The moves an Action shot can do today, in words: "a right cross into a heavy bag". */
export const actionMoves = () => ACTIONS.map(a => a.label.charAt(0).toLowerCase() + a.label.slice(1)).join('; ')

/** Plan pictures a redraw shot of the first preset takes on its first tries (the background is one more). */
const redrawCount = () => redrawPictures(DRAWINGS_PER_SHOT[ACTIONS[0].id] ?? 17)

/** One paragraph for an AI driving the studio: when to reach for Blender instead of plain prompting. */
export function blenderGuidance(): string {
  return [
    'Blender makes motion precise. Kinomend uses Blender (free, on this computer; studio_status says whether it is ready) where prompting alone drifts: limbs, contact and timing.',
    `When a request is a character doing a move Action shots know (${actionMoves()}), make an Action shot with action_shot_start instead of generate or a paid video model: Blender sets every pose and the timing, then the user’s ChatGPT plan draws the frames, so the hit lands where it should.`,
    `drawn_by "redraw" is the recommended look (Blender poses, the plan redraws in a hand-drawn style: about ${redrawCount()} plan pictures plus the background, roughly 15 minutes); "blender" is Blender’s own toon frames (fastest, simpler look); "plan" draws every frame on the plan over Blender pose guides (a picture or more per drawing).`,
    'Before you build anything in Blender, with this studio or with a Blender MCP, call blender_skills with a task: it returns the specialist guides (the Blender Skills pack: hard surface, rigging, animation, materials, lighting, cameras, environments, QA) to read first, director first. Follow them, and run the validation checklist before you call a build done. The studio’s own 3D scenes already follow the same guides.',
    'Look at the finished shot with view_creation before presenting it: action_shot reports drawings that missed their pose. If Blender is missing, tell the user it is free and the studio sets it up under Settings, rather than falling back silently to a less precise route.',
  ].join(' ')
}
