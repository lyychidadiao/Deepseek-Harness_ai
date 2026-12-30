// Create the workspace-only links the tests need; the installable bundle is self-contained.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const links = [
  ['node_modules/@memfold/core', 'packages/memfold-core'],
  ['node_modules/dsh-plugin-memfold', 'packages/dsh-plugin-memfold'],
]
for (const [linkRel, targetRel] of links) {
  const link = path.join(root, linkRel)
  const target = path.join(root, targetRel)
  fs.mkdirSync(path.dirname(link), { recursive: true })
  if (fs.existsSync(link)) continue
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
  console.log('linked', linkRel, '->', targetRel)
}
console.log('workspace ready')
