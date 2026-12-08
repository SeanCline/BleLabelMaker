# Design

## Shape

A static, build-free web app: plain ES modules, no framework and no bundler.
That makes it easy to host on GitHub Pages or serve with any local static
server. Nothing is loaded from the network at runtime. Fonts are self-hosted in
`fonts/` (regenerate with `node tools/fetch-fonts.mjs`), the interface's icons are
one sprite, `icons/ui.svg`, of Lucide's (regenerate with `npm run ui-icons`,
which lists the ones used), and a network-first
service worker (`sw.js`) caches the app so it works offline and can be
installed. A network that hasn't answered in 4 seconds is treated as offline for
a minute, so a weak signal opens the cached app rather than hanging. Its file list and cache name are generated into `precache.js` by
`npm run precache`. The cache name changes whenever the list does, which clears
out removed files. `test/sw.test.js` fails if `precache.js` is out of date.

```
index.html / styles.css
src/
  app-info.js    the app's name, version and GitHub repository (npm run name stamps
                 them into the page), and storage ids
  printers/
    index.js     the driver interface and the registry of every model
    phomemo/     the Phomemo D-series driver: models, commands, status, decoder
  bytes.js       packetize, concat
  units.js       mm and pt ↔ dots at a printer's resolution (dotScale)
  model.js       document model, element factories, arranging, margins
  fileformat.js  .label serialize / parse / validate; copied-elements format
  fields.js      {date}, {n}, {1}… filled in per label
  text/          the text engine
    richtext.js  text with formatted parts (runs): editing, styling, normalizing
    htmltext.js  formatted text on the clipboard: runs to HTML and back
    layout.js    text wrapping and fit-to-box (pure, measure fn injected)
    caretmap.js  caret positions on laid-out text, for the inline editor
    fonts.js     the font list, and loading each face before it's drawn
    emoji.js     the emoji picker's list and its search
    icons.js     the icon font (Material Design Icons) in text, and the picker's icon search
  batch.js       batch lists: lines, spreadsheet cells, CSV
  render.js      document → canvas at printer resolution, 1-bit; element cache
  painters/      how each element type draws: text, shapes, codes, image
  codes/         barcode.js (1D), datamatrix.js, qr.js, and qrcontent.js (what a QR code holds)
  raster.js      canvas pixels → printer-oriented 1bpp rows, centred on the head
  printjob.js    design → labels to print (batch, copies, counter) → rasters for the head
  print.js       a whole print without UI: plan, connect, check, render, send, outcome
  transport/     ways to reach a printer (transport.js re-exports them)
    connection.js  what they share: queueing, chunked sends, print, status
    errors.js    SendError (bytes) and PartialPrintError (labels)
    bluetooth.js, serial.js  the Web Bluetooth and Web Serial links
    virtual.js   the virtual printer: the driver's decoder and simulator as the far end
  history.js     undo/redo over document snapshots, pictures kept once across them
  printhistory.js  print history entries, export/import
  share.js       labels as links
  report.js      diagnostics, bug and "it works" reports, GitHub issue links
  snap.js        smart guides: what a moved or resized box snaps to
  app.js         entry point: boots the ui/ modules
  ui/
    dom.js       DOM helpers, toast, best-effort localStorage
    store.js     editor state, commit/undo, selection, subscribe, autosave
    canvas.js    the preview: drawn at printer resolution, fields filled in, what a draw found
    stage.js     the overlay over it: select, box-select, move, resize, pan and pinch a picture
    inline-editor.js  typing on the label: hidden textarea, caret and selection from caretmap
    viewport.js  fit, zoom and pan
    ruler.js     millimetre rulers with the selection's extent and the pointer
    errors.js    a toast for errors nothing else caught
    panels.js    settings sections: inputs bound to the selected element's properties
    actions.js   add, delete, duplicate, rotate and arrange elements, each one undo step
    layers.js    the Elements list: pick from it, restack by grip or Alt+arrows
    quickbar.js  the bar over the label (the selection's essentials) and the settings sheet
    menus.js     the header's drop-down menus: closing on click-away and Esc
    qr-builder.js  a QR code's kind and fields, in the settings and its main one on the bar
    toolbar.js   arrow keys between a toolbar's controls, one Tab stop for its buttons
    dropdown.js  a select drawn by the page over a hidden native one: icons, fonts in their own face
    labelbar.js  label size: the printer's presets, continuous, custom, remembered per printer
    text-insert.js  emoji picker and Field menu, inserting at the cursor
    settings.js  saved print settings; the selected model and its resolution
    printer-menu.js  connections, the printer chip and status, the printer menu
    printing.js  the Print button, copies, counter, and how a print went
    report.js    the pop-up after an untested model prints, Report a problem, diagnostics
    virtual-output.js  the virtual printer's decoded labels
    batch.js, files.js, clipboard.js, keyboard.js, history-panel.js, idb.js, caret.js
test/            node:test suites for the pure modules
test/e2e/        headless-Chromium tests of the UI (npm run test:e2e), with a fake
                 Bluetooth D30 and a fake serial port (the D-series driver's tests). The barcode/QR tests scan
                 the virtual printer's output with zxing.
```

