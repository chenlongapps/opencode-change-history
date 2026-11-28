import { posix, win32 } from "node:path"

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
  const windowsRoot = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/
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
  const root = filePath(directory).replace(/\/$/, "")
  return path.startsWith(root + "/") ? path.slice(root.length + 1) : path
}
