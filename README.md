# Emoji Steal Bot

## Requirements
- Node.js 18.17+
- ffmpeg (Windows: `winget install ffmpeg`, then restart VS Code)
- Optional, for animated WebP: ImageMagick (`winget install ImageMagick.ImageMagick`)

## Run in VS Code
1. File → Open Folder → `emoji-steal-bot`
2. Terminal: `npm install`
3. Press `F5` (or `npm start`)
4. First run asks for the Discord token and saves it in `.env`
5. Open the invite link printed in the terminal

## Structure
```
src/index.js   Discord commands, buttons, setup
src/bulk.js    steal from servers / many emojis
src/status.js  live progress + bot status
src/common.js  shared checks and errors
src/media.js   download + ffmpeg conversion
src/names.js   name from text on the image (offline OCR)
src/manage.js  /rename and /remove
.vscode/       F5 run config
```

## Use
- `/steal image:` or `link:` (optional `name:`). Name = text written on the image
- `/rename target: name:` and `/remove target:` (needs Manage Expressions)
- `/stealserver server:` pick a server (bot and you both in it), or paste an ID / invite of a public (Discoverable) server
- Paste 2+ custom emojis into `/steal link:` to bulk steal
- Right-click a message → Apps → **Steal Emoji**

Never share `.env`.
