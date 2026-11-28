import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const archive = process.argv[2]
assert(archive, "Usage: node scripts/check-package.mjs <package.tgz>")

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const expected = ["package.json", "README.md", "README.zh-CN.md", "LICENSE", "CHANGELOG.md", manifest.exports["./tui"].slice(2)]
const allowed = new Set([...expected, ...manifest.files])
const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trimEnd().split("\n")

assert.deepEqual(entries.sort(), [...allowed].map((file) => `package/${file}`).sort(), "Unexpected npm package contents")
console.log(entries.join("\n"))
