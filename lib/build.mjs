/**
 * Turn a compact diagram spec (nodes, edges, title) into a draw.io page:
 * chooses shapes and palette, lays the graph out, and adds a title and an
 * optional legend so the result reads like something a person drew.
 */
import { computeLayout } from './layout.mjs'
import { routePoints } from './route.mjs'
import {
  ROLES,
  edgeStyle,
  makeEdge,
  makeText,
  makeVertex,
  normalizeRole,
  normalizeShape,
  roleOfStyle,
  shapeOfStyle,
  sizeFor,
  vertexStyle,
} from './drawio.mjs'

const MAX_NODES = 400

function asText(value, fallback = '') {
  return typeof value === 'string' ? value : value === undefined || value === null ? fallback : String(value)
}

function upperFirst(text) {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1)
}

function labelOf(value) {
  return asText(value).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
}

function roleOrDefault(role, shape) {
  if (role !== undefined && role !== null && asText(role).trim() !== '') return normalizeRole(role)
  const kind = normalizeShape(shape)
  if (kind === 'start') return 'success'
  if (kind === 'decision') return 'warning'
  if (kind === 'database') return 'accent'
  if (kind === 'note') return 'neutral'
  return 'primary'
}

function gapOf(value, fallback) {
  const number = typeof value === 'number' ? value : Number.parseFloat(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(400, Math.max(10, Math.round(number)))
}

/**
 * Build one page from a spec.
 * @param {object} spec nodes, edges, title, subtitle, texts, layout and layout options
 */
export function buildPage(spec) {
  const pageName = asText(spec.page, '').trim() || 'Page-1'
  const nodesSpec = Array.isArray(spec.nodes) ? spec.nodes : []
  const edgesSpec = Array.isArray(spec.edges) ? spec.edges : []
  if (nodesSpec.length === 0) throw new Error('nodes must contain at least one node; a diagram needs shapes')
  if (nodesSpec.length > MAX_NODES) throw new Error(`nodes has ${nodesSpec.length} entries; keep one page under ${MAX_NODES} nodes and split the rest into another page`)
  if (spec.edges !== undefined && !Array.isArray(spec.edges)) throw new Error('edges must be an array of {from, to} objects')

  const nodes = []
  const usedIds = new Set(['0', '1'])
  for (let index = 0; index < nodesSpec.length; index += 1) {
    const raw = nodesSpec[index]
    if (raw === null || typeof raw !== 'object') throw new Error(`nodes[${index}] must be an object`)
    const label = asText(raw.label ?? raw.text ?? raw.title, '')
    if (label.trim() === '' && normalizeShape(raw.shape) !== 'text') {
      throw new Error(`nodes[${index}] needs a label; write what the shape says`)
    }
    const shape = normalizeShape(raw.shape)
    const role = roleOrDefault(raw.role, raw.shape)
    const size = sizeFor(shape, raw.width ?? raw.w, raw.height ?? raw.h)
    let id = raw.id === undefined ? `n${index + 1}` : asText(raw.id).trim()
    if (id === '') id = `n${index + 1}`
    if (usedIds.has(id)) throw new Error(`nodes[${index}] reuses the id "${id}"; every node needs a unique id`)
    usedIds.add(id)
    nodes.push({
      id,
      label: labelOf(label),
      shape,
      role,
      style: vertexStyle({
        shape,
        role,
        fill: raw.fill,
        stroke: raw.stroke,
        bold: raw.bold === true,
        fontSize: raw.fontSize ?? raw.font_size,
        dashed: raw.dashed === true,
        align: raw.align,
      }),
      width: size.width,
      height: size.height,
      x: raw.x,
      y: raw.y,
      textCell: shape === 'text',
    })
  }

  const idSet = new Set(nodes.map((node) => node.id))
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const edges = []
  for (let index = 0; index < edgesSpec.length; index += 1) {
    const raw = edgesSpec[index]
    if (raw === null || typeof raw !== 'object') throw new Error(`edges[${index}] must be an object`)
    const from = asText(raw.from ?? raw.source ?? raw.from_node, '').trim()
    const to = asText(raw.to ?? raw.target ?? raw.to_node, '').trim()
    if (from === '' || to === '') throw new Error(`edges[${index}] needs both from and to node ids`)
    for (const [side, id] of [['from', from], ['to', to]]) {
      if (!idSet.has(id)) {
        const known = nodes.map((node) => node.id).join(', ')
        throw new Error(`edges[${index}] ${side} "${id}" does not match a node id; known ids: ${known}`)
      }
    }
    const label = labelOf(raw.label ?? '')
    edges.push({
      id: raw.id === undefined ? `e${index + 1}` : asText(raw.id),
      source: from,
      target: to,
      label,
      style: edgeStyle({
        variant: raw.style ?? raw.variant,
        arrow: raw.arrow,
        dashed: raw.dashed === true,
        thickness: raw.thickness ?? raw.width,
        color: raw.color,
        startArrow: raw.startArrow,
        label,
      }),
    })
  }

  const direction = asText(spec.layout, 'tb').trim().toLowerCase()
  const layout = ['tb', 'lr', 'grid', 'manual'].includes(direction) ? direction : 'tb'
  const gapX = gapOf(spec.gap_x ?? spec.gapX, 90)
  const gapY = gapOf(spec.gap_y ?? spec.gapY, 70)
  const { positions, ranks, layerBounds, bounds } = computeLayout(nodes, edges, {
    direction: layout,
    gapX,
    gapY,
    columns: spec.columns,
  })

  // Keep every edge out of the other shapes with waypoints.
  {
    const boxes = new Map(nodes.map((node) => {
      const point = positions.get(node.id) ?? { x: 40, y: 40 }
      return [node.id, { x: point.x, y: point.y, width: node.width, height: node.height }]
    }))
    const counters = new Map()
    for (const edge of edges) {
      const from = boxes.get(edge.source)
      const to = boxes.get(edge.target)
      if (from === undefined || to === undefined) continue
      const obstacles = nodes
        .filter((node) => node.id !== edge.source && node.id !== edge.target)
        .map((node) => boxes.get(node.id))
        .filter((box) => box !== undefined)
      const sourceRank = ranks.get(edge.source)
      const targetRank = ranks.get(edge.target)
      const force = sourceRank !== undefined && targetRank !== undefined && targetRank - sourceRank >= 2
      const routed = routePoints(from, to, obstacles, { gapX, gapY, force })
      if (routed === undefined) continue
      const key = `${routed.side}:${Math.round(routed.corridor)}`
      const stack = counters.get(key) ?? 0
      counters.set(key, stack + 1)
      const offset = stack * 26
      edge.points = routed.points.map((point) => ({
        x: point.x + (routed.side === 'left' ? -offset : routed.side === 'right' ? offset : 0),
        y: point.y + (routed.side === 'top' ? -offset : routed.side === 'bottom' ? offset : 0),
      }))
    }
  }

  const title = asText(spec.title, '').trim()
  const subtitle = asText(spec.subtitle, '').trim()
  const headerHeight = title === '' ? 0 : subtitle === '' ? 96 : 136
  const shift = headerHeight

  const cells = [
    { id: '0', label: '', style: '', parent: '', vertex: false, edge: false, geometry: null, extra: {} },
    { id: '1', label: '', style: '', parent: '0', vertex: false, edge: false, geometry: null, extra: {} },
  ]

  for (const node of nodes) {
    const point = positions.get(node.id) ?? { x: 40, y: 40 + shift }
    const cell = makeVertex({
      id: node.id,
      label: node.label,
      style: node.style,
      x: point.x,
      y: point.y + shift,
      width: node.width,
      height: node.height,
    })
    cells.push(cell)
  }

  for (const edge of edges) {
    const points = Array.isArray(edge.points) ? edge.points.map((point) => ({ x: point.x, y: point.y + shift })) : undefined
    cells.push(makeEdge({ id: edge.id, source: edge.source, target: edge.target, label: edge.label, style: edge.style, points }))
  }

  if (title !== '') {
    cells.push(makeText({
      id: 'title',
      text: `<b>${asText(title)}</b>`,
      x: 40,
      y: 24,
      width: Math.max(360, Math.min(1200, bounds.width + 120)),
      height: 40,
      fontSize: 24,
      bold: true,
    }))
    if (subtitle !== '') {
      cells.push(makeText({
        id: 'subtitle',
        text: asText(subtitle),
        x: 40,
        y: 72,
        width: Math.max(360, Math.min(1200, bounds.width + 120)),
        height: 28,
        fontSize: 14,
      }))
    }
  }

  if (Array.isArray(spec.texts)) {
    spec.texts.forEach((raw, index) => {
      if (raw === null || typeof raw !== 'object') throw new Error(`texts[${index}] must be an object`)
      const text = asText(raw.text ?? raw.label, '')
      if (text.trim() === '') return
      cells.push(makeText({
        id: raw.id === undefined ? `text${index + 1}` : asText(raw.id),
        text: labelOf(text),
        x: Number.isFinite(raw.x) ? raw.x : 40 + bounds.width + 70,
        y: Number.isFinite(raw.y) ? raw.y + shift : 40 + shift,
        width: Number.isFinite(raw.width ?? raw.w) ? (raw.width ?? raw.w) : 260,
        height: Number.isFinite(raw.height ?? raw.h) ? (raw.height ?? raw.h) : 30,
        fontSize: raw.size ?? raw.fontSize ?? 13,
        bold: raw.bold === true,
        align: raw.align ?? 'left',
      }))
    })
  }

  const legendRoles = []
  if (spec.legend === true) {
    for (const node of nodes) {
      if (node.textCell) continue
      const role = roleOfStyle(node.style) ?? node.role
      if (!legendRoles.includes(role)) legendRoles.push(role)
    }
  }
  if (legendRoles.length >= 2) {
    const legendX = 40 + bounds.width + 70
    const legendY = 40 + shift
    const legendWidth = 190
    cells.push(makeVertex({
      id: 'legend-frame',
      label: '',
      style: 'rounded=0;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#b3b3b3;dashed=1;',
      x: legendX - 16,
      y: legendY - 14,
      width: legendWidth,
      height: 34 + legendRoles.length * 26,
    }))
    cells.push(makeText({ id: 'legend-title', text: '<b>Legend</b>', x: legendX, y: legendY - 8, width: 140, height: 22, fontSize: 14, bold: true }))
    legendRoles.forEach((role, index) => {
      const palette = ROLES[role] ?? ROLES.primary
      const y = legendY + 24 + index * 26
      cells.push(makeVertex({
        id: `legend-swatch-${role}`,
        label: '',
        style: `rounded=0;whiteSpace=wrap;html=1;fillColor=${palette.fill};strokeColor=${palette.stroke};`,
        x: legendX,
        y,
        width: 26,
        height: 18,
      }))
      cells.push(makeText({
        id: `legend-label-${role}`,
        text: upperFirst(role),
        x: legendX + 34,
        y,
        width: 130,
        height: 18,
        fontSize: 12,
        align: 'left',
      }))
    })
  }

  return {
    page: { id: spec.page_id ?? 'page-1', name: pageName, cells },
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      layout,
      roles: [...new Set(nodes.filter((node) => !node.textCell).map((node) => node.role))],
      bounds: { ...bounds, height: bounds.height + shift },
      title: title === '' ? undefined : asText(title),
    },
  }
}

/** Re-describe a cell the way the tools report it back. */
export function describeCell(cell) {
  if (cell.edge) return { id: cell.id, kind: 'edge', from: cell.source, to: cell.target, label: cell.label || undefined }
  return {
    id: cell.id,
    kind: shapeOfStyle(cell.style),
    label: cell.label || undefined,
    role: roleOfStyle(cell.style),
    x: cell.geometry?.x,
    y: cell.geometry?.y,
    width: cell.geometry?.width,
    height: cell.geometry?.height,
  }
}
