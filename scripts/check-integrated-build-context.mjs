import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// SOURCE_REVISION in the final image is supplied by a build argument. Verify
// the actual checkout before building, not merely a label chosen by a caller.
const source = path.resolve(process.argv[2] || '_build/voip-service')
const expectedRevision = process.argv[3] || ''
const expectedVersion = '0.1.76'
const git = args => {
  const result = spawnSync('git', ['-C', source, ...args], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  if (result.status !== 0 || result.error) throw new Error('integrated_voip_checkout_unavailable')
  return result.stdout.trim()
}
const canonical = value => {
  const resolved = fs.realpathSync(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

try {
  if (!/^[a-f0-9]{40}$/.test(expectedRevision)) throw new Error('integrated_voip_revision_invalid')
  if (canonical(git(['rev-parse', '--show-toplevel'])) !== canonical(source)) throw new Error('integrated_voip_checkout_root_mismatch')
  if (git(['rev-parse', 'HEAD']) !== expectedRevision) throw new Error('integrated_voip_revision_mismatch')
  const metadata = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  if (metadata.version !== expectedVersion) throw new Error('integrated_voip_version_mismatch')
  // Untracked source files can also be compiled by Docker/tsc. Ignore only
  // paths deliberately excluded by the source repository's own .gitignore.
  if (git(['status', '--porcelain', '--untracked-files=all'])) throw new Error('integrated_voip_checkout_dirty')
  console.log(JSON.stringify({ voip: metadata.version, voipRevision: expectedRevision, sourceCheckout: 'verified' }))
} catch (error) {
  const code = /^integrated_voip_[a-z_]+$/.test(error?.message || '') ? error.message : 'integrated_voip_context_invalid'
  console.error(code)
  process.exitCode = 1
}
