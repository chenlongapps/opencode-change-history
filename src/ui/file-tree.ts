import { displayedLines } from "../core/history"
import { relativeLabel } from "../core/paths"
import type { FileHistory } from "../core/types"

export const sortModes = ["Recent", "Path", "Known lines"] as const
export type SortMode = (typeof sortModes)[number]

export function sortFiles(files: readonly FileHistory[], mode: SortMode, directory: string) {
  const pathOrder = (a: FileHistory, b: FileHistory) =>
    relativeLabel(a.path, directory).localeCompare(relativeLabel(b.path, directory))
  if (mode === "Recent") return files.toSorted((a, b) => b.lastModified - a.lastModified || pathOrder(a, b))
  if (mode === "Known lines") {
    // A partial count is a lower bound; files with no known counts have no comparable volume.
    const unknown = (file: FileHistory) =>
      Number(file.unknownAdditions === file.operations && file.unknownDeletions === file.operations)
    const volume = (file: FileHistory) => {
      const { added, removed } = displayedLines(file)
      return added + removed
    }
    return files.toSorted((a, b) => unknown(a) - unknown(b) || volume(b) - volume(a) || pathOrder(a, b))
  }
  return files.toSorted(pathOrder)
}

type Entry = {
  id: string
  name: string
  depth: number
  last: boolean
  parent?: Folder
}
export type Folder = Entry & { kind: "folder"; children: Map<string, Row>; chain: string[] }
type File = Entry & { kind: "file"; label: string; file: FileHistory; external: boolean }
export type Row = Folder | File

export const fileID = (path: string) => `file:${path}`
export const externalID = "external"

export function fileTree(files: readonly FileHistory[], directory: string, { foldersFirst = false } = {}) {
  const roots = new Map<string, Row>()
  const leaves = new Map<string, File>()
  const external: Folder = {
    id: externalID, kind: "folder", name: "External files", depth: 0, last: false,
    children: new Map(), chain: [externalID],
  }
  for (const file of files) {
    const label = relativeLabel(file.path, directory)
    const outside = label === file.path && /^(?:\/|[A-Za-z]:|[^/\\:]+:(?:\/|~)|\.\.(?:\/|$))/.test(label)
    const segments = label.split("/")
    const name = segments.pop() || label
    // Keep absolute and UNC roots distinct from relative paths in the same session.
    const root = /^\/+/.exec(label)?.[0]
    const folders = root ? [root, ...segments.filter(Boolean)] : segments
    let parent = outside ? external : undefined
    let children = parent?.children ?? roots
    for (const segment of folders) {
      const id: string = `${parent?.id ?? "dir:"}${segment.length}:${segment}`
      const existing = children.get(id)
      const folder: Folder = existing?.kind === "folder" ? existing : {
        id, kind: "folder", name: segment, depth: 0, last: false, children: new Map(), chain: [id],
      }
      children.set(id, folder)
      children = folder.children
      parent = folder
    }
    const node: File = {
      id: fileID(file.path), kind: "file", name, label, file, depth: 0, last: false, external: outside,
    }
    children.set(node.id, node)
    leaves.set(node.id, node)
  }

  function compact(children: Map<string, Row>, parent?: Folder) {
    if (foldersFirst) {
      // Preserve the incoming path order among folders and among files.
      for (const row of [...children.values()]) {
        if (row.kind !== "file") continue
        children.delete(row.id)
        children.set(row.id, row)
      }
    }
    let index = 0
    for (const row of children.values()) {
      row.parent = parent
      row.depth = (parent?.depth ?? -1) + 1
      row.last = ++index === children.size
      if (row.kind === "file") continue
      while (row.children.size === 1) {
        const child = row.children.values().next().value
        if (child?.kind !== "folder") break
        row.name += (row.name.endsWith("/") ? "" : "/") + child.name
        row.chain.push(child.id)
        row.children = child.children
      }
      compact(row.children, row)
    }
  }
  compact(roots)
  if (external.children.size) {
    external.last = true
    compact(external.children, external)
    roots.set(external.id, external)
  }
  return { roots, leaves, external }
}

export function visibleTree(roots: ReadonlyMap<string, Row>, collapsed: (folder: Folder) => boolean) {
  const rows: Row[] = []
  function append(children: ReadonlyMap<string, Row>) {
    for (const row of children.values()) {
      rows.push(row)
      if (row.kind === "folder" && !collapsed(row)) append(row.children)
    }
  }
  append(roots)
  return rows
}
