# Video Grabber

**English** · [Українською](README.md)

A browser extension for Chrome-based browsers (Dia, Chrome, Arc, Brave, Edge, Vivaldi, Opera) on Mac and Windows that finds the video on a page and saves it as a regular MP4.

**Tested:** Dia, Chrome and Vivaldi on Mac. It should work the same on Windows and in other browsers, but that hasn't been tested yet — if you try it, please let me know.

## Install

1. **[Download Video-Grabber.zip](https://github.com/oksanasynytsiaaa-cell/video-grabber/releases/latest/download/Video-Grabber.zip)** — the file downloads right away.
2. Unzip the archive (on Mac, double-click it; on Windows, right-click → Extract All) and move the **Video Grabber** folder somewhere permanent, for example to Documents. Don't delete or move this folder later: without it the extension disappears from your browser.
3. Open your browser's extensions page: `dia://extensions`, `chrome://extensions`, `arc://extensions`, `brave://extensions`, `edge://extensions`, `vivaldi://extensions` or `opera://extensions`.
4. Turn on **Developer mode** (top right in most browsers, on the left in Edge).
5. Click **Load unpacked** and choose the **Video Grabber** folder.
6. Pin the Video Grabber icon to the browser toolbar.

Step-by-step PDF guide: **[Video-Grabber-install-guide-EN.pdf](https://github.com/oksanasynytsiaaa-cell/video-grabber/releases/latest/download/Video-Grabber-install-guide-EN.pdf)**

The browser may now and then remind you about "developer mode extensions". That's normal; you can close it.

## Update

Download the new archive from the same link, replace the contents of the folder with the new files, and click ⟳ on the Video Grabber card on the extensions page.

## How to use

1. Open a page with a video. Pressing Play isn't required, but with it the extension knows exactly which video you're watching.
2. Click the Video Grabber icon. The video in the player comes first; other videos on the page are collapsed under "Other videos on the page".
3. Click the quality you want. Progress shows in the menu and on the extension icon.
4. When the file is saved, the folder icon shows it in Finder (Mac) or File Explorer (Windows).

## Settings (gear icon)

- **Save to:** Downloads, a subfolder inside Downloads, or ask every time (the folder picker then appears once the video has finished downloading).
- **Menu language:** Ukrainian or English. It follows your browser's language by default.

## What it does

- Videos delivered in pieces (HLS) are joined into one MP4 without quality loss; separate video and audio tracks are merged into one file.
- Regular MP4, WebM, MP3 and other files.
- Pinterest: takes exactly the open pin or carousel slide.
- Instagram (Reels, posts, feed) and Facebook (Reels, videos): takes the video that is playing, as one MP4 with sound. Instagram needs you to be logged in.
- Takes the file name from the video itself or the player service (Loom, Vimeo, Wistia), otherwise from the heading next to the player.
- Several downloads at once, cancelling, and saving again if the save window was closed.

## What it doesn't do

- YouTube and copy-protected services (Netflix, Disney+ and so on) are not supported and won't be.
- DASH videos are only listed (with a command for the yt-dlp program), and only when the page has no other option.

Only download what you have the right to.

## Third-party code

`mux.min.js` is [mux.js](https://github.com/videojs/mux.js) by the Video.js team, Apache 2.0 license (see `mux.LICENSE.txt`).