UI modules wire themselves up on import and re-render by subscribing to the
store. Every change goes through `commit()`, which records undo history,
notifies subscribers and autosaves.

The autosave goes to localStorage, which writes synchronously, so a save made
as the page closes lands. A label too big for it (a few photos) goes to
IndexedDB instead, and localStorage then holds only a marker saying so.
Startup waits on IndexedDB only when it finds that marker. Until a big save is
stored, localStorage keeps the last one that fitted, so a page closed part way
through one loses only the newest edits. Only when neither can keep it does
the app say a reload would lose it. Undo keeps a hundred snapshots. Pictures,
the one big thing in them, are kept once and shared.

Every module that doesn't touch the DOM (printers and their drivers, model,
fileformat, fields, batch, layout, raster, printjob, history and more) is tested
in Node. The rendering and UI
are checked in a real Chromium browser against the virtual printer.

## One document, one editor

There's one document: `{ label, elements[] }`, and one editor over it. A new
label is one text box filling the printable area, selected, so its bar shows
and typing on it is the obvious first step. (There used to be a Simple mode
that owned just that one text, and a Design mode; the bar over the label made
the difference between them small enough to drop.)

- A text box that fills the printable area keeps filling it when the label
  changes size (`textFillsLabel`); anything else keeps its place.
- Whenever nothing is selected on load, the first element is, for the same
  reason.
- Save and Load deal with a single structure, so "restore the same state"
  just means restoring the document plus `editor`.

Positions and sizes are stored in **millimetres** and font sizes in
**points**. That way files don't depend on the printer, and a label keeps its
proportions when the label size changes. Everything converts to dots only at
render time.

## WYSIWYG strategy

The editor's canvas _is_ the print raster. It's rendered at the selected
model's resolution (`dotsPerMm`: 8 for 203 dpi),
thresholded to pure black and white, and scaled up on screen with
`image-rendering: pixelated`. Selection and drag/resize handles are DOM
elements laid over the canvas. Editing never relies on DOM text layout, so the
preview can't drift from the print.

Text uses a plain threshold (luminance < 128) so
it stays crisp. Emoji are part of text. Every text font stack ends with
Google's monochrome **Noto Emoji**, so emoji draw as solid black line art. A
colour emoji glyph falls apart under the threshold: light ones such as ❄️
vanish, and dark ones turn into blobs. Variation selectors (U+FE0F) are
stripped before drawing, because with one Chromium picks a glyph outside Noto
Emoji.

## Fields and batches

Text, barcode data and QR data can hold fields in braces (`src/fields.js`):
dates with offsets and formats (`iso`, `num`, or a `d`/`m`/`y` pattern), the
time, a counter `{n}` / `{n:000}` with a step and offset (`{n*10+1}`) in
digits, letters (`{n:A}`) or hex (`{x}`, `{X}`), and batch columns `{1}` or
`{Heading}`. A built-in wins over a heading with the same name, so `{$Heading}`
always means the column. The batch dialog lists a heading with the `$` only
where it's needed. A step changes only what's printed; the counter itself still
moves on by one per label. Unknown fields stay as typed, so a typo
shows on the preview. The document always keeps the template.
`fillDocument(doc, ctx)` gives the document as one label prints. The preview
fills it for the batch row being viewed and the next counter value, except the
text being typed on the label, so the caret lines up with what's on screen.

