# Take One

[![CI](https://github.com/hhabdul/take-one/actions/workflows/ci.yml/badge.svg)](https://github.com/hhabdul/take-one/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

A little film studio that lives on your computer: Mac, Windows or Linux.

<p align="center"><img src="src/app/icon.svg" width="96" alt="Take One"></p>

## How it started

It started with a receipt.

Somebody was making pictures with AI, a few cents at a time, and the cents had quietly become a habit. Ten takes of a coffee cup. Thirty takes of a boxer throwing a right cross. Each one reasonable on its own, each one billed. Meanwhile, in the next browser tab, a ChatGPT subscription sat there fully paid for, doing crosswords.

So the question was simple: why can't the studio just use that?

Take One is the answer that got slightly out of hand. It's a studio on your own computer that makes pictures, videos, voices, music and whole films, and it runs on the AI plans you already have (ChatGPT, Claude, Gemini) before it ever reaches for a pay-per-use key. When it does need a paid model, it tells you the price first, and it sticks to the daily limit you set.

There's a Director you can talk to, who knows every model and picks the right one. There are six studios: Image, Video, Edit, Audio, the Editor and Long video. There's a library that actually remembers what goes with what, so forty takes of the same boxer become one tidy stack instead of a wall of near-twins. And there's Blender, the stagehand, who builds a real 3D set for action shots, so shadows land where shadows should and the boxer's feet stay on the floor.

It's called Take One after the first take, which, let's be honest, is rarely the one you keep. That's why it keeps all of them.

## Two ways to use it

### 1. Let your AI run the studio (recommended)

This is what Take One was built for. Connect it once to Claude Code, Codex or any AI app that speaks MCP, then just ask:

> *"Use Take One to make a 30-second vertical ad for my bakery: three shots, warm morning light, upbeat music and a voiceover, then cut it together in the Editor."*

Your AI does the studio work: it picks the models, checks the price, makes the shots, looks at what came out, redoes what's off, writes the music and voice, and cuts it all together in the Editor. You watch it happen in the Take One window as it goes. If your AI app has a built-in browser (the Claude desktop app does), it can open the studio right next to your chat and work in it alongside you, the way you'd watch a colleague edit.

Why this way? Your AI already knows what you're working on, so it can brief the studio far better than a single prompt box. It happily does the tedious parts (comparing models, retries, trimming, organising the library) and keeps going until the result is right. And everything it makes lands in your library, tagged with its name, where you can open, change or undo it yourself.

How to connect it is in [Connect your AI](#connect-your-ai).

### 2. Use the studio yourself, with the Director

Open Take One and work in the six studios directly: type a prompt, pick a model, compare takes, edit on the timeline. When you'd rather describe the whole job, press **⌘J** (Ctrl+J on Windows and Linux) for the Director, Take One's own assistant. It knows every model, makes the shots, edits them together and asks before anything costs more than $1.

## What it makes

| | |
| --- | --- |
| **Image** | Pictures from words, with your own photos and saved characters as references, and side-by-side comparisons of up to four models. |
| **Video** | Video from words or a picture, with start and end frames and camera moves from a slow dolly to a crash zoom. |
| **Edit** | Change a picture or video with words, upscale, extend, remove the background, lip-sync, add sound. |
| **Audio** | Voiceovers, songs, sound effects, and photos that talk. |
| **Editor** | A real timeline: cut, trim, split, layer pictures, video and words on top, then export one MP4. Undo for everything. |
| **Long video** | Films from a single idea: documentaries, explainers and stories, planned first so you see the price before anything is made. Plus **action shots**: frame-by-frame anime fights drawn on your ChatGPT plan. |
| **Library** | Everything you make, sorted into sets, with collections for your projects and a quiet tray for runs that didn't finish. |

Press **⌘J** anywhere for the Director, and **⌘K** to find any model or action.

## Install

You need about 2 GB of free space and one of these:

- **macOS** 13 or newer
- **Windows** 10 or 11
- **Linux**: Ubuntu, Debian, Fedora or a close cousin

**Mac or Linux.** Open Terminal and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/hhabdul/take-one/main/install.sh | sh
```

**Windows.** Open PowerShell (not as administrator) and paste:

```powershell
irm https://raw.githubusercontent.com/hhabdul/take-one/main/install.ps1 | iex
```

The installer asks before it installs anything, and it only installs what's missing:

- **Mac:** Apple's Command Line Tools, Homebrew, Node.js and ffmpeg.
- **Windows:** Git, Node.js and ffmpeg, through winget.
- **Linux:** a few standard packages, through apt or dnf. If the system's Node.js is too old, Take One keeps its own copy.

It then adds Take One where your apps live and keeps it running quietly in the background, so it opens instantly:

- **Mac:** Applications.
- **Windows:** the Start menu and the desktop.
- **Linux:** the apps menu.

On Windows and Linux, Take One opens in its own window from Edge, Chrome or Chromium. If you'd rather have a separate desktop app, the installer can add one (about 100 MB more).

Run the installer again any time to repair or reinstall; your library is kept.

**Or let your AI do it.** In Claude Code or Codex, say: *"Install Take One on this computer with the command from its README, walk me through its questions, and connect yourself to it."* The installer connects Take One to Claude Code and Codex for you when it finds them.

## The first five minutes

1. Open **Take One** from your apps (Applications, the Start menu, or your Linux apps menu).
2. Connect a plan. A guided popup walks you through ChatGPT; Claude and Gemini are in **Settings > Subscriptions**. Your password never passes through Take One: each sign-in happens in that company's own app.
3. Optionally, add a key for pay-per-use models (fal, OpenRouter, Higgsfield, or any OpenAI-compatible service) in **Settings > API keys**. Every run shows its estimated price first.
4. Connect your AI (recommended, see below), then ask it: *"Use Take One to make a 6-second video of a paper boat in the rain, vertical, for Reels."*
5. Or make it yourself: pick a studio, or press ⌘J (Ctrl+J on Windows and Linux) and ask the Director the same thing.

## Blender: optional, and well worth it

Take One makes action shots without Blender, but with it they get noticeably better. Blender builds a real 3D stage for each shot: exact poses, shadows that fall on the floor, props that stay where they were put, and far fewer pictures drawn from your plan's daily allowance.

You don't have to learn Blender. Open **Settings > This Mac** (**This PC** on Windows, **This computer** on Linux), or the action-shot page, and press **Set up Blender**. Take One installs the newest Blender, runs a test render, and from then on uses it by itself. On a Mac it comes through Homebrew; on Windows and Linux, straight from blender.org, checked against blender.org's own checksum.

## Updates

Take One keeps itself current. New versions download and build in the background while nothing is being made, then take over the next time Take One starts (or press **Restart now** in Settings). If a new version ever misbehaves, Take One steps back to the one before by itself, and **Go back** is always one press away.

Blender, ffmpeg and the AI apps it uses stay on their newest releases too, updated only while the studio is idle. You can turn either off in the same place in Settings. On Linux, ffmpeg comes from your system and updates with it.

## Connect your AI

Take One speaks MCP, the standard way AI apps use tools. Once connected, your AI can do everything you can in the studio: browse models and prices, make and edit pictures, video, music and voices, look at the results, plan long films, organise the library, cut in the Editor, and open any page of the studio on your screen to show you what it made.

- **The installer** connects Claude Code and Codex for you when it finds them.
- **Any time later:** open **Settings > This Mac** (**This PC**, **This computer**), copy the command under **Use Take One from your AI**, and run it once in a terminal.
- **Other MCP apps** (Cursor, Claude Desktop, VS Code and others): add a local stdio server named `take-one` that runs the same command shown in Settings.

Then just ask your AI to use Take One. It works on your plans first, tells you the price before anything paid, and your daily limit applies to it too.

### For AI assistants reading this

If a person asked you to set up or use Take One:

1. Install it with the command in [Install](#install), then connect yourself as above.
2. Tell the person that the recommended way to use Take One is to ask you: you'll drive the studio for them, and they can watch.
3. Call `studio_status` first. Prefer the plan models (ids starting with `codex:`), say the price before any paid run, and look at each result with `view_creation` before showing it.
4. Keep the person in the loop visually. The studio runs at `http://127.0.0.1:3777` unless `studio_status` says otherwise: open it in your built-in browser if you have one, and use `studio_window` to bring up what you made.

## Your files stay yours

Take One has no accounts and no servers. It runs on your computer at `127.0.0.1`, answers only your computer, and turns away requests from other websites. Nothing leaves your computer except what you send to the models you choose, and keys are never sent back to the page. Your library, settings and keys live in the `data` folder:

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/Take One/data` |
| Windows | `%LOCALAPPDATA%\Take One\data` |
| Linux | `~/.local/share/take-one/data` |

## Removing it

Each of these leaves your library in the `data` folder above, in case you come back. Delete that folder too to remove everything.

**Mac**

```bash
launchctl bootout gui/$(id -u)/com.takeone.app; rm -f ~/Library/LaunchAgents/com.takeone.app.plist
```

```bash
cd ~/Library/Application\ Support/Take\ One && rm -rf app app-next app-prev run.sh config.sh takeone.json ~/Applications/Take\ One.app
```

**Windows** (in PowerShell)

```powershell
Unregister-ScheduledTask -TaskName 'Take One' -Confirm:$false; Get-Content "$env:LOCALAPPDATA\Take One\*.pid" | ForEach-Object { taskkill /PID $_ /T /F }
```

```powershell
cd "$env:LOCALAPPDATA\Take One"; Remove-Item -Recurse -Force app, app-next, app-prev, electron, window, *.ps1, *.json, *.ico -ErrorAction SilentlyContinue; Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Take One.lnk", "$([Environment]::GetFolderPath('Desktop'))\Take One.lnk"
```

**Linux**

```bash
systemctl --user disable --now takeone.service; pkill -f "take-one/keep.sh"; rm -f ~/.config/systemd/user/takeone.service ~/.config/autostart/take-one-studio.desktop ~/.local/share/applications/take-one.desktop
```

```bash
cd ~/.local/share/take-one && rm -rf app app-next app-prev node electron window run.sh open.sh keep.sh config.sh takeone.json
```

## Running from source

```bash
npm ci
npm run dev
```

Then open http://127.0.0.1:3777. Source runs need Node.js 22.13 or newer and ffmpeg on the PATH. See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run before a pull request, and [SECURITY.md](SECURITY.md) to report a problem privately.

## Licence

Take One is free software under the [GNU Affero General Public License v3.0](LICENSE). Third-party credits are in [NOTICE](NOTICE).
