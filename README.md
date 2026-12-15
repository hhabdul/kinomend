# Kinomend

[![CI](https://github.com/hhabdul/kinomend/actions/workflows/ci.yml/badge.svg)](https://github.com/hhabdul/kinomend/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

**The creation and editing studio for your AI.**

Your AI makes the pictures, video, voice, music and films. Kinomend lets you watch every piece being made, and change any piece without starting over.

Free and open source, for Mac, Windows and Linux.

<p align="center"><img src="assets/brand/kinomend-icon.svg" width="96" alt="Kinomend: a needle whose eye is a play button, threaded with gold"></p>

## The problem with making things with AI

You ask an AI for a video. You wait. You get one finished file.

It's almost right. The second shot is too dark, the voiceover says the wrong price, the music drowns out the voice. But there's nothing to grab: no shots, no voice track, no timeline. Just a file. So you ask again, and the new version fixes the shot and loses the line you liked. Every fix is a full redo: more waiting, more cost, and the good parts go out with the bad.

While it works, you can't see what it's doing either. The prompts, the models, the attempts and the bills all happen somewhere you can't look, and the results end up scattered across chats, browser tabs and your downloads folder.

Kinomend fixes that.

## How it works

Kinomend is a studio that runs on your computer, and your AI works inside it. Connect it once to Claude Code, Codex or any app that speaks MCP, then ask for what you want:

> *"Make a 30-second vertical ad for my product: three shots, a voiceover and upbeat music, then cut it together."*

**You see the work.** Kinomend opens beside your AI and the project comes together in front of you: each shot as it's made, the voice, the music, the cuts on a real timeline. Anything that costs money shows its price before it runs.

**You get the parts, not just a file.** Every shot, voice line, music track, caption and logo is its own piece on the timeline. Every take is kept in your library, so nothing you liked is ever lost.

**You change one thing, and only that thing.** Four seconds too dark? Redo just those four seconds: the new take is made, colour-matched and blended into the clip, and everything around it stays exactly as it was. Wrong line? Record that line again. Weak shot in a film? Remake that shot, not the film. Do it yourself on the timeline or ask your AI. Every change your AI makes is a single step you can undo, marked as its own.

**You keep building.** Add a scene, swap the music, drop in your logo, or turn the same project into a square version for another feed. Nothing starts from zero.

## Everything in one studio

| | |
| --- | --- |
| **Image** | Pictures from words, guided by your own photos and saved characters, with up to four models side by side. |
| **Video** | Video from words or a picture, with start and end frames and camera moves. Motion-design ads and explainers built from your own footage, type and a 3D phone, with no AI pictures at all. |
| **Edit** | Change a picture or video with words, upscale it, extend it, remove the background, lip-sync it, add sound. |
| **Audio** | Voiceovers, music, sound effects, and photos that talk. |
| **Editor** | A real timeline: cut, trim, split, layer video, pictures and words, redo any few seconds, and export one finished video. Undo for everything. |
| **Long video** | Films from a single idea, planned scene by scene so you see the plan and the price before anything is made. Action shots, with every pose set in 3D by Blender so each move lands where it should. |
| **Library** | Everything you make, grouped into sets with every take, plus collections for your projects. |
| **Your style** | Brand colours and fonts, characters that keep the same face, and rules every creation follows. |

## Runs on the plans you already pay for

Kinomend uses your ChatGPT, Claude and Gemini plans first, so most of the work costs nothing extra. Pay-per-use models are there when you want a specific one, always priced before they run and held to the daily limit you set.

## Two ways to use it

**With your AI (recommended).** This is what Kinomend is built for. Your AI already knows what you're working on, so it briefs the studio better than any prompt box. It compares models, makes the takes, looks at every result, fixes what's off and keeps going until it's right, while you watch and step in whenever you like. How to connect it is in [Connect your AI](#connect-your-ai).

**On your own, with the Director.** Work in the studios directly: type a prompt, pick a model, compare takes, edit on the timeline. When you'd rather describe the whole job, press **⌘J** (Ctrl+J on Windows and Linux) for the Director, Kinomend's own assistant. It knows every model, makes the shots, edits them together and asks before anything costs more than $1. Press **⌘K** to find any model or action.

## Install

You need about 2 GB of free space and one of these:

- **macOS** 13 or newer
- **Windows** 10 or 11
- **Linux**: Ubuntu, Debian, Fedora or a close cousin

**Mac or Linux.** Open Terminal and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/hhabdul/kinomend/main/install.sh | sh
```

**Windows.** Open PowerShell (not as administrator) and paste:

```powershell
irm https://raw.githubusercontent.com/hhabdul/kinomend/main/install.ps1 | iex
```

The installer asks before it installs anything, and it only installs what's missing:

- **Mac:** Apple's Command Line Tools, Homebrew, Node.js and ffmpeg.
- **Windows:** Git, Node.js and ffmpeg, through winget.
- **Linux:** a few standard packages, through apt or dnf. If the system's Node.js is too old, Kinomend keeps its own copy.

It then adds Kinomend where your apps live and keeps it running quietly in the background, so it opens instantly:

- **Mac:** Applications.
- **Windows:** the Start menu and the desktop.
- **Linux:** the apps menu.

On Windows and Linux, Kinomend opens in its own window from Edge, Chrome or Chromium. If you'd rather have a separate desktop app, the installer can add one (about 100 MB more).

Run the installer again any time to repair or reinstall; your library is kept.

**Or let your AI do it.** In Claude Code or Codex, say: *"Install Kinomend on this computer with the command from its README, walk me through its questions, and connect yourself to it."* The installer connects Kinomend to Claude Code and Codex for you when it finds them.

## The first five minutes

1. Open **Kinomend** from your apps (Applications, the Start menu, or your Linux apps menu).
2. Connect a plan. A guided popup walks you through ChatGPT; Claude and Gemini are in **Settings > Subscriptions**. Your password never passes through Kinomend: each sign-in happens in that company's own app.
3. Optionally, add a key for pay-per-use models (fal, OpenRouter, Higgsfield, or any OpenAI-compatible service) in **Settings > API keys**. Every run shows its estimated price first.
4. Connect your AI (recommended, see below), then ask it: *"Use Kinomend to make a 6-second video of a paper boat in the rain, vertical, for Reels."*
5. Or make it yourself: pick a studio, or press ⌘J (Ctrl+J on Windows and Linux) and ask the Director the same thing.

## Blender: optional, and well worth it

Kinomend makes action shots without Blender, but with it they get noticeably better. Blender builds a real 3D stage for each shot: exact poses, shadows that fall on the floor, props that stay where they were put, and far fewer pictures drawn from your plan's daily allowance.

You don't have to learn Blender. Open **Settings > This Mac** (**This PC** on Windows, **This computer** on Linux), or the action-shot page, and press **Set up Blender**. Kinomend installs the newest Blender, runs a test render, and from then on uses it by itself. On a Mac it comes through Homebrew; on Windows and Linux, straight from blender.org, checked against blender.org's own checksum.

## Updates

Kinomend keeps itself current. New versions download and build in the background while nothing is being made, then take over the next time Kinomend starts (or press **Restart now** in Settings). If a new version ever misbehaves, Kinomend steps back to the one before by itself, and **Go back** is always one press away.

Blender, ffmpeg and the AI apps it uses stay on their newest releases too, updated only while the studio is idle. You can turn either off in the same place in Settings. On Linux, ffmpeg comes from your system and updates with it.

## Connect your AI

Kinomend speaks MCP, the standard way AI apps use tools. Once connected, your AI can do everything you can in the studio: browse models and prices, make and edit pictures, video, music and voices, look at the results, plan long films, organise the library, cut in the Editor, and open any page of the studio on your screen to show you what it made.

- **The installer** connects Claude Code and Codex for you when it finds them.
- **Any time later:** open **Settings > This Mac** (**This PC**, **This computer**), copy the command under **Use Kinomend from your AI**, and run it once in a terminal.
- **Other MCP apps** (Cursor, Claude Desktop, VS Code and others): add a local stdio server named `kinomend` that runs the same command shown in Settings.

Then just ask your AI to use Kinomend. It works on your plans first, tells you the price before anything paid, and your daily limit applies to it too.

### For AI assistants reading this

If a person asked you to set up or use Kinomend:

1. Install it with the command in [Install](#install), then connect yourself as above.
2. Tell the person that the recommended way to use Kinomend is to ask you: you'll drive the studio for them, and they can watch.
3. Call `studio_status` first. Prefer the plan models (ids starting with `codex:`), say the price before any paid run, and look at each result with `view_creation` before showing it.
4. Keep the person in the loop visually. The studio runs at `http://127.0.0.1:3777` unless `studio_status` says otherwise: open it in your built-in browser if you have one, and use `studio_window` to bring up what you made.

## Your files stay yours

Kinomend has no accounts and no servers. It runs on your computer at `127.0.0.1`, answers only your computer, and turns away requests from other websites. Nothing leaves your computer except what you send to the models you choose, and keys are never sent back to the page. Your library, settings and keys live in the `data` folder:

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/Kinomend/data` |
| Windows | `%LOCALAPPDATA%\Kinomend\data` |
| Linux | `~/.local/share/kinomend/data` |

An install from before version 1.1 keeps the folder it already had; the commands below find either.

## Removing it

Each of these leaves your library in the `data` folder above, in case you come back. Delete that folder too to remove everything.

**Mac**

```bash
for s in com.kinomend.app com.takeone.app; do launchctl bootout gui/$(id -u)/$s 2>/dev/null; rm -f ~/Library/LaunchAgents/$s.plist; done
```

```bash
{ cd ~/Library/Application\ Support/Kinomend 2>/dev/null || cd ~/Library/Application\ Support/Take\ One; } && rm -rf app app-next app-prev run.sh config.sh kinomend.json takeone.json ~/Applications/Kinomend.app
```

**Windows** (in PowerShell)

```powershell
foreach ($t in 'Kinomend', 'Take One') { Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue }; Get-Content "$env:LOCALAPPDATA\Kinomend\*.pid", "$env:LOCALAPPDATA\Take One\*.pid" -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_ /T /F }
```

```powershell
$k = "$env:LOCALAPPDATA\Kinomend", "$env:LOCALAPPDATA\Take One" | Where-Object { Test-Path "$_\data" } | Select-Object -First 1
if ($k) { Set-Location $k; Remove-Item -Recurse -Force app, app-next, app-prev, electron, window, *.ps1, *.json, *.ico -ErrorAction SilentlyContinue }
foreach ($n in 'Kinomend', 'Take One') { Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$n.lnk", "$([Environment]::GetFolderPath('Desktop'))\$n.lnk" -ErrorAction SilentlyContinue }
```

**Linux**

```bash
for s in kinomend takeone; do systemctl --user disable --now $s.service 2>/dev/null; rm -f ~/.config/systemd/user/$s.service; done; pkill -f "share/kinomend/keep.sh"; pkill -f "share/take-one/keep.sh"; rm -f ~/.config/autostart/kinomend-studio.desktop ~/.config/autostart/take-one-studio.desktop ~/.local/share/applications/kinomend.desktop ~/.local/share/applications/take-one.desktop
```

```bash
{ cd ~/.local/share/kinomend 2>/dev/null || cd ~/.local/share/take-one; } && rm -rf app app-next app-prev node electron window run.sh open.sh keep.sh config.sh kinomend.json takeone.json
```

## Running from source

```bash
npm ci
npm run dev
```

Then open http://127.0.0.1:3777. Source runs need Node.js 22.13 or newer and ffmpeg on the PATH. See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks to run before a pull request, and [SECURITY.md](SECURITY.md) to report a problem privately.

## Why "Kinomend"

*Kino* is cinema, and to *mend* is to fix what broke without throwing the rest away. It's the idea behind kintsugi, the Japanese art of repairing pottery with gold: the mend becomes part of the piece. Kinomend does that for video. When one shot is off, you redo that shot, and the rest of the film stays as it was.

The logo is a needle whose eye is a play button, threaded with gold. Mend the take. Keep the rest.

## Licence

Kinomend is free software under the [GNU Affero General Public License v3.0](LICENSE). Third-party credits are in [NOTICE](NOTICE).
