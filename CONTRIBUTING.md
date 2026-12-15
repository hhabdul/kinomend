# Contributing

Thanks for wanting to make Kinomend better. A few things keep it pleasant for everyone.

## Running it from source

```bash
git clone https://github.com/hhabdul/kinomend.git kinomend
cd kinomend
npm ci
npm run dev
```

Then open http://127.0.0.1:3777. Your creations, settings and keys go in `data/` (ignored by git). Set
`STUDIO_DATA_DIR` to keep them somewhere else.

You'll want Node.js 22.13 or newer and ffmpeg (`brew install ffmpeg`). Blender is optional; the app offers to set it
up.

## Before you open a pull request

```bash
npm run typecheck
npm run lint
npm run check
```

All three should pass. `npm run check` is the test suite: please add a check for the behaviour you change, one that
fails without your change.

## How the app is meant to feel

- One job per screen, one main action, and every press answers.
- Plain words. No internal names, no jargon in what the user reads.
- Nothing is lost: drafts survive a reload, reversible actions get an Undo, and only permanent deletes ask first.
- It runs on the user's Mac and talks only to the services they connect. Keep it that way.

## Licence

Kinomend is licensed under the GNU Affero General Public License v3.0 only. By contributing, you agree that your
contribution is licensed the same way.
