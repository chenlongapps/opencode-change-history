/**
 * Bump the package version and keep both changelogs in sync.
 *
 *   bun run release            # patch
 *   bun run release minor
 *   bun run release major
 *   bun run release 0.2.0-rc.1
 *   bun run release --dry-run minor
 *
 * Only edits files. After the version change reaches main, CI verifies the
 * archive and the release workflow tags and publishes it.
 */
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string[]
  build: string[]
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/
const UNRELEASED = /^## \[Unreleased\][ \t]*$/
const RELEASE_HEADING = /^## \[([^\]]+)\]/
const VERSION_LINK = /^\[(\d+\.\d+\.\d+[^\]]*)\]:/
const CHANGELOGS = ["CHANGELOG.md", "CHANGELOG.zh-CN.md"]

const USAGE = `Usage: bun run release [major|minor|patch|<version>] [--dry-run]

  Defaults to a patch bump. An explicit version must be greater than the
  current package.json version. --dry-run reports the changes without writing.`

export function parseVersion(value: string): ParsedVersion {
  const match = SEMVER.exec(value.trim())
  if (!match) throw new Error(`Invalid version "${value}": expected major.minor.patch.`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
    build: match[5] ? match[5].split(".") : [],
  }
}

function formatVersion(version: ParsedVersion): string {
  const core = `${version.major}.${version.minor}.${version.patch}`
  const prerelease = version.prerelease.length > 0 ? `-${version.prerelease.join(".")}` : ""
  const build = version.build.length > 0 ? `+${version.build.join(".")}` : ""
  return `${core}${prerelease}${build}`
}

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)
  if (leftNumeric && rightNumeric) return Math.sign(Number(left) - Number(right))
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  return left < right ? -1 : left > right ? 1 : 0
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (const part of ["major", "minor", "patch"] as const) {
    if (a[part] !== b[part]) return Math.sign(a[part] - b[part])
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index++) {
    const identifier = a.prerelease[index]
    const other = b.prerelease[index]
    if (identifier === undefined) return -1
    if (other === undefined) return 1
    const comparison = compareIdentifiers(identifier, other)
    if (comparison !== 0) return comparison
  }
  return 0
}

export function resolveTarget(current: string, spec = "patch"): string {
  const parsed = parseVersion(current)
  let target: string
  if (spec === "major") target = `${parsed.major + 1}.0.0`
  else if (spec === "minor") target = `${parsed.major}.${parsed.minor + 1}.0`
  else if (spec === "patch") {
    target =
      parsed.prerelease.length > 0
        ? `${parsed.major}.${parsed.minor}.${parsed.patch}`
        : `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
  } else target = formatVersion(parseVersion(spec))

  if (compareVersions(target, current) <= 0) {
    throw new Error(`Version ${target} must be greater than the current version ${current}.`)
  }
  return target
}

export function updatePackageVersion(text: string, version: string): string {
  if (!/"version"\s*:\s*"[^"]*"/.test(text)) {
    throw new Error('Could not find a top-level "version" field in package.json.')
  }
  return text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`)
}

function unreleasedHeading(lines: string[]): number {
  const index = lines.findIndex((line) => UNRELEASED.test(line))
  if (index === -1) throw new Error("Missing a ## [Unreleased] heading.")
  return index
}

function unreleasedEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index++) {
    if (RELEASE_HEADING.test(lines[index])) return index
  }
  return lines.length
}

export function unreleasedBody(text: string): string {
  const lines = text.split(/\r?\n/)
  const start = unreleasedHeading(lines)
  return lines
    .slice(start + 1, unreleasedEnd(lines, start))
    .join("\n")
    .trim()
}

function resolveRepository(lines: string[]): string | undefined {
  for (const line of lines) {
    const match = /^\[[^\]]+\]:\s*(\S+)\/releases\/tag\/v[^/]+$/.exec(line)
    if (match) return match[1]
  }
  return undefined
}