A print plans its labels first. Each batch row is one label, and identical
copies stay one raster sent with the printer's copy count. A counter makes
every copy different, so each copy becomes its own raster. Every label is
rendered off-screen and turned into its own job (init, copies, image), and the
jobs go out in one send. After printing, the counter moves on to the next
unused number. Batch lists (`src/batch.js`) are lines, tab-separated
spreadsheet cells, or RFC 4180 CSV, from an opened file or pasted text whose
lines all have the same number of values. Batch has its own button beside
Print rather than a place in Print's options: it's one of the things that
sets the app apart, so it's in sight, and pasting a list onto the label
offers it. They're kept in local
storage, not in the .label file, since one design is often printed with
different lists.

## .label file format (version 2)

```json
{
	"format": "labelmaker-label",
	"app": "https://github.com/SeanCline/BleLabelMaker",
	"version": 2,
	"label": { "widthMm": 40, "heightMm": 12, "continuous": false },
	"elements": [
		{
			"id": "e1",
			"type": "text",
			"x": 1,
			"y": 1.5,
			"w": 38,
			"h": 9,
			"rotation": 0,
			"text": "Hello 📦",
			"fontFamily": "Inter",
			"fontSizePt": 14,
			"fontWeight": 700,
			"italic": false,
			"align": "center",
			"vAlign": "middle",
			"fit": false,
			"invert": false,
			"letterSpacingPt": 0,
			"underline": false,
			"outline": false,
			"stacked": false,
			"firstLineScale": 1
		},
		{
			"id": "e2",
			"type": "shape",
			"x": 0.5,
			"y": 0.5,
			"w": 39,
			"h": 11,
			"rotation": 0,
			"shape": "rect",
			"strokeMm": 0.5,
			"fill": "none",
			"dash": "solid",
			"radiusMm": 1
		}
	],
	"editor": { "mode": "design", "selectedIds": ["e1"] }
}
```

- `app` says what made the file (`REPO_URL` in `app-info.js`), for anyone who
  finds one. It is never read back: a file without it, or from a fork naming
  another repository, opens the same.
- `label.continuous` marks a continuous roll (one long label): `widthMm` is
  then the length to print, and the print job ends with a feed instead of
  stopping at a gap. `label.autoLength` (continuous only, present only when
  on) makes the length follow the content: one text box filling the label is
  as long as its text at the height's size, one line per paragraph; anything
  else ends a margin past its furthest element (`contentLengthMm` in
  `render.js`). The editor applies it after each redraw, inside the undo step
  of the edit that caused it, and printing applies it per label, so batch rows
  can differ in length.
- `label.fold` and `label.tail` (pre-cut only, each present only when set)
  shape a label. They're independent: a cable flag has both, and a fold-over
  label (Phomemo's 14 × 74 mm "no hole" stock) only folds.
  - `tail` is `{ lengthMm, heightMm }`: a narrow tail at one end, to wrap round
    a cable, `heightMm` high and centred. `lengthMm` is signed for its end:
    negative at the left, positive at the right. A tail 0 long is none. The
    rest of the label is the flag.
  - `fold: true` folds the flag in half. The half next to the tail is
    designed, or the left half with no tail. `renderLabel` copies it, dot for
    dot and turned half a turn, onto the other half, over anything there, so
    after the fold both sides read the same way up.
  - The printable area is the part that's designed inside the margins, so new
    text fills it and templates go there (`labelParts` in `model.js`).
  - Phomemo's own app works the same way, but says it with more fields. Its
    templates carry `hasTail`, a four-way `tailDirection` and `tailLength`,
    plus `isMirror`, `layoutType`, `fold` and `middleOffset` for the halves.
    Its editor gives every element a copy turned 180° about the flag's centre.
  - Version 1 files had `label.cable` instead:
    `{ tailMm, tailHeightMm, tail: "left"|"right" }`, always both a fold and a
    tail. `parse()` turns it into `fold` and a signed `tail` (`upgradeLabel`),
    with the cable paper's 2 mm `endMarginMm`, as it does for labels remembered
    per printer.
  - Moving the tail to the other end (`withTailAt`) takes the face and the
    tail's contents with it.
- A print sends only the flag (`printedColumns` in `render.js`), so nothing on
  the tail prints: a D30 cancelled the whole label at once (`1A 0B B8`), and the
  guess being tested is that it takes the narrow tail for a gap.
- `label.endMarginMm` (pre-cut only, present only when set) keeps the printable
  area that far from each end of the length, instead of `MARGIN.x`. It's the
  paper's, as Phomemo's app gives each paper its own `leftOffset` and
  `rightOffset`: 2 mm on cable flags and fold-over labels. The fold keeps `MARGIN.x` each side, a 2 mm gap as in Phomemo's app
  (`middleOffset`). A margin only guides: new things go inside it and things
  snap to it, but a design can go past it, as in Phomemo's app. Phomemo's app
  doesn't shift a print for where the printer starts it; the margin is there
  to take up a start that's a little out (a D30 was seen to start a cable flag
  about 1.5 mm early).
