# Security

## How Kinomend is meant to run

Kinomend is a local app. Its server listens on 127.0.0.1 only, and `src/proxy.ts` turns away requests whose Host isn't
a local name, and changes (anything but reading) whose Origin isn't the studio itself, so other websites open in your
browser can't use it. The one exception is `/api/public/`: signed, expiring links to single files, which some models
need in order to read a picture you gave them. They only ever read, and only with a valid signature. API keys stay in your data folder
(`~/Library/Application Support/Kinomend/data` when installed, or the folder an install from before version 1.1 already had; `data/` from source) and are never sent back to the
browser.

Don't put Kinomend on a network address or behind a public tunnel: it has no accounts or passwords, because it
expects to be reached only from your own Mac.

## Reporting a problem

Please report security problems privately, through this repository's "Report a vulnerability" button (GitHub private
vulnerability reporting), not in a public issue. Include what you found, how to reproduce it, and what it lets
someone do. You'll get an answer within a week.
