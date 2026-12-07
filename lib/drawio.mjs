/**
 * draw.io document model: palette, shape presets, style builders, parser,
 * serializer, and structural analysis. No external dependencies.
 */
import { childOf, childrenOf, decodeEntities, decodeDiagramPayload, escapeAttribute, parseXml } from './xml.mjs'

/** Semantic palette: the fill/stroke pairs draw.io users know from the default theme. */
export const ROLES = {
  primary: { fill: '#dae8fc', stroke: '#6c8ebf', label: 'Primary' },
  success: { fill: '#d5e8d4', stroke: '#82b366', label: 'Success' },
  warning: { fill: '#fff2cc', stroke: '#d6b656', label: 'Warning' },
  danger: { fill: '#f8cecc', stroke: '#b85450', label: 'Danger' },
  accent: { fill: '#e1d5e7', stroke: '#9673a6', label: 'Accent' },
  info: { fill: '#b0e3e6', stroke: '#0e8088', label: 'Info' },
  highlight: { fill: '#ffe6cc', stroke: '#d79b00', label: 'Highlight' },
  neutral: { fill: '#f5f5f5', stroke: '#666666', label: 'Neutral' },
}

const SHAPES = {
  process: { w: 160, h: 70, base: 'rounded=1;whiteSpace=wrap;html=1;arcSize=12;' },
  box: { w: 150, h: 60, base: 'rounded=0;whiteSpace=wrap;html=1;' },
  decision: { w: 160, h: 90, base: 'rhombus;whiteSpace=wrap;html=1;' },
  start: { w: 140, h: 50, base: 'rounded=1;whiteSpace=wrap;html=1;arcSize=50;' },
  data: { w: 160, h: 60, base: 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fixedSize=1;size=16;' },
  database: { w: 130, h: 90, base: 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;' },
  document: { w: 150, h: 80, base: 'shape=document;whiteSpace=wrap;html=1;boundedLbl=1;' },
  cloud: { w: 160, h: 90, base: 'ellipse;shape=cloud;whiteSpace=wrap;html=1;' },
  note: { w: 160, h: 80, base: 'shape=note;whiteSpace=wrap;html=1;backgroundOutline=1;darkOpacity=0.05;size=16;' },
  text: { w: 160, h: 30, base: 'text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;' },
  actor: { w: 60, h: 90, base: 'shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;' },
  circle: { w: 80, h: 80, base: 'ellipse;whiteSpace=wrap;html=1;' },
  hexagon: { w: 140, h: 80, base: 'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1;fixedSize=1;size=20;' },
  callout: { w: 160, h: 70, base: 'shape=callout;whiteSpace=wrap;html=1;perimeter=calloutPerimeter;' },
}

const SHAPE_ALIASES = {
  rectangle: 'process',
  rect: 'box',
  rounded: 'process',
  task: 'process',
  action: 'process',
  service: 'process',
  component: 'process',
  terminator: 'start',
  end: 'start',
  diamond: 'decision',
  condition: 'decision',
  question: 'decision',
  parallelogram: 'data',
  input: 'data',
  output: 'data',
  cylinder: 'database',
  storage: 'database',
  db: 'database',
  file: 'document',
  doc: 'document',
  ellipse: 'circle',
  dot: 'circle',
  person: 'actor',
  user: 'actor',
  label: 'text',
  caption: 'text',
}

/** Resolve a shape name the model wrote onto a preset key. */
export function normalizeShape(name) {
  if (typeof name !== 'string' || name.trim() === '') return 'process'
  const key = name.trim().toLowerCase()
  if (SHAPES[key] !== undefined) return key
  const alias = SHAPE_ALIASES[key]
  return alias === undefined ? 'process' : alias
}

/** Resolve a role name; unknown roles fall back to the default palette entry. */
export function normalizeRole(name) {
  if (typeof name !== 'string' || name.trim() === '') return 'primary'
  const key = name.trim().toLowerCase()
  return ROLES[key] === undefined ? 'primary' : key
}

export function roleOfStyle(style) {
  const fill = styleValue(style, 'fillColor')
  if (fill === undefined) return undefined
  for (const [name, palette] of Object.entries(ROLES)) {
    if (palette.fill.toLowerCase() === fill.toLowerCase()) return name
  }
  return undefined
}

/** Read one `key=value` pair out of a draw.io style string. */
export function styleValue(style, key) {
  if (typeof style !== 'string') return undefined
  for (const part of style.split(';')) {
    const at = part.indexOf('=')
    if (at === -1) continue
    if (part.slice(0, at).trim() === key) return part.slice(at + 1).trim()
  }
  return undefined
}

/** Describe the drawn shape of a style string in the vocabulary this plugin uses. */
export function shapeOfStyle(style) {
  const text = String(style ?? '')
  if (/^text;/.test(text) || text.startsWith('text;')) return 'text'
  if (/shape=cloud/.test(text)) return 'cloud'
  if (/shape=cylinder/.test(text)) return 'database'
  if (/shape=document/.test(text)) return 'document'
  if (/shape=note/.test(text)) return 'note'
  if (/shape=umlActor/.test(text)) return 'actor'
  if (/shape=hexagon/.test(text)) return 'hexagon'
  if (/shape=parallelogram/.test(text)) return 'data'
  if (/shape=callout/.test(text)) return 'callout'
  if (/rhombus/.test(text)) return 'decision'
  if (/ellipse/.test(text)) return 'circle'
  if (/rounded=1/.test(text)) return 'process'
  return 'box'
}

function num(value) {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function fmt(value) {
  const number = num(value)
  if (number === undefined) return '0'
  return String(Math.round(number * 100) / 100)
}

/** Default size for a shape, honoring explicit width/height when given. */
export function sizeFor(shape, width, height) {
  const preset = SHAPES[normalizeShape(shape)] ?? SHAPES.process
  const w = num(width)
  const h = num(height)
  return {
    width: w !== undefined && w > 0 ? Math.round(w) : preset.w,
    height: h !== undefined && h > 0 ? Math.round(h) : preset.h,
  }
}

/** Build a vertex style: preset geometry plus a semantic palette. */
export function vertexStyle({ shape = 'process', role, fill, stroke, bold = false, fontSize, dashed = false, align } = {}) {
  const key = normalizeShape(shape)
  const preset = SHAPES[key]
  const palette = ROLES[normalizeRole(role)] ?? ROLES.primary
  let style = preset.base
  if (key !== 'text') {
    style += `fillColor=${fill ?? palette.fill};strokeColor=${stroke ?? palette.stroke};`
    style += 'strokeWidth=1;'
  } else if (fontSize !== undefined || bold) {
    style += 'fillColor=none;strokeColor=none;'
  }
  if (bold) style += 'fontStyle=1;'
  if (fontSize !== undefined) style += `fontSize=${Math.round(fontSize)};`
  if (dashed) style += 'dashed=1;'
  if (align !== undefined) style += `align=${align};`
  return style
}

const EDGE_STYLES = {
  orthogonal: 'edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;',
  straight: 'html=1;',
  curved: 'edgeStyle=orthogonalEdgeStyle;curved=1;html=1;',
  entity: 'edgeStyle=entityRelationEdgeStyle;html=1;',
}

const ARROWS = {
  block: 'endArrow=block;endFill=1;',
  classic: 'endArrow=classic;endFill=1;',
  open: 'endArrow=open;endFill=0;',
  none: 'endArrow=none;',
  diamond: 'endArrow=diamond;endFill=1;',
  oval: 'endArrow=oval;endFill=1;',
}

/** Build an edge style from the small style vocabulary exposed to the model. */
export function edgeStyle({ variant = 'orthogonal', arrow = 'block', dashed = false, thickness = 1, color = '#666666', startArrow = 'none', label } = {}) {
  const base = EDGE_STYLES[variant] ?? EDGE_STYLES.orthogonal
  let style = base
  style += ARROWS[arrow] ?? ARROWS.block
  if (startArrow !== 'none') style += `startArrow=${startArrow};startFill=${startArrow === 'open' ? 0 : 1};`
  style += `strokeColor=${color};strokeWidth=${fmt(thickness)};`
  if (dashed) style += 'dashed=1;'
  if (label !== undefined && label !== '') style += 'labelBackgroundColor=#ffffff;'
  return style
}

export function generateId(prefix) {
  const random = Math.random().toString(36).slice(2, 8)
  const time = Date.now().toString(36).slice(-3)
  return `${prefix}${time}${random}`
}

/** Build a vertex cell. */
export function makeVertex({ id, label = '', style, x = 0, y = 0, width, height, parent = '1' }) {
  return {
    id: id ?? generateId('n'),
    label,
    style,
    parent,
    vertex: true,
    edge: false,
    source: undefined,
    target: undefined,
    geometry: { x: num(x) ?? 0, y: num(y) ?? 0, width: width ?? 120, height: height ?? 60 },
    extra: {},
  }
}

/** Build an edge cell between two existing cell ids. */
export function makeEdge({ id, source, target, label = '', style, parent = '1', points }) {
  return {
    id: id ?? generateId('e'),
    label,
    style,
    parent,
    vertex: false,
    edge: true,
    source,
    target,
    geometry: { relative: true, points: Array.isArray(points) && points.length > 0 ? points : undefined },
    extra: {},
  }
}

/** Build a text cell used for titles, captions, and legends. */
export function makeText({ id, text = '', x = 0, y = 0, width = 320, height = 30, fontSize, bold = false, align = 'left', parent = '1' }) {
  return makeVertex({
    id: id ?? generateId('t'),
    label: text,
    style: vertexStyle({ shape: 'text', bold, fontSize, align }),
    x,
    y,
    width,
    height,
    parent,
  })
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const CELL_ATTRS = new Set(['id', 'value', 'style', 'parent', 'vertex', 'edge', 'source', 'target', 'connectable', 'collapsed', 'visible', 'link', 'tooltip'])

function parseGeometry(node) {
  if (node === undefined) return null
  const geometry = {
    x: num(node.attrs.x),
    y: num(node.attrs.y),
    width: num(node.attrs.width),
    height: num(node.attrs.height),
    relative: node.attrs.relative === '1',
  }
  const pointsArray = childrenOf(node, 'Array').find((child) => child.attrs.as === 'points')
  if (pointsArray !== undefined) {
    geometry.points = childrenOf(pointsArray, 'mxPoint').map((point) => ({ x: num(point.attrs.x) ?? 0, y: num(point.attrs.y) ?? 0 }))
  }
  const offset = childrenOf(node, 'mxPoint').find((child) => child.attrs.as === 'offset')
  if (offset !== undefined) geometry.offset = { x: num(offset.attrs.x) ?? 0, y: num(offset.attrs.y) ?? 0 }
  return geometry
}

function parseCell(node) {
  const attrs = node.attrs
  const cell = {
    id: attrs.id ?? '',
    label: attrs.value ?? '',
    style: attrs.style ?? '',
    parent: attrs.parent ?? '',
    vertex: attrs.vertex === '1',
    edge: attrs.edge === '1',
    source: attrs.source,
    target: attrs.target,
    geometry: parseGeometry(childOf(node, 'mxGeometry')),
    extra: {},
  }
  for (const [key, value] of Object.entries(attrs)) {
    if (CELL_ATTRS.has(key)) continue
    cell.extra[key] = value
  }
  return cell
}

function cellsFromModel(modelNode) {
  const root = childOf(modelNode, 'root')
  if (root === undefined) return []
  const cells = []
  for (const child of root.children) {
    if (child.name === 'mxCell') {
      cells.push(parseCell(child))
      continue
    }
    // draw.io wraps cells that carry custom properties in <object>/<UserObject>.
    if (child.name === 'object' || child.name === 'UserObject') {
      const inner = childOf(child, 'mxCell')
      const cell = inner !== undefined ? parseCell(inner) : { id: '', label: '', style: '', parent: '', vertex: false, edge: false, source: undefined, target: undefined, geometry: null, extra: {} }
      if (child.attrs.id !== undefined) cell.id = child.attrs.id
      if (child.attrs.label !== undefined) cell.label = child.attrs.label
      for (const key of Object.keys(child.attrs)) {
        if (key === 'id' || key === 'label') continue
        cell.extra[`object.${key}`] = child.attrs[key]
      }
      cells.push(cell)
    }
  }
  return cells
}

const DIAGRAM_RE = /<diagram\b([^>]*?)(?:\/>|>([\s\S]*?)<\/diagram>)/g

/**
 * Parse a .drawio document into pages of cells. Compressed pages are inflated,
 * so a file saved by the desktop app round-trips through the editor tools.
 */
export function parseDrawio(text, displayPath = 'the file') {
  const content = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (content === '') throw new Error(`${displayPath} is empty`)
  if (content.startsWith('<mxGraphModel')) {
    const document = parseXml(content)
    const model = childOf(document, 'mxGraphModel') ?? document.children.find((child) => child.name === 'mxGraphModel')
    return { pages: [{ id: 'page-1', name: 'Page-1', cells: cellsFromModel(model) }], compressed: false, detached: true }
  }
  if (!content.startsWith('<mxfile')) {
    throw new Error(`${displayPath} is not a draw.io document: expected an <mxfile> or <mxGraphModel> root, found ${JSON.stringify(content.slice(0, 40))}`)
  }
  const pages = []
  let compressed = false
  DIAGRAM_RE.lastIndex = 0
  let match
  while ((match = DIAGRAM_RE.exec(content)) !== null) {
    const attrs = parseAttributesFromTag(match[1])
    const body = (match[2] ?? '').trim()
    const page = { id: attrs.id ?? generateId('page'), name: attrs.name ?? `Page-${pages.length + 1}`, cells: [] }
    if (body === '') {
      pages.push(page)
      continue
    }
    const modelStart = body.indexOf('<mxGraphModel')
    if (modelStart !== -1) {
      const document = parseXml(body.slice(modelStart))
      const model = childOf(document, 'mxGraphModel') ?? document.children.find((child) => child.name === 'mxGraphModel')
      page.cells = cellsFromModel(model)
    } else {
      compressed = true
      const decoded = decodeDiagramPayload(body)
      if (decoded.error !== undefined) {
        throw new Error(`cannot read page "${page.name}" in ${displayPath}: ${decoded.error}`)
      }
      const inner = decoded.xml.trim()
      if (inner === '') {
        pages.push(page)
        continue
      }
      const document = parseXml(inner)
      const model = childOf(document, 'mxGraphModel') ?? document.children.find((child) => child.name === 'mxGraphModel')
      page.cells = cellsFromModel(model)
    }
    pages.push(page)
  }
  if (pages.length === 0) throw new Error(`${displayPath} has no <diagram> pages`)
  return { pages, compressed, detached: false }
}

function parseAttributesFromTag(source) {
  const attrs = {}
  const re = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match
  while ((match = re.exec(source)) !== null) {
    attrs[match[1]] = decodeEntities(match[2] !== undefined ? match[2] : match[3])
  }
  return attrs
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function geometryXml(cell) {
  const geometry = cell.geometry
  if (geometry === null || geometry === undefined) return ''
  if (cell.edge) {
    const parts = ['<mxGeometry relative="1" as="geometry">']
    if (Array.isArray(geometry.points) && geometry.points.length > 0) {
      parts.push('<Array as="points">')
      for (const point of geometry.points) parts.push(`<mxPoint x="${fmt(point.x)}" y="${fmt(point.y)}"/>`)
      parts.push('</Array>')
    }
    if (geometry.offset !== undefined) parts.push(`<mxPoint x="${fmt(geometry.offset.x)}" y="${fmt(geometry.offset.y)}" as="offset"/>`)
    parts.push('</mxGeometry>')
    return parts.join('')
  }
  const attrs = []
  if (geometry.x !== undefined) attrs.push(`x="${fmt(geometry.x)}"`)
  if (geometry.y !== undefined) attrs.push(`y="${fmt(geometry.y)}"`)
  if (geometry.width !== undefined) attrs.push(`width="${fmt(geometry.width)}"`)
  if (geometry.height !== undefined) attrs.push(`height="${fmt(geometry.height)}"`)
  return `<mxGeometry ${attrs.join(' ')} as="geometry"/>`
}

export function cellXml(cell) {
  const attrs = [`id="${escapeAttribute(cell.id)}"`]
  if (cell.label !== undefined && cell.label !== '') attrs.push(`value="${escapeAttribute(cell.label)}"`)
  if (cell.style !== undefined && cell.style !== '') attrs.push(`style="${escapeAttribute(cell.style)}"`)
  // The root cell has no parent; every other cell, including the default layer, does.
  if (cell.id !== '0') attrs.push(`parent="${escapeAttribute(cell.parent || '0')}"`)
  if (cell.vertex) attrs.push('vertex="1"')
  if (cell.edge) attrs.push('edge="1"')
  if (cell.edge && cell.source !== undefined) attrs.push(`source="${escapeAttribute(cell.source)}"`)
  if (cell.edge && cell.target !== undefined) attrs.push(`target="${escapeAttribute(cell.target)}"`)
  for (const [key, value] of Object.entries(cell.extra ?? {})) {
    if (key.startsWith('object.')) continue
    if (value === undefined || value === null || value === '') continue
    attrs.push(`${key}="${escapeAttribute(value)}"`)
  }
  const geometry = geometryXml(cell)
  return `<mxCell ${attrs.join(' ')}>${geometry}</mxCell>`
}

export function pageXml(page) {
  const cells = page.cells.length > 0 ? page.cells : [
    { id: '0', label: '', style: '', parent: '', vertex: false, edge: false, geometry: null, extra: {} },
    { id: '1', label: '', style: '', parent: '0', vertex: false, edge: false, geometry: null, extra: {} },
  ]
  const body = cells.map(cellXml).join('')
  return `<diagram id="${escapeAttribute(page.id)}" name="${escapeAttribute(page.name)}"><mxGraphModel dx="1600" dy="1000" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" math="0" shadow="0"><root>${body}</root></mxGraphModel></diagram>`
}

export function serializeDrawio(pages) {
  const list = pages.map(pageXml).join('\n  ')
  return `<mxfile host="app.diagrams.net" agent="drawio-autopilot" version="24.7.17" type="device">\n  ${list}\n</mxfile>\n`
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export function pageRootCells(page) {
  return page.cells.filter((cell) => cell.id === '0' || cell.id === '1')
}

/** Split a parsed page into drawable vertices and edges. */
export function pageContent(page) {
  const nodes = page.cells.filter((cell) => cell.vertex && cell.id !== '0' && cell.id !== '1')
  const edges = page.cells.filter((cell) => cell.edge)
  return { nodes, edges }
}

/** Compute the union bounding box of the vertices that have geometry. */
export function pageBounds(nodes) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    const geometry = node.geometry
    if (geometry === null || geometry?.x === undefined || geometry?.y === undefined) continue
    minX = Math.min(minX, geometry.x)
    minY = Math.min(minY, geometry.y)
    maxX = Math.max(maxX, geometry.x + (geometry.width ?? 0))
    maxY = Math.max(maxY, geometry.y + (geometry.height ?? 0))
  }
  if (!Number.isFinite(minX)) return undefined
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/**
 * Structural checks a human reviewer would make before trusting a diagram:
 * unique ids, edges that point at real cells, vertices with geometry, and
 * vertices that sit on top of each other.
 */
export function analyzePage(page) {
  const warnings = []
  const ids = new Map()
  for (const cell of page.cells) {
    if (cell.id === '') {
      warnings.push('a cell has no id')
      continue
    }
    if (ids.has(cell.id)) warnings.push(`duplicate cell id "${cell.id}"`)
    ids.set(cell.id, cell)
  }
  const { nodes, edges } = pageContent(page)
  for (const edge of edges) {
    if (edge.source === undefined || !ids.has(edge.source)) warnings.push(`edge "${edge.id}" starts at a missing cell ${JSON.stringify(edge.source ?? null)}`)
    if (edge.target === undefined || !ids.has(edge.target)) warnings.push(`edge "${edge.id}" ends at a missing cell ${JSON.stringify(edge.target ?? null)}`)
  }
  for (const node of nodes) {
    if (node.geometry === null || node.geometry?.x === undefined || node.geometry?.y === undefined) {
      warnings.push(`node "${node.id}" (${JSON.stringify(node.label)}) has no position`)
    }
  }
  const positioned = nodes.filter((node) => node.geometry?.x !== undefined && node.geometry?.y !== undefined)
  const parents = new Set(page.cells.map((cell) => cell.parent))
  const overlapCandidates = positioned.filter((node) => {
    const style = String(node.style ?? '')
    if (shapeOfStyle(style) === 'text') return false
    if (/fillColor=none/.test(style)) return false
    return !parents.has(node.id)
  })
  if (overlapCandidates.length <= 300) {
    let overlaps = 0
    for (let i = 0; i < overlapCandidates.length && overlaps < 5; i += 1) {
      for (let j = i + 1; j < overlapCandidates.length && overlaps < 5; j += 1) {
        const a = overlapCandidates[i]
        const b = overlapCandidates[j]
        const ax2 = a.geometry.x + (a.geometry.width ?? 0)
        const ay2 = a.geometry.y + (a.geometry.height ?? 0)
        const bx2 = b.geometry.x + (b.geometry.width ?? 0)
        const by2 = b.geometry.y + (b.geometry.height ?? 0)
        const overlapX = Math.min(ax2, bx2) - Math.max(a.geometry.x, b.geometry.x)
        const overlapY = Math.min(ay2, by2) - Math.max(a.geometry.y, b.geometry.y)
        if (overlapX > 2 && overlapY > 2) {
          overlaps += 1
          warnings.push(`nodes "${a.id}" and "${b.id}" overlap`)
        }
      }
    }
  }
  return { nodes, edges, bounds: pageBounds(nodes), warnings, layers: page.cells.filter((cell) => !cell.vertex && !cell.edge && cell.parent === '0' && cell.id !== '0' && cell.id !== '1') }
}
