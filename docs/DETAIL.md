# Draw.io autopilot

A working pair of hands for draw.io desktop. The agent builds and maintains `.drawio` files through structured tools, renders them to check the result, and only then reports back — no hand-written `mxGraphModel` XML, no "here is the XML, paste it yourself".

## Tools

| Tool | What it does |
| --- | --- |
| `drawio_create` | Writes or replaces one page from a spec: nodes with labels and semantic shapes, edges with labels, a title, an optional legend. Chooses draw.io shape presets and the standard palette, and lays the graph out. Keeps the other pages of an existing file. |
| `drawio_edit` | Applies operations to one existing page: add a shape, connect two cells, add a text note, rename or restyle, move or resize, delete a cell with its edges, re-run the layout. |
| `drawio_inspect` | Reports pages, cell ids, labels, shape kinds, palette roles, geometry, edges and their endpoints, page bounds, and structural warnings (duplicate ids, dangling edges, missing geometry, overlapping shapes). Compressed pages are inflated for reading. |
| `drawio_export` | Renders a page to PNG, SVG, PDF or JPG through the installed draw.io desktop app, with scale, border, transparency and page selection. Returns the output path, byte size and pixel size. |
| `drawio_open` | Opens the file in the desktop editor for a human to look at, and reports the application path it used. |

A skill named `drawio-autopilot` is registered with them. The agent reads it when a diagram request arrives, so it knows which tool to use for which diagram, which layout to pick, how to label edges, and how many colors a readable page can hold.

## How it behaves

- **Autonomous by default.** The agent decides the shapes, palette and layout, renders a PNG, looks at it, fixes what is wrong and only reports a finished diagram.
- **Editable output.** Files are plain `.drawio` documents with readable, uncompressed pages, standard shape presets and the default palette, so they look and behave like anything drawn by hand.
- **Safe on existing work.** Creating a page upserts it by name and leaves other tabs alone; editing targets one page; ids `0` and `1` are reserved by draw.io and never reused.
- **Local only.** No network access, no telemetry. The only external process is the draw.io desktop executable, used for export and opening.

## Requirements and limits

- Requires draw.io desktop (`draw.io.exe`). It is detected at the usual install locations; set `DRAWIO_EXECUTABLE` to point elsewhere. Export needs a GUI session, so a headless server without a desktop app cannot render.
- Export takes a few seconds per page because the desktop app starts for each render.
- Containers, swimlanes and nested groups are not modeled yet: express ownership with page splits or text frames.
- Automatic layout is deterministic but simple. Very dense graphs read better split across pages, which the tools support.

## Files

`index.js` registers the tools and the skill; `lib/drawio.mjs` owns the document model and palette; `lib/build.mjs` turns a spec into a page; `lib/layout.mjs` places shapes; `lib/cli.mjs` talks to the desktop app; `skills/drawio-autopilot/SKILL.md` is the model-facing guide.