export function updateChangelog(text: string, version: string, date: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  const start = unreleasedHeading(lines)

  const end = unreleasedEnd(lines, start)
  const current = end < lines.length ? RELEASE_HEADING.exec(lines[end])?.[1] : undefined
  if (current !== version) {
    let insertAt = start + 1
    while (insertAt < lines.length && lines[insertAt].trim() === "") insertAt++
    lines.splice(insertAt, 0, `## [${version}] - ${date}`, "")
  }

  const unreleasedLink = lines.findIndex((line) => /^\[Unreleased\]:\s*\S+/.test(line))
  if (unreleasedLink === -1) throw new Error("Missing a [Unreleased] link reference.")
  const url = /^\[Unreleased\]:\s*(\S+)\s*$/.exec(lines[unreleasedLink])![1]
  const compare = /^(.+?)\/compare\/v[^/]+\.\.\.HEAD$/.exec(url)
  const repository = compare?.[1] ?? resolveRepository(lines)
  if (!repository) throw new Error("Could not derive the repository URL from the changelog links.")

  lines[unreleasedLink] = `[Unreleased]: ${repository}/compare/v${version}...HEAD`

  const reference = `[${version}]: ${repository}/releases/tag/v${version}`
  if (!lines.some((line) => line.startsWith(`[${version}]:`))) {
    let insertAt = -1
    for (let index = unreleasedLink + 1; index < lines.length; index++) {
      if (VERSION_LINK.test(lines[index])) {
        insertAt = index
        break
      }
    }
    lines.splice(insertAt === -1 ? unreleasedLink + 1 : insertAt, 0, reference)
  }

  return lines.join(eol)
}

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function run(argv: string[]): Promise<number> {
  const positional: string[] = []
  let dryRun = false
  for (const argument of argv) {
    if (argument === "--dry-run") dryRun = true
    else if (argument === "--help" || argument === "-h") {
      console.log(USAGE)
      return 0
    } else if (argument.startsWith("-")) {
      console.error(`Unknown option ${argument}\n\n${USAGE}`)
      return 1
    } else positional.push(argument)
  }
  if (positional.length > 1) {
    console.error(`Expected at most one version argument\n\n${USAGE}`)
    return 1
  }

  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  const manifestPath = join(root, "package.json")

  try {
    const manifest = await readFile(manifestPath, "utf8")
    const current = JSON.parse(manifest).version as string
    const version = resolveTarget(current, positional[0] ?? "patch")
    const date = today()

    const changes = [
      { name: "package.json", path: manifestPath, before: manifest, after: updatePackageVersion(manifest, version) },
    ]
    const empty: string[] = []
    for (const name of CHANGELOGS) {
      const path = join(root, name)
      const before = await readFile(path, "utf8")
      if (unreleasedBody(before) === "") empty.push(name)
      changes.push({ name, path, before, after: updateChangelog(before, version, date) })
    }

    console.log(`${current} -> ${version} (${date})`)
    for (const change of changes) {
      const changed = change.before !== change.after
      console.log(`${changed ? (dryRun ? "would update" : "updated") : "unchanged"} ${change.name}`)
      if (changed && !dryRun) await writeFile(change.path, change.after)
    }

    if (empty.length > 0) {
      console.log(`\n[Unreleased] is empty in ${empty.join(", ")}; describe the release under ${version} before pushing.`)
    }

    if (dryRun) {
      console.log("\nDry run: no files written.")
      return 0
    }

    console.log(
      `\nNext:\n  git add package.json ${CHANGELOGS.join(" ")}\n` +
        `  git commit -m "chore: release ${version}"\n  git push\n\n` +
        `After you push to main, CI verifies the archive before Release tags v${version} and publishes to npm.`,
    )
    return 0
  } catch (error) {
    console.error(message(error))
    return 1
  }
}

if (import.meta.main) process.exit(await run(process.argv.slice(2)))
