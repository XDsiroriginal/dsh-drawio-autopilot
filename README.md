# dsh-drawio-autopilot

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that gives the agent working hands inside draw.io desktop. It builds a diagram from a short description, changes an existing page, reads a `.drawio` file, renders PNG/SVG/PDF/JPG through the installed desktop app, and opens the editor when a human should look at the result. No hand-written `mxGraphModel` XML, no "here is the file, finish it yourself".

![A diagram created by the plugin](docs/screenshot.png)

## What the agent gets

Five tools plus a skill that explains when to use which one.

| Tool | What it does |
| --- | --- |
| `drawio_create` | Builds or replaces one page from a spec: nodes with labels and semantic shapes, labelled edges, a title, an optional legend. Picks draw.io shape presets, the standard palette, and the layout. Keeps the other pages of the file. |
| `drawio_edit` | Applies operations to one page: add a shape, connect cells, add free text, rename, restyle, move, resize, delete a cell with its edges, re-run the layout. |
| `drawio_inspect` | Reports pages, cell ids, labels, shape kinds, palette roles, geometry, edges with endpoints, page bounds, and warnings (duplicate ids, dangling edges, missing geometry, overlapping shapes). Inflates pages the desktop app saved compressed. |
| `drawio_export` | Renders a page to PNG, SVG, PDF or JPG with scale, border, transparency and page selection. Returns the output path, byte size and pixel size. |
| `drawio_open` | Opens the file in the desktop editor for a human, and reports the application path it used. |

The `drawio-autopilot` skill is registered with them. The agent reads it when a diagram request arrives, so it knows which layout fits a flowchart versus a timeline, how to label edges, how many colors a readable page holds, and that a rendered image has to be looked at before the result is called done.

## How a run usually looks

1. The agent decides the shapes, the palette and the layout itself — you do not pick colors or drag boxes.
2. `drawio_create` writes a normal `.drawio` file.
3. `drawio_export` renders a PNG; the agent looks at it.
4. `drawio_edit` fixes what it saw; export and inspect again.
5. You get the `.drawio` path, the rendered image, and a sentence about the structure.

## Requirements

- DeepSeek Harness with a profile, desktop or CLI.
- draw.io desktop installed. The plugin looks in the usual locations (`C:\Program Files\draw.io\draw.io.exe`, `%LOCALAPPDATA%\Programs\draw.io`, `/Applications/draw.io.app`, `/usr/bin/drawio`, …). Set `DRAWIO_EXECUTABLE` if yours lives somewhere else.
- A GUI session for export and for opening the editor. Reading, creating and editing files works headless.

## Install

```sh
git clone https://github.com/XDsiroriginal/dsh-drawio-autopilot.git
```

Then either add the folder in **Plugins → Add plugin**, or ask the agent to run `plugin_manager install_bundle` with the absolute path to the folder. Restart DeepSeek Harness afterwards: host plugin code is loaded when the plugin activates, so a replaced version needs a fresh process.

The bundle is a plain package with no dependencies and no build step:

```
package.json
cordis.patch.yml
index.js           # tools + skill registration
lib/               # document model, layout, edge routing, draw.io CLI
skills/            # the model-facing guide
locale/            # plugin manager titles and descriptions (en, ru)
docs/              # detail page and screenshot
icon.svg
```

## Example call

```json
{
  "path": "diagrams/checkout.drawio",
  "title": "Checkout flow",
  "layout": "tb",
  "legend": true,
  "nodes": [
    { "id": "cart", "label": "Cart ready", "shape": "start" },
    { "id": "stock", "label": "Stock service" },
    { "id": "pay", "label": "Payment gateway", "role": "info" },
    { "id": "ok", "label": "Order accepted", "shape": "start", "role": "success" },
    { "id": "fail", "label": "Order rejected", "shape": "start", "role": "danger" }
  ],
  "edges": [
    { "from": "cart", "to": "stock", "label": "reserve" },
    { "from": "stock", "to": "pay", "label": "in stock" },
    { "from": "stock", "to": "fail", "label": "sold out" },
    { "from": "pay", "to": "ok", "label": "approved" },
    { "from": "pay", "to": "fail", "label": "declined" }
  ]
}
```

## Why the output looks drawn by a person

- **Semantic palette.** `primary`, `success`, `warning`, `danger`, `accent`, `info`, `highlight`, `neutral` map to the fill/stroke pairs draw.io users already recognize. Every shape has a sensible default role.
- **Layered layout.** Nodes are ranked by longest path, ordered by barycenter to reduce crossings, then each layer is pulled toward its predecessors so short edges stay short.
- **Edges go around boxes.** When draw.io's natural route would cut through another shape, the plugin adds waypoints through a side corridor and picks the side with the least detour.
- **Editable output.** Readable uncompressed XML, standard shape presets, default palette, unique ids — the file behaves like anything drawn by hand, and `drawio_inspect` + `drawio_edit` work on files saved by the desktop app.

## Limitations

- Containers, swimlanes and nested groups are not modeled yet. Express ownership with page splits or text frames.
- The layout is deterministic and simple, not a full Sugiyama implementation. A page above roughly 40 shapes reads better as several pages, which the tools support.
- Export starts the desktop app for every render, so a PNG takes a few seconds.
- The tools rewrite the `.drawio` file they edit; keep the file in version control if someone also edits it by hand.

Not affiliated with draw.io or diagrams.net. The icon is original artwork.

## License

MIT — see [LICENSE](LICENSE).
