/**
 * Geometry for edge routing: decide when draw.io's natural L-shaped route
 * would run through another shape, and pick a side corridor that clears it.
 * Shared by page creation and by edits that add an edge later.
 */

function boxCenter(box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

function segmentHitsBox(a, b, box, padding = 10) {
  const minX = box.x - padding
  const maxX = box.x + box.width + padding
  const minY = box.y - padding
  const maxY = box.y + box.height + padding
  for (let step = 0; step <= 40; step += 1) {
    const t = step / 40
    const x = a.x + (b.x - a.x) * t
    const y = a.y + (b.y - a.y) * t
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) return true
  }
  return false
}

function polylineHitsBox(points, box) {
  for (let index = 0; index < points.length - 1; index += 1) {
    if (segmentHitsBox(points[index], points[index + 1], box)) return true
  }
  return false
}

function verticalCrossings(x, y1, y2, obstacles) {
  const low = Math.min(y1, y2)
  const high = Math.max(y1, y2)
  let hits = 0
  for (const box of obstacles) {
    if (x <= box.x || x >= box.x + box.width) continue
    if (box.y + box.height < low || box.y > high) continue
    hits += 1
  }
  return hits
}

function horizontalCrossings(y, x1, x2, obstacles) {
  const low = Math.min(x1, x2)
  const high = Math.max(x1, x2)
  let hits = 0
  for (const box of obstacles) {
    if (y <= box.y || y >= box.y + box.height) continue
    if (box.x + box.width < low || box.x > high) continue
    hits += 1
  }
  return hits
}

/**
 * Waypoints that keep an edge out of the other shapes, or `undefined` when the
 * natural route is already clear.
 * @param {{x:number,y:number,width:number,height:number}} from source box
 * @param {{x:number,y:number,width:number,height:number}} to target box
 * @param {Array<{x:number,y:number,width:number,height:number}>} obstacles other shapes
 */
export function routePoints(from, to, obstacles, options = {}) {
  if (!Array.isArray(obstacles) || obstacles.length === 0) return undefined
  const gapX = Number.isFinite(options.gapX) ? options.gapX : 90
  const gapY = Number.isFinite(options.gapY) ? options.gapY : 70
  const a = boxCenter(from)
  const b = boxCenter(to)
  const candidates = [
    [a, { x: a.x, y: b.y }, b],
    [a, { x: b.x, y: a.y }, b],
  ]
  // Without `force` (an edit, where layer ranks are unknown), take over only
  // when every natural L-shaped route is blocked. With `force` (an edge that
  // skips layers), route it even if one variant happens to be clear, because
  // draw.io may still choose the blocked one.
  if (options.force !== true) {
    if (!candidates.every((path) => obstacles.some((box) => polylineHitsBox(path, box)))) return undefined
  }

  const downward = b.y >= a.y
  const verticalFlow = Math.abs(b.y - a.y) >= Math.abs(b.x - a.x)
  if (verticalFlow) {
    const y1 = downward ? from.y + from.height + gapY * 0.4 : from.y - gapY * 0.4
    const y2 = downward ? to.y - gapY * 0.4 : to.y + to.height + gapY * 0.4
    const left = Math.max(20, Math.min(...obstacles.map((box) => box.x)) - 50)
    const right = Math.max(...obstacles.map((box) => box.x + box.width)) + 50
    const score = (corridor) => Math.abs(a.x - corridor) + Math.abs(b.x - corridor) + 600 * verticalCrossings(corridor, y1, y2, obstacles)
    const useLeft = score(left) <= score(right)
    const corridor = useLeft ? left : right
    return { side: useLeft ? 'left' : 'right', corridor, points: [{ x: corridor, y: y1 }, { x: corridor, y: y2 }] }
  }

  const rightward = b.x >= a.x
  const x1 = rightward ? from.x + from.width + gapX * 0.4 : from.x - gapX * 0.4
  const x2 = rightward ? to.x - gapX * 0.4 : to.x + to.width + gapX * 0.4
  const top = Math.min(...obstacles.map((box) => box.y)) - 50
  const bottom = Math.max(...obstacles.map((box) => box.y + box.height)) + 50
  const score = (corridor) => Math.abs(a.y - corridor) + Math.abs(b.y - corridor) + 600 * horizontalCrossings(corridor, x1, x2, obstacles)
  const useTop = score(top) <= score(bottom)
  const corridor = useTop ? top : bottom
  return { side: useTop ? 'top' : 'bottom', corridor, points: [{ x: x1, y: corridor }, { x: x2, y: corridor }] }
}
