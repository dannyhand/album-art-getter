# Tools

## tools/claude/make-icons.py
Makes every icon and card picture, for the website, Android, the desktop apps and the stores:

```bash
python3 tools/claude/make-icons.py
```

Change these, then run it:
- `icons/icon.svg`: the app icon
- `icons/favicon.svg`: the simpler one for browser tabs and other small sizes
- `icons/icon-mono.svg`: one colour, for Android's themed icons
- `tools/claude/cards.html`: the layout of the cards

It needs `rsvg-convert`, Pillow, Playwright with Chromium, and the fonts Archivo Black and DM Sans.
The builds use the finished pictures, so they don't need any of this.

Two of the cards are uploaded by hand:
- `cards/github-social-preview.png`: repo **Settings → General → Social preview**
- `cards/google-play-feature.png`: Play Console, **Feature graphic** (the app icon there is `icons/icon-512.png`)
