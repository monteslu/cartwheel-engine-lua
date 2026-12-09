# art/: the cart's pictures for launchers

Launchers, play.wasmcart.org, ES-DE and RetroArch show these before the game
runs. A cart without them is a blank tile. `project.cwproj` names this
directory (`art = art`), and every pack puts the pictures here under `art/`
in the `.wasc`. This README is not packed (only PNG and JPEG files are). The
directory ships empty: make these files for your game.

| file | shape | size |
|---|---|---|
| `icon.png` | square, no text, the subject in the centre 80% circle | 512 x 512 (256 at least) |
| `cover.png` or `cover.jpg` | portrait 2:3, the game's name on it, large | 600 x 900 or more |
| `screenshot-1.png` ... (3 to 6) | real play, no mock-ups | 1920 x 1080 |
| `background.jpg` | 16:9 key art, no text, a calm area for the logo | 1920 x 1080 |
| `logo.png` | the game's name, transparent background, wider than tall | 1280 wide or more |
| `title.png` | the title screen as the game shows it | 1920 x 1080 |

Label the screenshots (screen readers read the labels) in `art.json`. With
an `art.json`, name every file in it: it replaces the lookup by file name.

```json
{
  "icon": "icon.png",
  "cover": "cover.png",
  "background": "background.jpg",
  "logo": "logo.png",
  "title": "title.png",
  "screenshots": [
    { "path": "screenshot-1.png", "label": "Pushing the block toward the last gem" }
  ]
}
```

Never commit a placeholder here: whatever is in this directory ships.

Check the packed cart:

```sh
node scripts/cwl.mjs pack . --release     # build/<app>.wasc
npx wasmcart check build/<app>.wasc      # what the cart lacks; --strict exits 1
```

Guide: wasmcart's [docs/art.md](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md).
