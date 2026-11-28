import { posix, win32 } from "node:path"

const windowsRoot = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/

function resource(path: string) {
  const prefix = /^([^/\\:]+):(?=\/(?!\/)|~|[A-Za-z]:[\\/])/.exec(path)?.[0] ?? ""
  if (prefix.length > 2) return { prefix, path: path.slice(prefix.length) }
  return { prefix: "", path }
}

export function filePath(value: string, directory?: string): string {
  const target = resource(value)
  const base = resource(directory ?? "")
  const path = target.path.replaceAll("\\", "/")
  const root = base.path.replaceAll("\\", "/")
  const windows = windowsRoot.test(path) || /^[A-Za-z]:/.test(path) || (!target.prefix && windowsRoot.test(root))

  if (windows) {
    // Don't use resolve(): drive-relative paths otherwise use the UI process's cwd.
    const absolute =
      /^[A-Za-z]:[^/]/.test(path) || /^[A-Za-z]:$/.test(path)
        ? path
        : windowsRoot.test(path)
          ? path
          : path.startsWith("/")
            ? win32.parse(root).root + path.slice(1)
            : win32.join(root, path)
    const normalized = win32.normalize(absolute).replaceAll("\\", "/").replace(/^([a-z]):/, (_, drive) => {
      return `${drive.toUpperCase()}:`
    })
    return (target.prefix || base.prefix) + normalized
  }

  const absolute = path.startsWith("/") || target.prefix ? path : posix.join(root, path)
  return (target.prefix || base.prefix) + posix.normalize(absolute)
}

export function relativeLabel(path: string, directory: string): string {
  const base = resource(filePath(directory))
  const target = resource(path)
  const windows = windowsRoot.test(base.path)
  if (target.prefix !== base.prefix || windowsRoot.test(target.path) !== windows) return path
  const root = base.path.endsWith("/") ? base.path : `${base.path}/`
  const prefix = target.path.slice(0, root.length)
  const inside = windows ? prefix.toLowerCase() === root.toLowerCase() : prefix === root
  return inside ? target.path.slice(root.length) : path
}
