/**
 * draw.io autopilot — Host half.
 *
 * Gives the model a working understanding of draw.io desktop: five tools that
 * create, edit, inspect, export, and open .drawio documents without asking the
 * user to place a single shape, plus a skill that teaches when to reach for
 * which one.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve as resolvePath, dirname, basename, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildPage } from './lib/build.mjs'
import { exportDiagram, findExecutable, missingExecutableMessage, openInApp } from './lib/cli.mjs'
import {
  analyzePage,
  edgeStyle,
  makeEdge,
  makeText,
  makeVertex,
  normalizeRole,
  normalizeShape,
  parseDrawio,
  pageContent,
  roleOfStyle,
  serializeDrawio,
  shapeOfStyle,
  sizeFor,
  styleValue,
  vertexStyle,
} from './lib/drawio.mjs'
import { computeLayout } from './lib/layout.mjs'
import { routePoints } from './lib/route.mjs'

export const name = 'drawio-autopilot'
export const inject = ['tools', 'fs', 'workingDirectory', 'skills']

const SKILL_NAME = 'drawio-autopilot'
const MAX_READ_BYTES = 32 * 1024 * 1024
const EXPORT_FORMATS = { png: 'png', svg: 'svg', pdf: 'pdf', jpg: 'jpg', jpeg: 'jpg' }

// ---------------------------------------------------------------------------
// Small helpers shared by the tools
// ---------------------------------------------------------------------------

/** @param {unknown} value */
function text(value) {
  return [{ type: 'text', text: String(value) }]
}