- A text element's `text` is a string, or, when part of it is formatted, a
  list of runs: each a string in the box's own style, or a
  `[style, string]` pair whose style (`fontWeight`, `italic`, `underline`)
  overrides the box's, as in `["Use by ", [{"fontWeight": 700}, "Friday"]]`.
  There's one way to write each text (`normalize` in `richtext.js`):
  neighbouring runs with the same style are joined, empty ones dropped, a style
  holds only what differs from the box, and text with no formatting is a plain
  string. A run never starts inside a grapheme or a `{field}`, so fields fill
  in run by run. `parse()` checks the runs and tidies hand-written ones.
- A text element's `ditherEmoji` draws its emoji with the system's colour emoji
  font on a layer of their own, dithered like a photo, instead of the outline
  emoji font; the letters stay a plain threshold.
- `x/y/w/h` are in mm from the label's top-left, as you read the label. They
  describe the element's box turned to the quarter turn nearest its `rotation`,
  so the box is axis-aligned. Rotating across a diagonal swaps `w` and `h`
  around the centre. The editor cuts a box turned by R down to the label if it
  no longer fits, and counts turns in a row from before the first, so two make
  a half turn at the original size.
- `rotation` is any angle in degrees clockwise, 0 up to 360, to a tenth of a
  degree (files may also say −360 to 0). The quarter turn nearest it is drawn
  exactly on the printer's dot grid, so one-dot lines and barcode bars stay
  sharp there; whatever's left (under 45° either way) slants the drawn box about
  its centre, smoothed and then thresholded with the rest of the label. Guides
  line a slanted element up by the upright box round it.
- Shapes are `rect` or `star` (with optional rounded corners), `ellipse` or
  `line` (a horizontal bar through the middle of the box, from its start on the
  left; rotate it for a vertical one). A `rect` is a regular polygon of `sides`
  (3 to 24, 4 when absent) stretched to fill its box as an ellipse is a circle,
  standing on a flat side; 4 is the box. A `star` is the same polygon with twice
  the corners, `sides` points with valleys between them `valley` % (10 to 90) of
  the way out to them, pointing up. One tracer (`outlineOf` in `painters/shapes.js`)
  draws all of them, so outlines, dashes and shading work the same on each.
  The rail's Shapes menu draws each by dragging on the label, or drops one where
  it's dragged to; a line's end catches on corners, the middles of sides, centres
  and sides of what's near it (`catchPoint` in `snap.js`).
  Outlines are the edge stroked twice `strokeMm` thick (rounded to whole dots)
  and clipped to the shape, so they're entirely inside the box, and points
  narrower than that are filled. `fill` is `none`, `solid`, or a shading the
  printer can print instead of grey: `stripes`, `dots` or `hatch` (files from
  before shading say `true` or `false`). `dash` is `solid`, `dashed` or `dotted`,
  fitted side by side so every corner has a dash or dot on it. A line's `arrows`
  are `none`, `end`, `start` or `both`; its box grows across it to hold them
  (`lineAcrossMm`).
