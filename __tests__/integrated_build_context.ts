import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'

let root: string, source: string, revision: string
const git = (args: string[], cwd = source) => {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error('synthetic_git_operation_failed')
  return result.stdout.trim()
}
const putPackage = (version = '0.1.76', other: Record<string, unknown> = {}) => fs.writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'synthetic-voip', version, ...other }))
const commit = () => {
  git(['add', '.'])
  git(['-c', 'user.name=Integrated Test', '-c', 'user.email=integrated@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'synthetic fixture'])
  return git(['rev-parse', 'HEAD'])
}
const check = (expected = revision) => spawnSync(process.execPath, ['scripts/check-integrated-build-context.mjs', source, expected], { encoding: 'utf8', windowsHide: true })
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'viper-integrated-source-check-'))
  source = path.join(root, 'voip')
  await fs.mkdir(source)
  git(['init', '--quiet'])
  await putPackage()
  revision = commit()
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

test('accepts only the exact clean source checkout and telephony version without modifying it', () => {
  const before = git(['status', '--porcelain', '--untracked-files=all'])
  const result = check()
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ voip: '0.1.76', voipRevision: revision, sourceCheckout: 'verified' })
  expect(git(['status', '--porcelain', '--untracked-files=all'])).toBe(before)
  expect(git(['rev-parse', 'HEAD'])).toBe(revision)
})

test.each(['', 'main', 'a'.repeat(39), 'a'.repeat(41)])('rejects a non-immutable expected revision: %s', value => {
  const result = check(value)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_revision_invalid')
})

test('rejects a valid but mismatched commit', () => {
  const result = check('f'.repeat(40))
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_revision_mismatch')
})

test('rejects an old telephony version even when the commit argument matches', async () => {
  await putPackage('0.1.56')
  revision = commit()
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_version_mismatch')
})

test('rejects changed tracked source without relying on the claimed revision', async () => {
  await putPackage('0.1.76', { extra: 'uncommitted fixture' })
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_checkout_dirty')
})

test('rejects untracked source that could silently enter the Docker build', async () => {
  await fs.mkdir(path.join(source, 'src'))
  await fs.writeFile(path.join(source, 'src', 'extra.ts'), '// synthetic untracked source')
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_checkout_dirty')
})

test('ignores only outputs explicitly excluded by the source repository', async () => {
  await fs.writeFile(path.join(source, '.gitignore'), 'dist/\n')
  revision = commit()
  await fs.mkdir(path.join(source, 'dist'))
  await fs.writeFile(path.join(source, 'dist', 'output.js'), '// synthetic ignored output')
  expect(check().status).toBe(0)
})

test('rejects a copied subdirectory that inherits the parent repository HEAD', async () => {
  const nested = path.join(source, '_build', 'voip-service')
  await fs.mkdir(nested, { recursive: true })
  await fs.copyFile(path.join(source, 'package.json'), path.join(nested, 'package.json'))
  source = nested
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('integrated_voip_checkout_root_mismatch')
})

test('rejects a source directory with no git repository without exposing its path', async () => {
  source = path.join(root, 'unversioned')
  await fs.mkdir(source)
  await putPackage()
  const result = check()
  expect(result.status).not.toBe(0)
  expect(result.stderr.trim()).toBe('integrated_voip_checkout_unavailable')
  expect(result.stderr).not.toContain(root)
})

test('CI validates the immutable source context after telephony tests and before image metadata/build', async () => {
  const workflow = parse(await fs.readFile('.github/workflows/main.yml', 'utf8'))
  const steps = workflow.jobs.build.steps as { name?: string; run?: string }[]
  const gate = steps.findIndex(step => step.name === 'Validate immutable integrated build context')
  expect(gate).toBeGreaterThan(0)
  expect(steps[gate - 1].name).toBe('Validate exact telephony source')
  expect(steps[gate + 1].name).toBe('Docker meta')
  expect(steps[gate].run).toBe("node scripts/check-integrated-build-context.mjs _build/voip-service '${{ steps.voip-source.outputs.sha }}'")
})

test('manual validation runs the build without publishing registry images', async () => {
  const workflow = parse(await fs.readFile('.github/workflows/main.yml', 'utf8'))
  expect(workflow.on.workflow_dispatch.inputs.validation_only).toMatchObject({ type: 'boolean', default: false })
  const build = workflow.jobs.build.steps.find((step: any) => step.name === 'Build and push')
  expect(build.with.push).toBe("${{ github.event_name != 'pull_request' && !(github.event_name == 'workflow_dispatch' && inputs.validation_only) }}")
})
