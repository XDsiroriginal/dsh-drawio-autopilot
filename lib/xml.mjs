/**
 * Minimal, dependency-free XML reader/writer for draw.io documents.
 * draw.io writes well-formed, machine-generated XML with quoted attributes and
 * escaped entities, so a tag scanner is enough: we keep attribute order, the
 * element tree we care about, and every attribute we do not understand.
 */
import { inflateRawSync, inflateSync } from 'node:zlib'

const TAG_SOURCE = String.raw`<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>`
const ATTR_SOURCE = String.raw`([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')`

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}

/** Decode the XML entities draw.io actually emits, leaving unknown ones intact. */
export function decodeEntities(text) {
  if (typeof text !== 'string' || text.indexOf('&') === -1) return text
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body.charCodeAt(0) === 35) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    const known = NAMED_ENTITIES[body.toLowerCase()]
    return known === undefined ? whole : known
  })
}

/** Escape a value for a double-quoted XML attribute. */
export function escapeAttribute(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;')
}

/** Parse one tag's attribute source into a plain object with decoded values. */
export function parseAttributes(source) {
  const attrs = {}
  if (!source) return attrs
  const re = new RegExp(ATTR_SOURCE, 'g')
  let match
  while ((match = re.exec(source)) !== null) {
    const value = match[2] !== undefined ? match[2] : match[3]
    attrs[match[1]] = decodeEntities(value)
  }
  return attrs
}

/**
 * Parse XML into a tree of `{ name, attrs, children }` nodes.
 * Comments, processing instructions, and doctypes are skipped; text is not kept.
 */
export function parseXml(text) {
  const document = { name: '#document', attrs: {}, children: [] }
  const stack = [document]
  const re = new RegExp(TAG_SOURCE, 'g')
  let match
  while ((match = re.exec(text)) !== null) {
    const closing = match[1] === '/'
    const name = match[2]
    if (closing) {
      if (stack.length > 1 && stack[stack.length - 1].name === name) stack.pop()
      continue
    }
    const node = { name, attrs: parseAttributes(match[3]), children: [] }
    stack[stack.length - 1].children.push(node)
    if (match[4] !== '/') stack.push(node)
  }
  return document
}

/** First direct child with this element name, or undefined. */
export function childOf(node, name) {
  return node?.children.find((child) => child.name === name)
}

/** All direct children with this element name. */
export function childrenOf(node, name) {
  return node?.children.filter((child) => child.name === name) ?? []
}

/** Depth-first search for the first descendant with this element name. */
export function findDescendant(node, name) {
  if (!node) return undefined
  for (const child of node.children) {
    if (child.name === name) return child
    const found = findDescendant(child, name)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Decode one draw.io compressed page payload: base64 -> raw deflate ->
 * URI-encoded XML. Returns an object with either `xml` or `error`.
 */
export function decodeDiagramPayload(payload) {
  const compact = payload.replace(/\s+/g, '')
  if (compact.length === 0) return { xml: '' }
  let binary
  try {
    binary = Buffer.from(compact, 'base64')
  } catch {
    return { error: 'the page payload is not valid base64' }
  }
  for (const inflate of [inflateRawSync, inflateSync]) {
    try {
      const decoded = inflate(binary).toString('utf8')
      let xml = decoded
      if (xml.trim().startsWith('%3C') || xml.trim().startsWith('%3c')) xml = decodeURIComponent(xml)
      return { xml }
    } catch {
      // try the next inflation variant
    }
  }
  return { error: 'the page payload is not deflate-compressed XML' }
}
