/**
 * Deterministic graph layout for diagrams: layered (top-to-bottom or
 * left-to-right) with barycenter ordering, a uniform grid, or the explicit
 * coordinates the caller supplied. Cycles are handled by ignoring the edges
 * that close them while ranking, so a feedback arrow never explodes the page.
 */

function clampGap(value, fallback) {
  const number = typeof value === 'number' ? value : Number.parseFloat(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(400, Math.max(10, Math.round(number)))
}

/** Longest-path ranking over the acyclic part of the graph. */
function rankNodes(list, outgoing) {
  const state = new Map()
  const postorder = []
  const visit = (id) => {
    if (state.has(id)) return
    state.set(id, 'open')
    for (const next of outgoing.get(id) ?? []) {
      if (state.get(next) === 'open') continue
      visit(next)
    }
    state.set(id, 'done')
    postorder.push(id)
  }
  for (const node of list) visit(node.id)
  const topo = postorder.slice().reverse()
  const topoIndex = new Map(topo.map((id, index) => [id, index]))
  const rank = new Map(list.map((node) => [node.id, 0]))
  for (const id of topo) {
    for (const next of outgoing.get(id) ?? []) {
      if ((topoIndex.get(next) ?? -1) <= (topoIndex.get(id) ?? -1)) continue
      rank.set(next, Math.max(rank.get(next), rank.get(id) + 1))
    }
  }
  return { rank, topoIndex }
}

/**
 * Assign positions to nodes.
 * @param {Array<{id: string, width: number, height: number, x?: number, y?: number}>} nodes
 * @param {Array<{source: string, target: string}>} edges
 */
export function computeLayout(nodes, edges, options = {}) {
  const direction = options.direction === 'lr' ? 'lr' : options.direction === 'grid' ? 'grid' : options.direction === 'manual' ? 'manual' : 'tb'
  const gapX = clampGap(options.gapX, 90)
  const gapY = clampGap(options.gapY, 70)
  const margin = 40
  const list = nodes.map((node) => ({
    id: node.id,
    width: Number.isFinite(node.width) ? node.width : 160,
    height: Number.isFinite(node.height) ? node.height : 70,
    x: node.x,
    y: node.y,
  }))
  const byId = new Map(list.map((node) => [node.id, node]))
  const positions = new Map()

  if (direction === 'manual') {
    let maxX = margin
    let maxY = margin
    for (const node of list) {
      const x = Number.isFinite(node.x) ? node.x : margin
      const y = Number.isFinite(node.y) ? node.y : margin
      positions.set(node.id, { x, y })
      maxX = Math.max(maxX, x + node.width)
      maxY = Math.max(maxY, y + node.height)
    }
    return { positions, bounds: { x: margin, y: margin, width: maxX - margin, height: maxY - margin } }
  }

  if (direction === 'grid') {
    const columns = Math.min(list.length || 1, Math.max(1, Math.round(Number(options.columns) || Math.ceil(Math.sqrt(list.length || 1)))))
    const cellWidth = list.reduce((max, node) => Math.max(max, node.width), 0) + gapX
    const cellHeight = list.reduce((max, node) => Math.max(max, node.height), 0) + gapY
    list.forEach((node, index) => {
      const column = index % columns
      const row = Math.floor(index / columns)
      positions.set(node.id, {
        x: margin + column * cellWidth + (cellWidth - gapX - node.width) / 2,
        y: margin + row * cellHeight,
      })
    })
    return {
      positions,
      bounds: { x: margin, y: margin, width: columns * cellWidth - gapX, height: Math.ceil(list.length / columns) * cellHeight - gapY },
    }
  }

  const outgoing = new Map(list.map((node) => [node.id, []]))
  const incoming = new Map(list.map((node) => [node.id, []]))
  for (const edge of edges) {
    if (edge.source === undefined || edge.target === undefined) continue
    if (edge.source === edge.target) continue
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue
    if (!outgoing.get(edge.source).includes(edge.target)) {
      outgoing.get(edge.source).push(edge.target)
      incoming.get(edge.target).push(edge.source)
    }
  }

  const { rank, topoIndex } = rankNodes(list, outgoing)
  const layerCount = list.reduce((max, node) => Math.max(max, rank.get(node.id) ?? 0), 0) + 1
  const layers = Array.from({ length: layerCount }, () => [])
  const ordered = list.slice().sort((a, b) => (topoIndex.get(a.id) ?? 0) - (topoIndex.get(b.id) ?? 0))
  for (const node of ordered) layers[rank.get(node.id) ?? 0].push(node.id)

  // Barycenter ordering: baricenters of the previous layer, then the next one.
  const positionInLayer = () => {
    const position = new Map()
    layers.forEach((layer) => layer.forEach((id, index) => position.set(id, index)))
    return position
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const position = positionInLayer()
    const downward = pass % 2 === 0
    const sequence = downward ? layers : layers.slice().reverse()
    for (const layer of sequence) {
      const barycenter = new Map()
      for (const id of layer) {
        const neighbours = downward ? incoming.get(id) : outgoing.get(id)
        const values = neighbours.map((other) => position.get(other)).filter((value) => value !== undefined)
        barycenter.set(id, values.length === 0 ? position.get(id) : values.reduce((sum, value) => sum + value, 0) / values.length)
      }
      layer.sort((a, b) => (barycenter.get(a) - barycenter.get(b)) || ((position.get(a) ?? 0) - (position.get(b) ?? 0)))
    }
  }

  if (direction === 'lr') {
    let x = margin
    for (const layer of layers) {
      let columnWidth = 0
      let y = margin
      for (const id of layer) {
        const node = byId.get(id)
        positions.set(id, { x, y })
        y += node.height + gapY
        columnWidth = Math.max(columnWidth, node.width)
      }
      x += columnWidth + gapX
    }
    pullTowardPredecessors(layers, positions, byId, incoming, 'y')
    normalize(positions, margin, 'y')
    return {
      positions,
      ranks: rank,
      layerBounds: layerBoundsOf(layers, positions, byId),
      bounds: contentBounds(positions, byId, margin),
    }
  }

  const layerWidths = layers.map((layer) => layer.reduce((sum, id) => sum + byId.get(id).width, 0) + gapX * Math.max(0, layer.length - 1))
  const widest = layerWidths.reduce((max, width) => Math.max(max, width), 0)
  let y = margin
  for (let index = 0; index < layers.length; index += 1) {
    const layer = layers[index]
    let x = margin + (widest - layerWidths[index]) / 2
    let maxHeight = 0
    for (const id of layer) {
      const node = byId.get(id)
      positions.set(id, { x: Math.round(x), y: Math.round(y) })
      x += node.width + gapX
      maxHeight = Math.max(maxHeight, node.height)
    }
    y += maxHeight + gapY
  }
  pullTowardPredecessors(layers, positions, byId, incoming, 'x')
  normalize(positions, margin, 'x')
  return {
    positions,
    ranks: rank,
    layerBounds: layerBoundsOf(layers, positions, byId),
    bounds: contentBounds(positions, byId, margin),
  }
}

/**
 * Shift whole layers toward the mean position of their predecessors so an edge
 * between them stays short instead of running across unrelated shapes.
 */
function pullTowardPredecessors(layers, positions, byId, incoming, axis) {
  const size = (node) => (axis === 'x' ? node.width : node.height)
  for (let pass = 0; pass < 3; pass += 1) {
    for (let index = 1; index < layers.length; index += 1) {
      let total = 0
      let count = 0
      for (const id of layers[index]) {
        const point = positions.get(id)
        const node = byId.get(id)
        if (point === undefined || node === undefined) continue
        const predecessors = (incoming.get(id) ?? []).filter((pred) => positions.get(pred) !== undefined)
        if (predecessors.length === 0) continue
        const center = point[axis] + size(node) / 2
        const wanted = predecessors.reduce((sum, pred) => {
          const predPoint = positions.get(pred)
          return sum + predPoint[axis] + size(byId.get(pred)) / 2
        }, 0) / predecessors.length
        total += wanted - center
        count += 1
      }
      if (count === 0) continue
      const shift = total / count
      if (Math.abs(shift) < 1) continue
      for (const id of layers[index]) {
        const point = positions.get(id)
        if (point !== undefined) point[axis] = point[axis] + shift
      }
    }
  }
}

/** Move the drawing so its smallest coordinate starts at the margin. */
function normalize(positions, margin, axis) {
  let smallest = Infinity
  for (const point of positions.values()) smallest = Math.min(smallest, point[axis])
  if (!Number.isFinite(smallest)) return
  const shift = margin - smallest
  if (Math.abs(shift) < 0.5) return
  for (const point of positions.values()) point[axis] = Math.round(point[axis] + shift)
}

function contentBounds(positions, byId, margin) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [id, point] of positions) {
    const node = byId.get(id)
    if (node === undefined) continue
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x + node.width)
    maxY = Math.max(maxY, point.y + node.height)
  }
  if (!Number.isFinite(minX)) return { x: margin, y: margin, width: 0, height: 0 }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** Bounding box of the shapes on each layer, used to route edges that skip layers. */
function layerBoundsOf(layers, positions, byId) {
  return layers.map((layer) => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const id of layer) {
      const point = positions.get(id)
      const node = byId.get(id)
      if (point === undefined || node === undefined) continue
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x + node.width)
      maxY = Math.max(maxY, point.y + node.height)
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : undefined
  })
}