function clip(value, max = 160) {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function stripHtml(value) {
  return String(value ?? '').replace(/<br\s*\/?>/gi, ' / ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
}

function isMissingError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /ENOENT|no such file|not exist|does not exist/i.test(message)
}

function requireString(args, key, what) {
  const value = args?.[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${key} is required: ${what}`)
  }
  return value.trim()
}

function optionalNumber(args, key, { min = -Infinity, max = Infinity, fallback } = {}) {
  const raw = args?.[key]
  if (raw === undefined || raw === null || raw === '') return fallback
  const value = typeof raw === 'number' ? raw : Number.parseFloat(raw)
  if (!Number.isFinite(value)) throw new Error(`${key} must be a number, got ${JSON.stringify(raw)}`)
  return Math.min(max, Math.max(min, value))
}

/**
 * Bounded file access for one tool call. Prefers the harness filesystem service
 * so policy and sandboxing stay in force, and falls back to Node's filesystem
 * for a path the service cannot represent yet, such as a file in a new folder.
 */
function openFile(ctx, exec) {
  const signal = exec.signal
  /**
   * The write policy the Session is running under. Writing through the harness
   * filesystem keeps the user's sandbox mode in force; without a live session
   * the backend applies its own default.
   */
  const writePolicy = () => {
    try {
      const session = exec.agent === undefined ? undefined : ctx.get('sessions')?.get(exec.agent.id)
      if (session === undefined) return undefined
      return ctx.get('sandboxPolicy')?.resolve({ session })
    } catch {
      return undefined
    }
  }
  const api = {
    async resolve(rawPath) {
      const cwd = exec.agent === undefined ? process.cwd() : await ctx.workingDirectory.ensure(exec.agent, signal)
      const absolute = isAbsolute(rawPath) ? rawPath : resolvePath(cwd, rawPath)
      let target
      try {
        target = await ctx.fs.resolve(absolute, { cwd, signal })
      } catch (error) {
        if (!isMissingError(error)) throw error
        await mkdir(dirname(absolute), { recursive: true }).catch(() => {})
        try {
          target = await ctx.fs.resolve(absolute, { cwd, signal })
        } catch {
          target = undefined
        }
      }
      return { absolute, displayPath: target?.displayPath ?? absolute, target }
    },
    async exists(access) {
      if (access.target !== undefined) return (await ctx.fs.stat(access.target, signal)) !== undefined
      try {
        await stat(access.absolute)
        return true
      } catch {
        return false
      }
    },
    async size(access) {
      if (access.target !== undefined) return (await ctx.fs.stat(access.target, signal))?.size
      try {
        return (await stat(access.absolute)).size
      } catch {
        return undefined
      }
    },
    async read(access) {
      if (access.target !== undefined) return await ctx.fs.readText(access.target, signal)
      return await readFile(access.absolute, 'utf8')
    },
    async write(access, content) {
      if (access.target !== undefined) await ctx.fs.writeText(access.target, content, undefined, signal, writePolicy())
      else await writeFile(access.absolute, content, 'utf8')
    },
    async load(access) {
      if (!(await api.exists(access))) throw new Error(`no file at ${access.displayPath}; create it with drawio_create first`)
      let content
      if (access.target !== undefined) {
        content = await ctx.fs.readText(access.target, signal)
      } else {
        const info = await stat(access.absolute)
        if (info.size > MAX_READ_BYTES) throw new Error(`${access.displayPath} is larger than 32 MiB; that is not a diagram this tool can safely rewrite`)
        content = await readFile(access.absolute, 'utf8')
      }
      return { document: parseDrawio(content, access.displayPath), content }
    },
  }
  return api
}

function pageByName(document, requested, displayPath) {
  if (requested === undefined) return document.pages[0]
  const name = String(requested).trim()
  const found = document.pages.find((page) => page.name === name) ?? document.pages.find((page) => page.id === name)
  if (found === undefined) {
    const names = document.pages.map((page) => JSON.stringify(page.name)).join(', ')
    throw new Error(`no page ${JSON.stringify(name)} in ${displayPath}; pages: ${names}`)
  }
  return found
}

function pageSummary(page) {
  const analysis = analyzePage(page)
  return {
    name: page.name,
    nodes: analysis.nodes.length,
    edges: analysis.edges.length,
    bounds: analysis.bounds,
    warnings: analysis.warnings.length,
  }
}

function cellLines(page, includeStyle, limit) {
  const lines = []
  const cells = page.cells.filter((cell) => cell.id !== '0' && cell.id !== '1')
  let shown = 0
  for (const cell of cells) {
    if (shown >= limit) break
    if (cell.edge) {
      lines.push(`${cell.id}  ${cell.source ?? '?'} -> ${cell.target ?? '?'}${cell.label ? `  ${JSON.stringify(clip(stripHtml(cell.label), 60))}` : ''}`)
    } else if (!cell.vertex) {
      lines.push(`${cell.id}  layer ${JSON.stringify(clip(stripHtml(cell.label), 40))}`)
    } else {
      const geometry = cell.geometry ?? {}
      const position = geometry.x === undefined ? 'no position' : `${Math.round(geometry.x)},${Math.round(geometry.y)} ${Math.round(geometry.width ?? 0)}x${Math.round(geometry.height ?? 0)}`
      const shape = shapeOfStyle(cell.style)
      const role = roleOfStyle(cell.style)
      lines.push(`${cell.id}  ${JSON.stringify(clip(stripHtml(cell.label), 48))}  [${shape}${role === undefined ? '' : `/${role}`}]  ${position}${includeStyle ? `  style="${clip(cell.style, 120)}"` : ''}`)
    }
    shown += 1
  }
  return lines
}

// ---------------------------------------------------------------------------
// drawio_create
// ---------------------------------------------------------------------------

function createSpec(args) {
  return {
    page: args.page,
    page_id: typeof args.page_id === 'string' ? args.page_id : undefined,
    title: args.title,
    subtitle: args.subtitle,
    layout: args.layout,
    gap_x: args.gap_x,
    gap_y: args.gap_y,
    columns: args.columns,
    legend: args.legend === true,
    nodes: args.nodes,
    edges: args.edges,
    texts: args.texts,
  }
}

// ---------------------------------------------------------------------------
// drawio_edit
// ---------------------------------------------------------------------------

function findCell(cells, id) {
  return cells.find((cell) => cell.id === id)
}

function removeCell(cells, id) {
  const doomed = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const cell of cells) {
      if (!doomed.has(cell.id) && doomed.has(cell.parent)) {
        doomed.add(cell.id)
        grew = true
      }
    }
  }
  return cells.filter((cell) => {
    if (doomed.has(cell.id)) return false
    if (cell.edge && (doomed.has(cell.source) || doomed.has(cell.target))) return false
    return true
  })
}

function maxBottom(nodes) {
  let bottom = 40
  for (const node of nodes) {
    const geometry = node.geometry
    if (geometry?.y === undefined) continue
    bottom = Math.max(bottom, geometry.y + (geometry.height ?? 0))
  }
  return bottom
}

/** Box of one shaped cell, used for edge routing on an edited page. */
function boxOfCell(cell) {
  return {
    x: cell.geometry?.x ?? 0,
    y: cell.geometry?.y ?? 0,
    width: cell.geometry?.width ?? 120,
    height: cell.geometry?.height ?? 60,
  }
}

/** Waypoints that keep a new or re-laid edge out of the other shapes. */
function routeForCells(cells, sourceId, targetId) {
  const source = findCell(cells, sourceId)
  const target = findCell(cells, targetId)
  if (source === undefined || target === undefined || !source.vertex || !target.vertex) return undefined
  const obstacles = cells
    .filter((cell) => cell.vertex && cell.id !== '0' && cell.id !== '1' && cell.id !== sourceId && cell.id !== targetId)
    .filter((cell) => cell.geometry?.x !== undefined)
    .map(boxOfCell)
  return routePoints(boxOfCell(source), boxOfCell(target), obstacles, {})
}

function applyOps(page, ops, pageOptions) {
  let cells = page.cells.slice()
  const applied = []
  const warnings = []

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]
    if (op === null || typeof op !== 'object') throw new Error(`ops[${index}] must be an object with an op field`)
    const kind = String(op.op ?? '')
    try {
      if (kind === 'add_node') {
        const shape = normalizeShape(op.shape)
        const role = normalizeRole(op.role ?? 'primary')
        const size = sizeFor(shape, op.width, op.height)
        const nodes = cells.filter((cell) => cell.vertex && cell.id !== '0' && cell.id !== '1' && !cell.edge && shapeOfStyle(cell.style) !== 'text')
        const id = typeof op.id === 'string' && op.id.trim() !== '' ? op.id.trim() : undefined
        if (id !== undefined && findCell(cells, id) !== undefined) throw new Error(`cell id "${id}" already exists`)
        const x = optionalNumber(op, 'x', { fallback: 40 })
        const y = optionalNumber(op, 'y', { fallback: maxBottom(nodes) + 70 })
        const cell = makeVertex({
          id,
          label: String(op.label ?? '').replace(/\r\n?/g, '\n').replace(/\n/g, '<br>'),
          style: vertexStyle({ shape, role, fill: op.fill, stroke: op.stroke, bold: op.bold === true, fontSize: op.fontSize }),
          x,
          y,
          width: size.width,
          height: size.height,
        })
        cells.push(cell)
        applied.push({ op: kind, id: cell.id, label: clip(stripHtml(cell.label), 40), x, y })
        continue
      }

      if (kind === 'add_edge') {
        const from = requireString(op, 'from', 'add_edge needs the source node id')
        const to = requireString(op, 'to', 'add_edge needs the target node id')
        for (const [side, id] of [['from', from], ['to', to]]) {
          if (findCell(cells, id) === undefined) throw new Error(`${side} "${id}" is not a cell id on this page`)
        }
        const label = String(op.label ?? '').replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
        const cell = makeEdge({
          id: typeof op.id === 'string' ? op.id : undefined,
          source: from,
          target: to,
          label,
          style: edgeStyle({ variant: op.style, arrow: op.arrow, dashed: op.dashed === true, thickness: op.thickness, color: op.color, startArrow: op.startArrow, label }),
          points: routeForCells(cells, from, to),
        })
        cells.push(cell)
        applied.push({ op: kind, id: cell.id, from, to, label: clip(stripHtml(label), 40) })
        continue
      }

      if (kind === 'add_text') {
        const content = String(op.text ?? '').trim()
        if (content === '') throw new Error('add_text needs text')
        const cell = makeText({
          id: typeof op.id === 'string' ? op.id : undefined,
          text: content.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>'),
          x: optionalNumber(op, 'x', { fallback: 40 }),
          y: optionalNumber(op, 'y', { fallback: 40 }),
          width: optionalNumber(op, 'width', { fallback: 280 }),
          height: optionalNumber(op, 'height', { fallback: 40 }),
          fontSize: optionalNumber(op, 'size', { fallback: 14 }),
          bold: op.bold === true,
          align: typeof op.align === 'string' ? op.align : 'left',
        })
        cells.push(cell)
        applied.push({ op: kind, id: cell.id })
        continue
      }

      if (kind === 'update') {
        const id = requireString(op, 'id', 'update needs the cell id to change')
        const cell = findCell(cells, id)
        if (cell === undefined) throw new Error(`no cell "${id}" on this page`)
        if (op.label !== undefined) cell.label = String(op.label).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
        if (cell.vertex) {
          const restyle = op.shape !== undefined || op.role !== undefined || op.fill !== undefined || op.stroke !== undefined || op.bold !== undefined || op.fontSize !== undefined
          if (restyle) {
            const shape = op.shape !== undefined ? normalizeShape(op.shape) : shapeOfStyle(cell.style)
            const role = op.role !== undefined ? normalizeRole(op.role) : roleOfStyle(cell.style) ?? 'primary'
            const bold = op.bold !== undefined ? op.bold === true : styleValue(cell.style, 'fontStyle') === '1'
            const fontSize = op.fontSize !== undefined ? Number(op.fontSize) : Number.parseFloat(styleValue(cell.style, 'fontSize') ?? '') || undefined
            cell.style = vertexStyle({ shape, role, fill: op.fill, stroke: op.stroke, bold, fontSize })
          }
          cell.geometry = cell.geometry ?? {}
          for (const key of ['x', 'y', 'width', 'height']) {
            const value = optionalNumber(op, key, {})
            if (value !== undefined) cell.geometry[key] = value
          }
        }
        applied.push({ op: kind, id })
        continue
      }

      if (kind === 'delete') {
        const id = requireString(op, 'id', 'delete needs the cell id to remove')
        if (findCell(cells, id) === undefined) throw new Error(`no cell "${id}" on this page`)
        cells = removeCell(cells, id)
        applied.push({ op: kind, id })
        continue
      }

      if (kind === 'relayout') {
        const nodes = cells.filter((cell) => cell.vertex && cell.id !== '0' && cell.id !== '1' && cell.parent === '1' && shapeOfStyle(cell.style) !== 'text' && cell.geometry !== null)
        if (nodes.length === 0) throw new Error('there are no positioned shapes to lay out')
        const edges = cells.filter((cell) => cell.edge).map((cell) => ({ source: cell.source, target: cell.target }))
        const direction = String(op.layout ?? pageOptions.layout ?? 'tb')
        const { positions } = computeLayout(
          nodes.map((cell) => ({ id: cell.id, width: cell.geometry?.width ?? 160, height: cell.geometry?.height ?? 70 })),
          edges,
          { direction, gapX: op.gap_x, gapY: op.gap_y },
        )
        const hasHeader = cells.some((cell) => cell.id === 'title')
        const shift = hasHeader ? 96 : 0
        for (const cell of nodes) {
          const point = positions.get(cell.id)
          if (point === undefined) continue
          cell.geometry.x = point.x
          cell.geometry.y = point.y + shift
        }
        // Old waypoints belong to the previous layout; route again from the new positions.
        for (const cell of cells) {
          if (!cell.edge) continue
          const points = routeForCells(cells, cell.source, cell.target)
          cell.geometry = cell.geometry ?? { relative: true }
          if (points === undefined) delete cell.geometry.points
          else cell.geometry.points = points
        }
        applied.push({ op: kind, layout: direction, nodes: nodes.length })
        continue
      }

      throw new Error(`unknown op ${JSON.stringify(kind)}; use add_node, add_edge, add_text, update, delete, or relayout`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`ops[${index}] (${kind || 'no op'}): ${message}`)
    }
  }

  return { page: { ...page, cells }, applied, warnings }
}

// ---------------------------------------------------------------------------
// Export helpers
// ---------------------------------------------------------------------------

function slug(value) {
  return String(value).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page'
}

function pngSize(bytes) {
  if (bytes.length < 24) return undefined
  const signature = [137, 80, 78, 71]
  for (let index = 0; index < 4; index += 1) if (bytes[index] !== signature[index]) return undefined
  const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]
  const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
  if (width <= 0 || height <= 0) return undefined
  return { width, height }
}

function usefulStderr(stderr) {
  return String(stderr ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .filter((line) => !/disk_cache|cache_util|gpu_disk_cache|Unable to (move|create) cache|Gpu Cache Creation failed|Vulkan|DevTools|libva|Fontconfig/i.test(line))
    .slice(-6)
    .join('\n')
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'drawio_create',
    description: 'Create or replace one page of a .drawio diagram from a compact spec: nodes with labels, edges between them, an optional title and legend. Chooses draw.io shapes and the standard palette, lays the graph out automatically, and writes a valid draw.io desktop document. Use this instead of writing mxGraph XML by hand. Existing pages of the same file are kept.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Target .drawio file; relative paths resolve against the working directory and missing folders are created. .drawio is appended when the path has no extension.' },
        page: { type: 'string', description: 'Page (tab) name. Defaults to "Page-1"; reusing a name replaces that page only.' },
        title: { type: 'string', description: 'Diagram title drawn at the top. Write the question the diagram answers, such as "Checkout flow".' },
        subtitle: { type: 'string', description: 'One short line under the title, such as scope or date.' },
        layout: { type: 'string', enum: ['tb', 'lr', 'grid', 'manual'], description: 'Automatic layout direction: tb top-to-bottom (default), lr left-to-right (pipelines, timelines), grid (unordered inventory), manual (use each node x and y).' },
        gap_x: { type: 'number', description: 'Horizontal gap between shapes in pixels, 10 to 400. Defaults to 90.' },
        gap_y: { type: 'number', description: 'Vertical gap between layers in pixels, 10 to 400. Defaults to 70.' },
        legend: { type: 'boolean', description: 'Draw a legend for the roles in use. Defaults to false; turn it on when the diagram uses three or more colors.' },
        nodes: {
          type: 'array',
          description: 'Shapes on the page, in reading order. Labels may contain <br> for line breaks and simple HTML such as <b>.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', description: 'Short id used by edges. Defaults to n1, n2, …' },
              label: { type: 'string', description: 'Text inside the shape; keep it under about five words.' },
              shape: { type: 'string', description: 'process (default), box, decision, start, end, data, database, document, cloud, note, text, actor, circle, hexagon, callout.' },
              role: { type: 'string', description: 'Palette choice: primary, success, warning, danger, accent, info, highlight, neutral. Defaults by shape.' },
              fill: { type: 'string', description: 'Explicit fill color such as #dae8fc; overrides the role.' },
              stroke: { type: 'string', description: 'Explicit stroke color; overrides the role.' },
              width: { type: 'number', description: 'Width in pixels. Defaults by shape.' },
              height: { type: 'number', description: 'Height in pixels. Defaults by shape.' },
              x: { type: 'number', description: 'X coordinate, used only with layout "manual".' },
              y: { type: 'number', description: 'Y coordinate, used only with layout "manual".' },
              bold: { type: 'boolean' },
              fontSize: { type: 'number', description: 'Font size in points.' },
              dashed: { type: 'boolean' },
            },
            required: ['label'],
          },
        },
        edges: {
          type: 'array',
          description: 'Connections between node ids.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              from: { type: 'string', description: 'Source node id.' },
              to: { type: 'string', description: 'Target node id.' },
              label: { type: 'string', description: 'Edge label such as "yes", "reject", or "HTTPS".' },
              style: { type: 'string', enum: ['orthogonal', 'straight', 'curved', 'entity'], description: 'Routing style. Defaults to orthogonal.' },
              arrow: { type: 'string', enum: ['block', 'classic', 'open', 'none', 'diamond', 'oval'], description: 'Arrow head at the target. Defaults to block.' },
              dashed: { type: 'boolean', description: 'Use a dashed line (dependencies, optional paths).' },
              thickness: { type: 'number', description: 'Line width in pixels, defaults to 1.' },
              color: { type: 'string', description: 'Line color, defaults to #666666.' },
            },
            required: ['from', 'to'],
          },
        },
        texts: {
          type: 'array',
          description: 'Free text blocks: annotations, section headers, notes with no border.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              size: { type: 'number' },
              bold: { type: 'boolean' },
              align: { type: 'string', enum: ['left', 'center', 'right'] },
            },
            required: ['text'],
          },
        },
      },
      required: ['path', 'nodes'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          page: { type: 'string' },
          pages: { type: 'array', items: { type: 'string' } },
          nodes: { type: 'integer' },
          edges: { type: 'integer' },
          layout: { type: 'string' },
          bounds: { type: 'object', additionalProperties: true },
          warnings: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.text),
    },
    async execute(args, exec) {
      const rawPath = requireString(args, 'path', 'give the .drawio file to write')
      const withExtension = extname(rawPath) === '' ? `${rawPath}.drawio` : rawPath
      const io = openFile(ctx, exec)
      const file = await io.resolve(withExtension)
      const existingNames = []
      let pages = []
      if (await io.exists(file)) {
        const loaded = await io.load(file)
        pages = loaded.document.pages
        existingNames.push(...pages.map((page) => page.name))
      }

      const built = buildPage(createSpec(args))
      const targetName = built.page.name
      const index = pages.findIndex((page) => page.name === targetName)
      if (index >= 0) {
        if (String(built.page.id) === 'page-1') built.page.id = pages[index].id
        pages[index] = built.page
      } else {
        pages.push(built.page)
      }

      const xml = serializeDrawio(pages)
      await io.write(file, xml)
      const analysis = analyzePage(built.page)
      const replaced = existingNames.includes(targetName)
      const pageList = pages.map((page) => page.name)
      const lines = [
        `${replaced ? 'Replaced' : 'Created'} page ${JSON.stringify(targetName)} in ${file.displayPath}`,
        `  ${built.stats.nodeCount} shapes, ${built.stats.edgeCount} edges, layout ${built.stats.layout}, ${pages.length} page${pages.length === 1 ? '' : 's'} total`,
        analysis.warnings.length > 0 ? `  warnings: ${analysis.warnings.slice(0, 4).join('; ')}` : '',
        `Next: drawio_export to render a PNG and check how it looks, or drawio_edit to adjust shapes.`,
      ].filter((line) => line !== '')
      return {
        path: file.displayPath,
        page: targetName,
        pages: pageList,
        nodes: built.stats.nodeCount,
        edges: built.stats.edgeCount,
        layout: built.stats.layout,
        bounds: built.stats.bounds,
        warnings: analysis.warnings,
        text: lines.join('\n'),
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'drawio_edit',
    description: 'Change one page of an existing .drawio file without rewriting it: add shapes, connect cells, add free text, retitle, restyle, move, resize, delete, or re-run the automatic layout. Applies the operations in order, writes the file atomically, and keeps the other pages. Use drawio_inspect first to get exact cell ids.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Existing .drawio file; relative paths resolve against the working directory.' },
        page: { type: 'string', description: 'Page name or id. Defaults to the first page.' },
        ops: {
          type: 'array',
          description: 'Operations applied in order.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              op: { type: 'string', enum: ['add_node', 'add_edge', 'add_text', 'update', 'delete', 'relayout'] },
              id: { type: 'string', description: 'Cell id: for update/delete, the existing cell; for add_node/add_text/add_edge, an optional id to assign.' },
              label: { type: 'string', description: 'New or added label.' },
              shape: { type: 'string', description: 'For add_node/update: draw.io shape preset.' },
              role: { type: 'string', description: 'For add_node/update: palette role.' },
              fill: { type: 'string' },
              stroke: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              bold: { type: 'boolean' },
              fontSize: { type: 'number' },
              from: { type: 'string', description: 'For add_edge: source cell id.' },
              to: { type: 'string', description: 'For add_edge: target cell id.' },
              style: { type: 'string', enum: ['orthogonal', 'straight', 'curved', 'entity'] },
              arrow: { type: 'string', enum: ['block', 'classic', 'open', 'none', 'diamond', 'oval'] },
              dashed: { type: 'boolean' },
              thickness: { type: 'number' },
              color: { type: 'string' },
              text: { type: 'string', description: 'For add_text: the text to place.' },
              size: { type: 'number', description: 'For add_text: font size.' },
              align: { type: 'string', enum: ['left', 'center', 'right'] },
              layout: { type: 'string', enum: ['tb', 'lr', 'grid', 'manual'], description: 'For relayout: direction; manual leaves coordinates untouched.' },
              gap_x: { type: 'number', description: 'For relayout: horizontal gap.' },
              gap_y: { type: 'number', description: 'For relayout: vertical gap.' },
            },
            required: ['op'],
          },
        },
      },
      required: ['path', 'ops'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          page: { type: 'string' },
          applied: { type: 'array', items: { type: 'object', additionalProperties: true } },
          nodes: { type: 'integer' },
          edges: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.text),
    },
    async execute(args, exec) {
      const rawPath = requireString(args, 'path', 'give the .drawio file to change')
      if (!Array.isArray(args.ops) || args.ops.length === 0) throw new Error('ops must be a non-empty array of operations')
      if (args.ops.length > 200) throw new Error('ops has more than 200 entries; split the edit into steps')
      const io = openFile(ctx, exec)
      const file = await io.resolve(rawPath)
      const loaded = await io.load(file)
      const page = pageByName(loaded.document, args.page, file.displayPath)
      const pageIndex = loaded.document.pages.indexOf(page)
      const result = applyOps(page, args.ops, { layout: 'tb' })
      const pages = loaded.document.pages.slice()
      pages[pageIndex] = result.page
      await io.write(file, serializeDrawio(pages))
      const analysis = analyzePage(result.page)
      const opLines = result.applied.map((entry) => {
        if (entry.op === 'add_node') return `  add_node ${entry.id} ${JSON.stringify(entry.label ?? '')} at ${entry.x},${entry.y}`
        if (entry.op === 'add_edge') return `  add_edge ${entry.id} ${entry.from} -> ${entry.to}${entry.label ? ` ${JSON.stringify(entry.label)}` : ''}`
        if (entry.op === 'relayout') return `  relayout (${entry.layout}) on ${entry.nodes} shapes`
        return `  ${entry.op} ${entry.id}`
      })
      const lines = [
        `Updated page ${JSON.stringify(result.page.name)} in ${file.displayPath}: ${result.applied.length} operation${result.applied.length === 1 ? '' : 's'}`,
        ...opLines,
        `  now ${analysis.nodes.length} shapes, ${analysis.edges.length} edges`,
        analysis.warnings.length > 0 ? `  warnings: ${analysis.warnings.slice(0, 4).join('; ')}` : '',
      ].filter((line) => line !== '')
      return {
        path: file.displayPath,
        page: result.page.name,
        applied: result.applied,
        nodes: analysis.nodes.length,
        edges: analysis.edges.length,
        warnings: analysis.warnings,
        text: lines.join('\n'),
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'drawio_inspect',
    description: 'Read a .drawio file and report its structure: pages, shapes with cell ids, labels, shape kinds, palette roles and geometry, edges with their endpoints, page bounds, and layout warnings such as duplicate ids, dangling edges, missing geometry, and overlapping shapes. Inflates pages the desktop app saved compressed. Use it before editing and to verify a result.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'The .drawio file to read.' },
        page: { type: 'string', description: 'Page name or id to list cells for. Defaults to the first page; all pages are always summarized.' },
        max_cells: { type: 'integer', description: 'Largest number of cells to list, 1 to 500. Defaults to 200.' },
        include_style: { type: 'boolean', description: 'Include each cell raw style string, for precise restyling.' },
      },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          compressed: { type: 'boolean' },
          pages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                nodes: { type: 'integer' },
                edges: { type: 'integer' },
                bounds: { type: 'object', additionalProperties: true },
                warnings: { type: 'integer' },
              },
            },
          },
          page: { type: 'string' },
          cells: { type: 'array', items: { type: 'string' } },
          truncated: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.text),
    },
    async execute(args, exec) {
      const rawPath = requireString(args, 'path', 'give the .drawio file to inspect')
      const maxCells = Math.round(optionalNumber(args, 'max_cells', { min: 1, max: 500, fallback: 200 }))
      const io = openFile(ctx, exec)
      const file = await io.resolve(rawPath)
      const loaded = await io.load(file)
      const page = pageByName(loaded.document, args.page, file.displayPath)
      const analysis = analyzePage(page)
      const lines = cellLines(page, args.include_style === true, maxCells)
      const truncated = lines.length >= maxCells
      const pageList = loaded.document.pages.map(pageSummary)
      const header = [
        `${file.displayPath} — ${loaded.document.pages.length} page${loaded.document.pages.length === 1 ? '' : 's'}${loaded.document.compressed ? ' (compressed pages are inflated for reading)' : ''}`,
        `page ${JSON.stringify(page.name)}: ${analysis.nodes.length} shapes, ${analysis.edges.length} edges${analysis.bounds === undefined ? '' : `, ${Math.round(analysis.bounds.width)}x${Math.round(analysis.bounds.height)} px`}`,
        'cells:',
        ...lines,
        truncated ? `… ${page.cells.length - maxCells} more cells not listed; raise max_cells to see them` : '',
        analysis.warnings.length > 0 ? 'warnings:' : '',
        ...analysis.warnings.slice(0, 12).map((warning) => `  - ${warning}`),
        analysis.warnings.length > 12 ? `  - and ${analysis.warnings.length - 12} more` : '',
      ].filter((line) => line !== '')
      return {
        path: file.displayPath,
        compressed: loaded.document.compressed,
        pages: pageList,
        page: page.name,
        cells: lines,
        truncated,
        warnings: analysis.warnings,
        text: header.join('\n'),
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'drawio_export',
    description: 'Render a .drawio file or one of its pages to PNG, SVG, PDF, or JPG with the installed draw.io desktop app, then report the output path, byte size, and pixel size. Export a PNG to look at the drawing yourself before reporting back, and keep the file next to the diagram or at the path the user asked for.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'The .drawio file to render.' },
        format: { type: 'string', enum: ['png', 'svg', 'pdf', 'jpg'], description: 'Output format. Defaults to png, which is what you can look at.' },
        output: { type: 'string', description: 'Output path. Defaults to the diagram path with the format extension, plus a page suffix when a page other than the first is exported.' },
        page: { type: 'string', description: 'Page name or 0-based page index. Defaults to the first page.' },
        scale: { type: 'number', description: 'Export scale for raster formats, 0.5 to 6. Defaults to 2, which is crisp without being huge.' },
        border: { type: 'number', description: 'Margin in pixels around the drawing, 0 to 100. Defaults to 10.' },
        transparent: { type: 'boolean', description: 'Transparent background instead of white.' },
      },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source: { type: 'string' },
          output: { type: 'string' },
          format: { type: 'string' },
          page: { type: 'string' },
          bytes: { type: 'integer' },
          width: { type: 'integer' },
          height: { type: 'integer' },
          duration_ms: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.text),
    },
    async execute(args, exec) {
      const rawPath = requireString(args, 'path', 'give the .drawio file to render')
      const format = EXPORT_FORMATS[String(args.format ?? 'png').toLowerCase()]
      if (format === undefined) throw new Error('format must be one of png, svg, pdf, jpg')
      const io = openFile(ctx, exec)
      const file = await io.resolve(rawPath)
      const loaded = await io.load(file)
      const pages = loaded.document.pages
      let pageIndex = 0
      let pageName = pages[0].name
      if (args.page !== undefined && args.page !== null && args.page !== '') {
        const raw = args.page
        const asIndex = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10)
        if (Number.isInteger(asIndex) && String(asIndex) === String(raw).trim()) {
          if (asIndex < 0 || asIndex >= pages.length) throw new Error(`page index ${asIndex} is out of range; the file has ${pages.length} page(s)`)
          pageIndex = asIndex
          pageName = pages[asIndex].name
        } else {
          const found = pageByName(loaded.document, raw, file.displayPath)
          pageIndex = pages.indexOf(found)
          pageName = found.name
        }
      }

      const extension = extname(file.absolute).toLowerCase()
      const base = extension === '' ? file.absolute : file.absolute.slice(0, -extension.length)
      let outputPath
      if (typeof args.output === 'string' && args.output.trim() !== '') {
        const requested = await io.resolve(args.output.trim())
        outputPath = requested.absolute
      } else if (pageIndex > 0 || pages.length > 1) {
        outputPath = `${base}-${slug(pageName)}.${format}`
      } else {
        outputPath = `${base}.${format}`
      }

      const executable = findExecutable(undefined)
      if (executable === undefined) throw new Error(missingExecutableMessage())

      const started = Date.now()
      const common = {
        executable,
        input: file.absolute,
        output: outputPath,
        format,
        scale: optionalNumber(args, 'scale', { min: 0.5, max: 6, fallback: 2 }),
        border: optionalNumber(args, 'border', { min: 0, max: 100, fallback: 10 }),
        transparent: args.transparent === true,
        signal: exec.signal,
      }
      // draw.io 27 numbers pages from 1, older builds from 0; the first page
      // needs no flag at all, and the second attempt covers the older scheme.
      let outcome = await exportDiagram({ ...common, pageIndex: pageIndex === 0 ? undefined : pageIndex + 1 })
      if (outcome.code !== 0 && /invalid page index/i.test(outcome.stderr)) {
        outcome = await exportDiagram({ ...common, pageIndex })
      }
      const durationMs = Date.now() - started

      let size
      try {
        size = (await stat(outputPath)).size
      } catch {
        size = undefined
      }
      if (outcome.timedOut) throw new Error(`draw.io export timed out after ${Math.round(durationMs / 1000)}s. Close a running draw.io window with unsaved changes, or export again`)
      if (size === undefined) {
        const diagnostics = usefulStderr(outcome.stderr)
        throw new Error(`draw.io exit code ${outcome.code} produced no file at ${outputPath}${diagnostics === '' ? '' : `\n${diagnostics}`}`)
      }

      let dimensions
      if (format === 'png') {
        try {
          const head = await readPngHead(outputPath)
          dimensions = pngSize(head)
        } catch {
          dimensions = undefined
        }
      }

      const warnings = analyzePage(pages[pageIndex]).warnings
      const lines = [
        `Exported ${format.toUpperCase()} for page ${JSON.stringify(pageName)}: ${outputPath}`,
        `  ${(size / 1024).toFixed(1)} KiB${dimensions === undefined ? '' : `, ${dimensions.width}x${dimensions.height} px`}, ${(durationMs / 1000).toFixed(1)}s`,
        format === 'png' ? 'Look at the image before reporting the diagram as done.' : '',
        warnings.length > 0 ? `  drawing warnings: ${warnings.slice(0, 3).join('; ')}` : '',
      ].filter((line) => line !== '')
      return {
        source: file.displayPath,
        output: outputPath,
        format,
        page: pageName,
        bytes: size,
        width: dimensions?.width,
        height: dimensions?.height,
        duration_ms: durationMs,
        warnings,
        text: lines.join('\n'),
      }
    },
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'drawio_open',
    description: 'Open a .drawio file in the draw.io desktop editor so the user can see or change it, and report which app path was used. Returns without waiting for the window. Also useful to prove the desktop app is installed and reachable.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'The .drawio file to open.' },
      },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          app: { type: 'string' },
          opened: { type: 'boolean' },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.text),
    },
    async execute(args, exec) {
      const rawPath = requireString(args, 'path', 'give the .drawio file to open')
      const io = openFile(ctx, exec)
      const file = await io.resolve(rawPath)
      if (!(await io.exists(file))) throw new Error(`no file at ${file.displayPath}; create it with drawio_create first`)
      const executable = findExecutable(undefined)
      if (executable === undefined) throw new Error(missingExecutableMessage())
      openInApp(executable, file.absolute)
      return {
        path: file.displayPath,
        app: executable,
        opened: true,
        text: `Opened ${file.displayPath} in draw.io desktop (${executable}). The window is the user's to look at; continue without waiting.`,
      }
    },
  }))

  registerSkill(ctx)
}

async function readPngHead(path) {
  const handle = await readFile(path)
  return new Uint8Array(handle.buffer, handle.byteOffset, Math.min(handle.byteLength, 64))
}

function registerSkill(ctx) {
  let directory
  let content
  try {
    directory = fileURLToPath(new URL('./skills/drawio-autopilot/', import.meta.url))
    content = readFileSync(new URL('./skills/drawio-autopilot/SKILL.md', import.meta.url), 'utf8')
  } catch {
    return
  }
  if (content.trim() === '') return
  ctx.effect(() => ctx.skills.register({
    name: SKILL_NAME,
    description: 'Work with draw.io desktop: build, edit, inspect, and render .drawio diagrams with the drawio_* tools instead of hand-written XML.',
    whenToUse: 'Use when the user asks for a diagram (flowchart, architecture, sequence, ER, network, mind map, timeline), mentions draw.io, diagrams.net, or a .drawio file, or needs a picture of a process rather than prose.',
    content,
    source: 'custom',
    resourceBase: { kind: 'directory', path: directory },
  }))
}
