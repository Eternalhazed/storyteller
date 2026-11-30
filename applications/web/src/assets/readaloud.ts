import { realpath, rename, utimes } from "node:fs/promises"
import { dirname, relative, resolve } from "node:path"

import {
  inspectReadaloud,
  normalizeReadaloudHrefs,
} from "@storyteller/epub/readaloud"

import { fingerprintFile } from "@/assets/library/fingerprint"
import { pathBelongsTo } from "@/assets/library/paths"
import { getInternalReadaloudDirectory } from "@/assets/paths"
import type { Book } from "@/database/books"
import { ASSETS_DIR } from "@/directories"

export async function isInternalReadaloudPath(book: Book, filepath: string) {
  const directory = resolve(getInternalReadaloudDirectory(book))
  if (
    dirname(resolve(filepath)) !== directory ||
    !pathBelongsTo(ASSETS_DIR, directory)
  ) {
    return false
  }

  const root = await realpath(ASSETS_DIR)
  let ancestor = directory
  // A regenerated readaloud may not have an output directory yet. Check
  // the nearest existing ancestor rather than following external symlinks.
  for (;;) {
    try {
      return (
        (await realpath(ancestor)) ===
        resolve(root, relative(ASSETS_DIR, ancestor))
      )
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error
      ancestor = dirname(ancestor)
    }
  }
}

export class ReadaloudInspectionError extends Error {}

export async function publishValidatedReadaloud(
  stagedPath: string,
  filepath: string,
  prepare: () => Promise<void>,
  previousFingerprint: string | null,
) {
  let defects = await inspectReadaloud(stagedPath)
  if (defects.length && defects.every(({ kind }) => kind === "raw-href")) {
    await normalizeReadaloudHrefs(stagedPath)
    defects = await inspectReadaloud(stagedPath)
  }
  if (defects.length) {
    const names = [...new Set(defects.map(({ kind }) => kind))]
    throw new ReadaloudInspectionError(
      `Invalid generated readaloud: ${names.join(", ")}`,
    )
  }
  await prepare()

  let { fingerprint, fileSize } = await fingerprintFile(stagedPath)
  if (fingerprint === previousFingerprint) {
    // A replacement with the same size within one second still needs a new
    // fingerprint in the scanner's stat-based scheme.
    const seconds = Number(fingerprint.split(":").at(-1))
    await utimes(stagedPath, seconds, seconds + 1)
    ;({ fingerprint, fileSize } = await fingerprintFile(stagedPath))
  }
  await rename(stagedPath, filepath)
  return { fingerprint, fileSize }
}