- Barcodes (`"type": "barcode"`, with `data`, `symbology` = `CODE128` / `CODE39` /
  `EAN13` / `EAN8` / `UPCA` / `UPCE` / `ITF14` / `CODABAR` / `DATAMATRIX`, and
  `showText`) are encoded by `src/codes/barcode.js`, and Data Matrix by `src/codes/datamatrix.js`
  (ASCII encodation, single-block sizes up to 48×48, in the square or rectangle whose
  squares come out biggest in the box). QR codes
  (`"type": "qr"`, with `kind`, `data` and `level` = `auto`/`L`/`M`/`Q`/`H`) use the
  vendored `qrcode-generator` with UTF-8 text. A QR code has no content type of
  its own: phones act on the text's format. `kind` (`text`, `link`, `wifi`,
  `phone`, `sms`, `email`, `contact`) says which format `src/codes/qrcontent.js`
  writes from the builder's fields and reads back; `data` is still what's
  encoded, and files without `kind` get the one their data matches. Escaping
  skips `{…}` fields, so batches work in every kind. `auto` makes the squares as
  big as the box allows, up to 0.5 mm, then takes the most error correction
  that keeps them that size (squares help every scan, correction only a
  damaged label); the settings show what it picked. Each bar or QR square is a whole number
  of printer dots. The renderer flags codes that can't be drawn, or whose
  modules are only one dot wide (unreliable to scan). Code content isn't
  validated on load, since a half-typed EAN is a normal editing state.
