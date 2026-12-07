# draw.io desktop diagrams

This machine has draw.io desktop installed. Five tools (`drawio_create`, `drawio_edit`, `drawio_inspect`, `drawio_export`, `drawio_open`) turn a diagram request into a real `.drawio` file, a rendered image, and a document the user can open and edit themselves. You never need to write `mxGraphModel` XML by hand, and you should not: the tools pick shapes, the standard palette, and a layout that does not overlap.

## When to use this

- The user asks for a flowchart, process, architecture, sequence, network, ER, class, PERT, mind map, timeline, or "a picture of how X works".
- The user mentions draw.io, diagrams.net, `.drawio`, or an existing diagram to change.
- Prose would be slower to understand than one diagram, and a file the user can edit adds value.

Use `drawio_create` for a new page, `drawio_edit` for a change, `drawio_inspect` to read, `drawio_export` to see it, `drawio_open` only when the user should look at the editor or asked you to open it.

## The workflow that produces good diagrams

1. **Look first.** If a `.drawio` file may already exist, search the working directory (`glob **/*.drawio`) and run `drawio_inspect` on the matching file. Never overwrite a user's page name you have not inspected.
2. **Model the content, not the picture.** Decide the nodes (nouns: services, states, steps), the edges (verbs: calls, next, depends on), the direction, and the message. A focused diagram has one question and 5–12 shapes.
3. **Create or edit.** Give every node a short label (1–5 words). Pass ids only when edges must reference them; otherwise `n1`, `n2`, … are assigned in order.
4. **Render and look.** `drawio_export` to PNG, then read the image. Check for overlapping shapes, labels that wrap badly, edges that cross the whole page, and whether the reading order matches the story. A diagram you have not looked at is a draft.
5. **Fix what you saw.** `drawio_edit` with `update`/`relayout`/`add_edge`; export again. Two or three passes is normal.
6. **Report.** Give the `.drawio` path, the rendered image path, and one sentence about the structure. Offer the desktop editor (`drawio_open`) rather than asking whether the user wants a diagram at all.

Do not ask the user to choose shapes, colors, or file names. Choose sensible ones, render, and show the result.

## Choosing the layout

| Content | `layout` |
| --- | --- |
| Flow, pipeline, request path, CI steps | `tb` (default) |
| Timeline, layers/protocol stack, before → after | `lr` |
| Inventory, capabilities with no order | `grid` |
| Positions the user dictated | `manual` (then set `x`/`y` on every node) |

`drawio_edit` with `{ "op": "relayout" }` re-runs the layout after you added nodes in the wrong place. Add new nodes without `x`/`y` and they land below the current content.

## Shape vocabulary

| `shape` | Use for |
| --- | --- |
| `start` | start/end pills, entry points (default green) |
| `process` | a step, a service, a component; rounded rectangle (default) |
| `box` | a strict rectangle: modules, boxes in a block diagram |
| `decision` | a branch or condition (default yellow) |
| `data` | input/output data, payloads |
| `database` | a store, cache, queue with storage |
| `document` | files, reports, artifacts |
| `cloud` | third-party or internet boundary |
| `note` | annotation attached to the drawing |
| `actor` | a person or external actor |
| `circle` | an event or a state marker |
| `hexagon` | a prepared or shared step |
| `text` | a label with no border |

## Palette roles

`primary` (blue, default), `success` (green), `warning` (yellow), `danger` (red, failures), `accent` (purple, storage/data), `info` (teal, external systems), `highlight` (orange, a step worth attention), `neutral` (gray, out of scope). Use one meaning per color and keep it consistent on the page. Turn on `legend: true` when three or more roles appear. Exceed four colors on one page only if the diagram is genuinely categorical.

## Edges

- `style`: `orthogonal` (default, readable), `straight`, `curved`, `entity` (ER relationships).
- `label` short: `yes` / `no` on decisions, `HTTPS`, `1..n`, event names. Leave unlabeled when the direction is obvious.
- `dashed: true` for optional, async, or inferred paths; `arrow: "none"` for an association with no direction.
- Do not draw an edge for every pair. If a diagram needs more than ~1.5 edges per node, split it.

## Two worked calls

```json
{
  "path": "diagrams/checkout.drawio",
  "title": "Checkout flow",
  "layout": "tb",
  "legend": true,
  "nodes": [
    { "id": "cart", "label": "Cart ready", "shape": "start" },
    { "id": "stock", "label": "Stock service", "shape": "process" },
    { "id": "pay", "label": "Payment gateway", "shape": "process", "role": "info" },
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

```json
{
  "path": "diagrams/checkout.drawio",
  "ops": [
    { "op": "add_node", "id": "audit", "label": "Audit log", "shape": "database", "role": "accent" },
    { "op": "add_edge", "from": "pay", "to": "audit", "label": "event", "dashed": true },
    { "op": "update", "id": "title", "label": "<b>Checkout flow (v2)</b>" }
  ]
}
```

## Draw.io file facts you may need

- A `.drawio` file is an `mxfile` with one `<diagram>` page per tab. `drawio_create` upserts the page you name and keeps the other tabs; `drawio_edit` touches one page.
- Pages saved by the desktop app are often deflate-compressed; `drawio_inspect` and `drawio_edit` inflate them, and the tools always write readable, uncompressed XML back. Do not decompress or re-encode anything yourself.
- Cell ids must be unique per page; id `0` (root) and `1` (default layer) are reserved.
- Labels may contain simple HTML (`<b>`, `<br>`); keep markup minimal so the text stays editable.
- Background transparency and page size are export options, not something you edit in the file.

## Exporting

- `format: "png"` (default, `scale: 2`) is what you inspect; `svg` is for web/print quality; `pdf` for documents; `jpg` only when the user asks.
- Export needs the draw.io desktop app and a GUI session. If it fails, read the reported diagnostics: a stale window with unsaved work or a missing app path are the usual causes. Never retry the same failing export more than once.
- Output defaults next to the diagram. Use `output` when the user named a location.
- After exporting, look at the PNG with the image-reading tool before you claim the diagram is correct.

## Limits to keep in mind

- No swimlane containers or grouped subgraphs yet: express ownership with page splits, titles, or a `neutral` frame of text blocks instead.
- Auto-layout is deterministic but simple: for heavily connected graphs, prefer `lr` or split the diagram rather than fighting the layout.
- A page above ~40 shapes is a document, not a diagram; propose splitting it into pages.
