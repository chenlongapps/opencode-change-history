import { describe, expect, test } from "bun:test"
import {
  compareVersions,
  parseVersion,
  resolveTarget,
  unreleasedBody,
  updateChangelog,
  updatePackageVersion,
} from "../scripts/bump-version"

const REPO = "https://github.com/chenlongapps/opencode-change-history"

const CHANGELOG = `# Changelog

## [Unreleased]

## [0.1.2] - 2026-11-29

### Added

- Something.

[Unreleased]: ${REPO}/compare/v0.1.2...HEAD
[0.1.2]: ${REPO}/releases/tag/v0.1.2
[0.1.0]: ${REPO}/releases/tag/v0.1.0
`

const PENDING = `# Changelog

## [Unreleased]

### Added

- Pending work.

## [0.1.2] - 2026-11-29

### Added

- Something.

[Unreleased]: ${REPO}/compare/v0.1.2...HEAD
[0.1.2]: ${REPO}/releases/tag/v0.1.2
`

describe("resolveTarget", () => {
  test("defaults to a patch bump", () => {
    expect(resolveTarget("0.1.2")).toBe("0.1.3")
    expect(resolveTarget("0.1.2", "patch")).toBe("0.1.3")
  })

  test("bumps minor and major", () => {
    expect(resolveTarget("0.1.2", "minor")).toBe("0.2.0")
    expect(resolveTarget("0.1.2", "major")).toBe("1.0.0")
  })

  test("accepts an explicit version", () => {
    expect(resolveTarget("0.1.2", "0.1.10")).toBe("0.1.10")
    expect(resolveTarget("0.1.2", "0.2.0-rc.1")).toBe("0.2.0-rc.1")
  })

  test("patch bump finalizes a prerelease", () => {
    expect(resolveTarget("0.2.0-rc.1", "patch")).toBe("0.2.0")
  })

  test("rejects versions that do not increase", () => {
    expect(() => resolveTarget("0.1.2", "0.1.2")).toThrow("must be greater")
    expect(() => resolveTarget("0.1.2", "0.1.1")).toThrow("must be greater")
    expect(() => resolveTarget("0.1.2", "0.1.2-beta.1")).toThrow("must be greater")
  })

  test("rejects invalid input", () => {
    expect(() => resolveTarget("0.1.2", "next")).toThrow("Invalid version")
    expect(() => resolveTarget("v0.1.2")).toThrow("Invalid version")
  })
})

describe("compareVersions", () => {
  test("orders releases above prereleases", () => {
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0)
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0)
  })

  test("orders prerelease identifiers", () => {
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0)
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBeLessThan(0)
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha")).toBeGreaterThan(0)
    expect(compareVersions("1.0.0+build.1", "1.0.0+build.2")).toBe(0)
  })
})

describe("parseVersion", () => {
  test("keeps prerelease and build identifiers", () => {
    expect(parseVersion("1.2.3-rc.1+build.5")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ["rc", "1"],
      build: ["build", "5"],
    })
  })
})

describe("updatePackageVersion", () => {
  test("replaces only the manifest version and keeps formatting", () => {
    const manifest = `{\n  "name": "x",\n  "version": "0.1.2",\n  "keywords": ["a", "b"],\n  "dependencies": { "x": "1.0.0" }\n}\n`
    expect(updatePackageVersion(manifest, "0.1.3")).toBe(
      `{\n  "name": "x",\n  "version": "0.1.3",\n  "keywords": ["a", "b"],\n  "dependencies": { "x": "1.0.0" }\n}\n`,
    )
  })

  test("fails without a version field", () => {
    expect(() => updatePackageVersion('{\n  "name": "x"\n}\n', "0.1.3")).toThrow('"version"')
  })
})

describe("updateChangelog", () => {
  test("inserts a release heading and updates links", () => {
    const updated = updateChangelog(CHANGELOG, "0.1.3", "2026-11-30")
    expect(updated).toContain("## [Unreleased]\n\n## [0.1.3] - 2026-11-30\n\n## [0.1.2] - 2026-11-29")
    expect(updated).toContain(`[Unreleased]: ${REPO}/compare/v0.1.3...HEAD`)
    expect(updated).toContain(`[0.1.3]: ${REPO}/releases/tag/v0.1.3`)
    expect(updated.indexOf("[0.1.3]:")).toBeLessThan(updated.indexOf("[0.1.2]:"))
    expect(updated).not.toContain("compare/v0.1.2...HEAD")
  })

  test("moves pending content under the new version", () => {
    const updated = updateChangelog(PENDING, "0.1.3", "2026-11-30")
    expect(updated).toContain("## [Unreleased]\n\n## [0.1.3] - 2026-11-30\n\n### Added\n\n- Pending work.")
    expect(updated.indexOf("- Pending work.")).toBeLessThan(updated.indexOf("## [0.1.2]"))
    expect(updated.match(/- Pending work\./g)).toHaveLength(1)
  })

  test("is idempotent", () => {
    const once = updateChangelog(CHANGELOG, "0.1.3", "2026-11-30")
    expect(updateChangelog(once, "0.1.3", "2026-11-30")).toBe(once)
  })

  test("preserves CRLF line endings and the final newline", () => {
    const crlf = CHANGELOG.replace(/\n/g, "\r\n")
    const updated = updateChangelog(crlf, "0.1.3", "2026-11-30")
    expect(updated).toContain("## [0.1.3] - 2026-11-30\r\n\r\n## [0.1.2]")
    expect(updated.endsWith("\r\n")).toBe(true)
    expect(updated.replace(/\r\n/g, "")).not.toContain("\n")
  })

  test("derives the repository from version links when the compare URL is unrecognized", () => {
    const custom = CHANGELOG.replace(
      `[Unreleased]: ${REPO}/compare/v0.1.2...HEAD`,
      "[Unreleased]: https://example.com/changes?v=0.1.2",
    )
    const updated = updateChangelog(custom, "0.1.3", "2026-11-30")
    expect(updated).toContain(`[Unreleased]: ${REPO}/compare/v0.1.3...HEAD`)
    expect(updated).toContain(`[0.1.3]: ${REPO}/releases/tag/v0.1.3`)
  })

  test("reports the pending body", () => {
    expect(unreleasedBody(CHANGELOG)).toBe("")
    expect(unreleasedBody(PENDING)).toContain("- Pending work.")
  })
})