- Images (`"type": "image"`) embed a downscaled picture as a `data:image/…`
  URL (PNG, JPEG, WebP or GIF; anything else, including remote URLs, is
  rejected so files work offline and can't phone home). `mode` is `dither`
  (photos) or `threshold` (logos), `level` 0–255 is darkness, and `invert`
  flips the printed result. `fit` is `contain`, `cover` or `stretch`; `zoom`
  (1–8, ignored by `stretch`) enlarges the fitted picture, and `panX`/`panY`
  (0–1) place it in its box, 0.5 being the middle.
- An element may leave out any property a new element would have anyway
  (`rotation`, `fontSizePt`, `symbology`…), as may `label.continuous` and
  `editor`; they take the values a new one gets (`OPTIONAL` in
  `fileformat.js`). Only an element's `id`, `type`, box and content
  (`text`, `data` or `src`) are required. So a property added later needs
  no new version: older files simply don't have it.
- `parse()` checks every field: types, ranges, known enums, and unique ids.
  It throws a `LabelFileError` with a message a person can read. Unknown extra
  fields are dropped.
- Version 1 is the first public format, and saved labels and share links must
  keep opening from here on. A change that older files can't simply leave out
  gets a new version and a migration in `parse()`, tested with a fixture
  file. Files from newer versions are refused with a message that says so,
  rather than half-read. Version 2 replaced `label.cable` with `fold` and
  `tail` (fixture: `test/fixtures/v1-cable.label`). An older app would have
  dropped those silently and printed the tail.

## Printers and drivers

The app is a label designer with printers plugged in. Nothing outside
`src/printers/` knows what brand a printer is. Generic code asks the selected
**model** for its sizes and hands the model's **driver** the labels to print.

- A **driver** (`PrinterDriver` in `src/printers/index.js`) is one kind of
  printer's protocol: its Bluetooth service and write characteristic, packet
  size, how it prints, darkness values, status queries and status parser, an
  optional auto power-off setting, an optional serial-number query, and a
  decoder and simulator for the virtual printer. Status comes back in a shared
  vocabulary (battery, charging, paper, cover, firmware, autoPowerOff, serial,
  printed), so the UI treats every printer the same.
- The serial number is shown only when the printer has reported one. A driver
  without `serialQuery` never asks, and the virtual printer has none to give,
  so neither shows a serial. It's also left out of bug reports: the
  connection records the printer's messages with the serial's bytes replaced,
  since those reports are public.
- A print that finds a problem in the status last heard (cover open, out of
  labels) asks the printer again and waits up to 2 s for it to clear
  (`recheckStatus` in `connection.js`) before asking whether to print anyway.
  Otherwise, with the cover closed just before pressing Print, what was heard
  while it was open can still stand, and a D30 then read as out of labels.
- A driver's `print(link, labels, options)` gets every label as a 1-bit
  raster with its copy count, and the link to itself for the whole print, so
  no status query lands between its steps. A printer that takes a job as bytes
  and answers only afterwards (the D-series) uses `streamed(buildJob)` from
  `printers/stream.js`: every label's job back to back in one send. One that
  answers each step (Niimbot's page start, rows, page end) writes its own.
  Either way a link lost part way throws `PartialPrintError` counted in
  labels, which is what the app needs (which serials were used, which batch
  row to carry on from); byte counts stay inside the driver that has them.
- A **model** (`PrinterModel`) is data: the names it uses over Bluetooth, its
  head width, its default continuous feed, the label sizes it takes, whether
  it has been printed with this app (`tested`), and its driver.

`src/printers/index.js` lists every model from every driver. The Bluetooth
picker filters on all of their names and services. On connect, the
connection recognises the model from the device's name (longest prefix
wins), before GATT connect, so it uses that driver's service. _Advanced →
Printer model_ sets the model by hand. Label presets, the continuous roll
height, the feed default, the virtual printer and every print job follow the
selected model.

Today there is one driver, Phomemo's D-series (`src/printers/phomemo/`):

- **D30**: tested.
- **D10, D20, D30 Pro, D30s, D35, Q30, V30D**: print exactly like the D30. Their Bluetooth names are guesses from the model name;
  confusing two of them is harmless, since they print alike.
- **A30, P15**: the same print sequence with a
  different continuous feed (A30: 12 lines after the last copy only; P15:
  none). They take 14 and 15 mm labels on the same 12 mm head, so the print is
  centred on the head (`centreOnHead` in `raster.js`).

### Adding a printer

**A relative of one the app has** (same protocol): add one entry to that
driver's `models.js`, with its Bluetooth name prefix, head width, feed and
label sizes. Set `tested: true` once it has printed.

**A new kind of printer:** add a folder under `src/printers/` with a
`driver.js` implementing `PrinterDriver` and a `models.js`, and add its
models to `PRINTERS` in `src/printers/index.js`. Unit-test its print
against its decoder the way `test/printjob.test.js` does, through a link
that records what it's sent; the virtual
printer then works for it with no further code. A model's `dotsPerMm` sets
the resolution everything is drawn at, preview included, and its `labelTurn`
how a label goes under the head (`raster.js`): 90 for a tape printer, whose
head spans the label's height, or 0 for one whose head spans its width. The
user's Flip 180° adds half a turn to it. Things the interface doesn't
cover yet, because no printer has needed them:

1. **Replies.** The link a driver's print gets only sends. A printer that
   answers each step needs it to wait for a reply too (a `request` beside
   `send`, fed from `heard()`), which the first such driver adds.
1. **Margins.** `MARGIN` in `model.js` is shared by every model today. A
   printer with other margins would carry its own. It's more than a number:
   `textFillsLabel` compares a text box with the printable area to decide that
   it fills the label (and so follows its size), so the margin would have to
   reach the model functions that resize labels.
1. **Label limits.** `LIMITS.labelHeightMm` (6–15 mm) and the label bar's
   inputs assume a 12 mm head. A wider printer needs its own range.

## The Phomemo D-series driver

What a print job sends:

| Step    | Bytes                            | Meaning                                                            |
| ------- | -------------------------------- | ------------------------------------------------------------------ |
| paper   | `1F 11 0A` / `1F 11 0B`          | Paper type: gap labels / continuous (the printer keeps it)         |
| offset  | `1F 11 24 n`                     | Shift by n bytes; n = 12 − bytes/row, so 0 on a full-width image   |
| init    | `1B 40`                          | ESC @ (reset)                                                      |
| density | `1F 11 02 n`                     | n = 1 light, 2 normal, 4 dark (sent after init; Normal by default) |
| copies  | `1F 11 21 n`                     | The printer repeats the next image n times                         |
| image   | `1D 76 30 00 xL xH yL yH` + data | GS v 0: raster, x = bytes/row, y = rows                            |
| feed    | `1B 64 17`                       | ESC d 23 (continuous paper only; clears the tear bar on a D30)     |

There is one sequence per paper type. The label decides which one is
used: pre-cut sizes use gaps, and _Continuous roll_ uses the continuous one.

- **Labels with gaps** (the default): paper type gaps, offset, init,
  density, copies, image. Nothing comes after the image, because the printer stops at the next
  gap by itself. The first real print used the continuous sequence on a
  gapped roll, and the D30 kept feeding blank labels after the image.
- **Continuous roll:** paper type continuous, init, density, then image +
  `ESC d 23` for each copy.

The copy count goes even for a single copy, so a count left over from an
earlier job can't carry into this one.

The paper type is a setting the printer keeps, and every job sends it. It
decides what happens after the image: set to gaps, the printer feeds on until
its sensor finds the next gap. On continuous tape there is none, so it feeds a
distance that grows with the label's length before giving up. A D30 left set
to gaps did exactly that even with the continuous sequence, until jobs said
which paper they were for. (`1F 11 26` is black-mark paper, which no model
here uses.)

Status:

| Query                     | Reply (notification)                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `1F 11 08` battery        | `1A 04 nn` percent (A1/A2/A3 = 10/5/3 %), `1A 03 A8/A9` not charging / charging       |
| `1F 11 11` paper          | `1A 06 88/89` out / present; the printer also sends `1A 05 98/99` cover closed / open |
| `1F 11 07` firmware       | `1A 07 x y z`                                                                         |
| `1F 11 0E` auto power-off | `1A 09 nn`: off after nn × 5 minutes, 0 = never (set with `1B 4E 07 nn`; confirmed)   |
| `1F 11 09` serial number  | `1A 08` + 15 ASCII digits and capitals (from Print Master; asked once per connection) |
| (unsolicited)             | `1A 0F 0C` print finished                                                             |

A record of any other type has no known length (`1A 40`, a smart roll's
details, is one), so the parser skips to the next `1A` rather than read its
payload as records of its own.

The D30's density values are 1, 2 and 4, for Light, Normal and Dark. Normal is
the default. These are Print Master's own values for the D30 (5.23.1: its
`concentration_values_d3`), sent as `1F 11 02 n`, though it sends them before
`ESC @` rather than after. On a D30 the three levels look the same on paper,
from Print Master too, so the printer itself barely varies its heat. Print Master
has finer heat commands (`1F 11 69 …`, `1B 4E 62 14 …`), but only fills them
with per-roll values from Phomemo's server for its smart label rolls. Which BLE characteristic carries the D30's notifications isn't
confirmed, so
`BluetoothPrinter` subscribes to every notifying characteristic in the `ff00`
service. All writes (print jobs and status queries) go through one queue, so a
query can never land in the middle of a job's image data.

