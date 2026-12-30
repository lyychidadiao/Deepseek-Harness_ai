import { createHash } from 'node:crypto'

/** Deterministic content hash used by the MemFold page table. */
export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}
