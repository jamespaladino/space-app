# Sweep

Scans one folder, explains in plain English what you could clean up, and lets you decide.

Nothing is ever deleted: approved items go to the macOS Trash, where Finder can put them back.

## Setup

Needs macOS and Node.js 20 or newer. There are no packages to install.

```sh
npm start                                 # scan, then review in your browser
npm start -- ~/Desktop                    # review another folder
npm start -- --dry-run                    # try everything without moving files
npm run scan                              # terminal report only: scan the folder in sweep.config.json
npm run scan -- ~/Desktop                 # scan another folder
npm run scan -- --all                     # show every row, not just the 15 largest per group
npm run --silent scan -- --json > out.json   # full detail
npm test                                  # uses a temporary folder, never your own
```

## The Sweep app

```sh
npm run install-app                  # build Sweep.app and put it in /Applications; run again to update
npm run install-app -- --every 30    # also open it every 30 days
```

This needs Apple's command line tools (`xcode-select --install`). The app runs the code in this
folder, so run the command again if you move the folder or Node.js. Changes to the code only need
Sweep to be quit and reopened.

Opening the app again while it's running brings up its page. It quits 10 minutes after you close
the last Sweep tab, or when you choose **Quit**.

**Settings** (the gear) also has the appearance: the same as your Mac, always light, or always dark.

### Opening automatically

Choose how often under **Settings** (the gear): never, or every 7, 14, 30 or 90 days. The wait is
counted from the last time you used Sweep. It only scans and opens the page; nothing moves until
you approve it.

macOS does a quick date check when you log in and at 10:00 each day, so a Mac that was asleep or off
catches up later. That check is `~/Library/LaunchAgents/local.sweep.schedule.plist`. **Never**
removes it, and so does `npm run install-app -- --every 0`. Choose Never before deleting the app.

## Permissions

macOS protects Downloads, Desktop and Documents. The first scan may ask whether Sweep
(or your terminal app, if you use `npm start`) can access the folder; click **Allow**. If you see "macOS would not let Sweep read…":

1. Open **System Settings > Privacy & Security > Files & Folders**.
2. Find Sweep, or the app you run it from (Terminal, iTerm or Visual Studio Code), and turn on the folder.
3. If it isn't listed, add the app under **Full Disk Access** instead.
4. Quit and reopen that app.

The first time you move something to the Trash, macOS asks whether Sweep or your terminal app can
control **Finder**. Click **OK**. If you declined earlier, turn it on under
**Privacy & Security > Automation**.

## Settings (`sweep.config.json`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `folder` | `~/Downloads` | Folder to scan |
| `maxDepth` | 5 | Folder levels to list items from (deeper files still count towards sizes) |
| `largeFileMB` / `largeFileIdleDays` | 500 / 90 | Large files not opened in this many days |
| `staleIdleDays` | 180 | Anything not opened in this many days |
| `screenshotAgeDays` | 30 | Screenshots older than this |
| `incompleteActiveHours` | 24 | An unfinished download that changed this recently is marked Review, not Safe |
| `port` | 4177 | Port for the review page (a free one is used if it's taken) |

## How verdicts work

- **Safe** items are ones a rule is confident about. **Review** items need your judgment.
- If several rules match, the most cautious verdict wins and every reason is shown. The exception
  is age: not being opened for a long time doesn't stop a duplicate or installer from being Safe.
- A duplicate in a different folder from its original is Review, since it may belong to a set.
- "Last opened" comes from Spotlight, or from the file's access time when Spotlight has no date.
  A file added, created or changed recently is never listed under Old files.
- Apps and other packages, and project folders (with `.git`, `package.json` and so on), are
  treated as one item, so Sweep never suggests removing a single file from inside them.
- Folders with no files at any depth are listed under Empty folders, always as Review. `.DS_Store`
  doesn't count as a file, but a symlink does. Of nested empty folders, only the outermost is listed.
- Symlinks are never followed.

## The review page

The server only listens on `127.0.0.1`, and the link contains a one-time key, so other websites
can't use it. It stops working when Sweep quits.
Open a category to see its items, and click a name for Quick Look.
Pointing at an item's name shows a card with its picture and details.

**Overview** lists what Sweep suggests removing. **Storage** shows every file by type, sized by the space it takes. You can select any file there,
including ones Sweep didn't suggest; the confirmation tells you how many of those are included.

Click the **folder name** at the top left to scan a different folder until you quit. To change the folder Sweep starts with,
edit `folder` in `sweep.config.json`.

## Moving to the Trash

Right before moving an item, Sweep checks that it still exists, is still inside the scanned folder,
and hasn't changed since the scan. For a duplicate or unzipped archive, it also checks that the
other copy is still there. Anything that fails is left alone and reported.

- To restore an item, open the Trash, right-click it and choose **Put Back**.
- Disk space is freed only when you empty the Trash.
- Sweep won't move items on external or network drives, because some have no Trash and Finder
  would delete the files for good.
- Every move is recorded in `~/Library/Application Support/Sweep/removed.json`.

## Files

Each rule is a small file in `src/rules/`. Sweep keeps file fingerprints in
`~/Library/Caches/Sweep` to make later scans faster; that folder can be deleted at any time.