- BLE: service `0000ff00-…`, write characteristic `0000ff02-…`. Writes are
  128-byte chunks with `writeValueWithResponse`. Each write waits for the
  previous one, which keeps the printer's buffer from overflowing.
- Bits are MSB first and `1` means black. The width is `heightMm × 8` dots
  (the print head runs across the label's short side), and the rows run along
  the label's length.
- Orientation: the label is rendered as you read it (landscape) and rotated
  90° clockwise into the raster. That matches the reference repo, and a D30
  prints the right way up with it. The other D-series models are assumed to
  match; "Flip 180°" is there for one that doesn't.

The reference repo has two bugs that we don't copy. It allocates 8 extra
bytes and reports a non-integer row count in the header for most widths. Its
last-packet slice is wrong, so it sends empty writes.

## Virtual printer

`VirtualPrinter` has the same interface as the BLE transport, and prints
through the driver's `print` like it. It sends every
packet to the driver's decoder (`printers/phomemo/decoder.js`), which parses the byte stream as the printer would
(ESC @, offset, density, copies, GS v 0, ESC d, status queries) and rebuilds
each printed bitmap, once per copy. It answers status queries with real D30-format notifications, and its
state can be changed from tests, or from the console with `?debug` in the URL
(`labelApp.simulateVirtual({
paper: false })`) to try out-of-paper, cover-open and low-battery handling.
The app shows those bitmaps as a strip of "printed" labels, rotated back to
reading orientation, along with byte and packet counts. A protocol bug shows
up there as a wrong or garbled label, before any paper is used.

The e2e suite goes one step further with a fake Web Bluetooth device
(`test/e2e/fake-bluetooth.js`). It exercises the real `BluetoothPrinter`: the
device picker, GATT, notifications, chunked writes, disconnects and Forget.
`test/e2e/fake-serial.js` does the same for `SerialPrinter`.

## Serial port

The D30 also speaks classic Bluetooth (SPP). Windows turns a
paired SPP device into COM ports, and Web Serial (Chrome, Edge and, since 151,
Firefox, all on desktop) can open them, so `SerialPrinter` sends exactly the
same bytes as `BluetoothPrinter` and reads the same status records back.
Confirmed on a D30 from Firefox on Windows: the port is named `JL_SPP` (the
printer's Bluetooth chip is JieLi's), the battery reads correctly and a label
prints. The picker lists the SPP service id too, so Chrome can offer the
printer's Bluetooth serial service directly. A serial link has no write
acknowledgements, so jobs go out in 512-byte chunks with a 10 ms gap (about
50 KB/s). That's a guess at what the printer can buffer: a single label is
fine, a long batch is untested. Classic Bluetooth is weaker on range than LE
on some machines; a link that drops straight after connecting is often just
signal.

## Accessibility

- The bar over the label and the rail beside it are toolbars (`toolbar.js`): their
  buttons are one Tab stop, and the arrow keys, Home and End move between
  controls. Fields in them keep their own Tab stop and arrow keys, so nothing is
  out of reach from the keyboard. The bar's More… opens the settings
  as a non-modal dialog under it, which takes the focus and closes on Esc
  (before Esc deselects). While typing on the label, the bar's buttons don't
  take the focus, and its menus hand it back.
- The Elements list (the menu above the label) is a listbox: Tab reaches it,
  arrow keys / Home / End change the selection, and Alt+Up / Alt+Down move the
  element forward or back, as dragging a row's grip does. The canvas overlay is focusable; there, arrow keys
  nudge, R rotates and Delete removes. Clicking an element focuses the canvas
  so shortcuts apply to it.
- The preview canvas carries a text description of every element; adding,
  deleting, rotating and keyboard selection are announced through a polite
  live region; errors use `role="alert"`.
- `test/e2e/a11y.e2e.js` runs axe-core over a new label, the open menus,
  the bar, the settings and the dialogs (currently zero findings at any severity), and drives
  the editor keyboard-only.

## Browser support

`navigator.bluetooth` and `navigator.serial` are feature-detected. Without
Bluetooth (Firefox, Safari), the printer chip starts on the virtual printer;
its menu greys out Bluetooth (and Serial, where that's missing too) and links
to which browsers support it. Desktop
Firefox has Web Serial, so there the hint points to the serial port; elsewhere
it says to open the page in Chrome or Edge. Everything else works, which CI checks by
running the browser tests in Firefox too.

## Hardware verification checklist (milestone 4)

1. Connect from Chrome or Edge. The device usually advertises as `D30`, and
   the picker uses a name-prefix filter.
2. Open `examples/orientation-test.label` and print it. The arrow should be
   at the left and "TOP EDGE" along the top (confirmed on a D30). If another
   model prints upside down, turn on **Flip 180°** in _Advanced_.
3. A label should stop at the next gap, with no blank labels after it. The
   first hardware print fed blank labels non-stop with the continuous-paper
   sequence, so gap labels no longer send a feed.
4. Print 3 copies. All three should come out, with no merging. This checks
   the copy count `1F 11 21`. If only one comes out, the printer may ignore
   it, and the fix is to repeat the image instead. (Copies on a continuous roll
   repeat the image anyway, and are confirmed on a D30.)
5. Check that the margins match the guides, and that text near the edges
   isn't clipped by the print head (confirmed on a D30 with 12 mm labels).
6. After connecting, the status line should show battery and "labels loaded".
   If it shows nothing, the D30 may not send status over BLE. Printing still
   works.
7. Open the cover, then take the labels out. The status line and a warning
   should report each (both confirmed on a D30).
8. Print the same label at Light, Normal and Dark and compare. (On a D30 they
   look the same, from Print Master too: see _The Phomemo D-series driver_.)
9. Scan a printed Code 128 and a QR code with a phone (both confirmed from a
   D30; phone cameras read QR codes, but barcodes need a scanner app).
10. The D-series also has a `1A 40` "material" record (roll part number, width,
    length) for smart label rolls; if the D30 ever sends one, it could pick the
    label size automatically.
11. Serial: pair the D30 in Windows, choose _Serial_, and connect to the
    port named `JL_SPP` (if there are two, the outgoing one). A single label and
    the battery are confirmed. A batch is one stream, paced like a single
    label, and Print Master (5.23.1, Android, which only uses Bluetooth serial)
    writes each whole job in one unpaced write over the same link, so a
    batch should hold too. If one ever garbles, increase `chunkGapMs` in
    `transport/serial.js`.
