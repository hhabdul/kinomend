import { promises as fs } from 'node:fs'
import path from 'node:path'
import { bad, fail } from '@/lib/server/http'
import { kindOf } from '@/lib/server/jobs'
import { MEDIA_DIR, newId } from '@/lib/server/store'

/** Saves a dropped file locally. It is sent to fal only when a generation needs it. */
export async function POST(request: Request) {
  try {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return bad('No file was attached.')
    if (file.size > 500 * 1024 * 1024) return bad('That file is over 500 MB. Try a shorter or smaller version.', 413)
    const ext = (path.extname(file.name).slice(1) || file.type.split('/')[1] || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5)
    const name = `${newId('u')}.${ext}`
    const dir = path.join(MEDIA_DIR, 'uploads')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, name), Buffer.from(await file.arrayBuffer()))
    return Response.json({ url: `/api/media/uploads/${name}`, kind: kindOf(file.type, name), name: file.name })
  } catch (error) {
    return fail(error)
  }
}
