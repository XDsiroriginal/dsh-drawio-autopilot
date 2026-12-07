/**
 * draw.io desktop integration: locate the installed app, run its command-line
 * export, and open files in the desktop editor. The desktop build is an
 * Electron application, so export runs headless and exits on its own.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const WINDOWS_CANDIDATES = () => [
  process.env.DRAWIO_EXECUTABLE,
  'C:\\Program Files\\draw.io\\draw.io.exe',
  'C:\\Program Files (x86)\\draw.io\\draw.io.exe',
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'draw.io', 'draw.io.exe') : undefined,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'draw.io', 'draw.io.exe') : undefined,
  process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, 'draw.io', 'draw.io.exe') : undefined,
]

const MAC_CANDIDATES = () => [
  process.env.DRAWIO_EXECUTABLE,
  '/Applications/draw.io.app/Contents/MacOS/draw.io',
  '/Applications/draw.io.app/Contents/MacOS/drawio',
]

const LINUX_CANDIDATES = () => [
  process.env.DRAWIO_EXECUTABLE,
  '/usr/bin/drawio',
  '/usr/local/bin/drawio',
  '/opt/drawio/drawio',
  '/snap/bin/drawio',
  '/usr/bin/draw.io',
]

/** Candidate executable paths for this platform, in priority order. */
export function candidateExecutables() {
  const list = process.platform === 'win32'
    ? WINDOWS_CANDIDATES()
    : process.platform === 'darwin'
      ? MAC_CANDIDATES()
      : LINUX_CANDIDATES()
  return [...new Set(list.filter((entry) => typeof entry === 'string' && entry.trim() !== ''))]
}

/** The installed draw.io desktop executable, or undefined. */
export function findExecutable(configured) {
  const explicit = typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : undefined
  if (explicit !== undefined && existsSync(explicit)) return explicit
  for (const candidate of candidateExecutables()) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function missingExecutableMessage() {
  return `draw.io desktop was not found. Install it from https://www.drawio.com/ or set DRAWIO_EXECUTABLE to the app path. Looked for: ${candidateExecutables().join(', ')}`
}

/**
 * Stop a process and, on Windows, its child tree: an Electron app leaves
 * helpers behind that keep the single-instance lock and would make the next
 * export wait forever.
 */
function killTree(child) {
  if (child?.pid === undefined) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  } catch {
    // process already gone
  }
}

/**
 * Run a process to completion, capturing bounded output.
 * @returns {Promise<{code: number | null, stdout: string, stderr: string, timedOut: boolean, error?: string}>}
 */
export function runProcess(command, args, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 120_000
  const signal = options.signal
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = () => {
      timedOut = true
      killTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      // Do not wait for a killed Electron app to report a close event.
      setTimeout(() => finish({ code: null, stdout, stderr, timedOut }), 5000)
    }, timeoutMs)
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      finish({ code: null, stdout, stderr, timedOut, error: error instanceof Error ? error.message : String(error) })
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + chunk.toString()).slice(-16_000)
    })
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16_000)
    })
    child.on('error', (error) => finish({ code: null, stdout, stderr, timedOut, error: error.message }))
    child.on('close', (code) => finish({ code, stdout, stderr, timedOut }))
  })
}

/** Build the CLI arguments for one export. */
export function exportArguments({ input, output, format = 'png', scale = 2, border, transparent = false, pageIndex }) {
  const args = ['--export', '--format', String(format), '--output', String(output)]
  if (Number.isFinite(scale) && scale > 0) args.push('--scale', String(scale))
  if (Number.isFinite(border) && border >= 0) args.push('--border', String(border))
  if (transparent) args.push('--transparent')
  if (Number.isInteger(pageIndex) && pageIndex >= 0) args.push('--page-index', String(pageIndex))
  args.push('--no-sandbox')
  args.push(String(input))
  return args
}

/** Export one diagram with the desktop app. */
export async function exportDiagram(options) {
  const { executable, input, output, signal } = options
  const args = exportArguments(options)
  const result = await runProcess(executable, args, { timeoutMs: 180_000, signal })
  return { ...result, args }
}

/** Open a file in the desktop editor without waiting for the window. */
export function openInApp(executable, input) {
  const child = spawn(executable, [String(input)], { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  child.unref()
  return { pid: child.pid ?? null }
}
