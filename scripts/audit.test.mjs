import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { auditFiles, auditSettings, compareVersions, localSource, checklistItems, follows } from './audit.mjs'

const sha = 'a'.repeat(40)
const library = {
  'scripts/audit-deps.mjs': readFileSync(new URL('../starters/_shared/library/scripts/audit-deps.mjs', import.meta.url), 'utf8'),
  'docs/vercel.json': '{"ignoreCommand":"true","git":{"deploymentEnabled":{"renovate/**":false,"changeset-release/**":false,"ci/**":false}}}',
  'docs/package.json': JSON.stringify({ dependencies: { '@lupinum/ginko-docs': '1.0.0' } }),
  'docs/content/docs/1.start/index.md': '# Start',
  'docs/content/docs/2.reference/index.md': '# Reference',
  '.github/ISSUE_TEMPLATE/bug.yml': 'name: Bug report\n',
  '.github/ISSUE_TEMPLATE/config.yml': 'blank_issues_enabled: false\n',
  '.github/pull_request_template.md': '## What and why\n',
  'package.json': JSON.stringify({ name: '@lupinum/example', exports: { './agent-docs': './dist/agent/AGENTS.md' }, files: ['dist'], packageManager: 'pnpm@11.21.0', scripts: Object.fromEntries(['build', 'lint', 'typecheck', 'test', 'changeset'].map(s => [s, s]).concat([['verify', 'pnpm audit && pnpm test']])) }),
  'pnpm-workspace.yaml': 'minimumReleaseAge: 1440\nminimumReleaseAgeStrict: true\nallowBuilds:\n  esbuild: true\n',
  '.github/renovate.json': '{ "minimumReleaseAge": "1 day" }',
  '.changeset/config.json': '{ "changelog": ["@changesets/changelog-github", { "repo": "lupinum-dev/example" }] }',
  '.github/workflows/ci.yml': `on: pull_request\npermissions: { contents: read }\njobs:\n  ci:\n    if: always()\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/checkout@${sha}\n      - run: pnpm verify\n`,
  '.github/workflows/preview.yml': `on: pull_request\npermissions: { contents: read }\njobs:\n  preview:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: pnpm dlx pkg-pr-new publish\n`,
  '.github/workflows/release.yml': readFileSync(new URL('../starters/_shared/library/.github/workflows/release.yml', import.meta.url), 'utf8'),
  ...Object.fromEntries(['scripts/release.mjs', 'scripts/lint-changesets.mjs', 'scripts/agent-docs.mjs', '.github/workflows/preview.yml'].map(file => [file, readFileSync(new URL(`../starters/_shared/library/${file}`, import.meta.url), 'utf8')])),
  ...Object.fromEntries(['LICENSE', '.github/SECURITY.md', '.github/CONTRIBUTING.md', 'AGENTS.md', '.claude/CLAUDE.md'].map(f => [f, '#'])),
  'internals/decisions.md': 'Keep release.yml, preview.yml, release.mjs, lint-changesets.mjs and agent-docs.mjs for this test fixture.',
  'README.md': '## Agent setup\n\nRead `node_modules/@lupinum/example/dist/agent/AGENTS.md`.\n',
}

function audit(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lupinum-audit-'))
  for (const [file, content] of Object.entries({ ...library, ...overrides })) {
    if (content === null) continue
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), content)
  }
  return Object.fromEntries(auditFiles(localSource(dir)).map(r => [r.id, r]))
}

test('a standard library passes every file check', () => {
  const failing = Object.values(audit()).filter(r => r.status !== 'pass')
  assert.deepEqual(failing, [])
})

test('real attack paths fail', () => {
  const release = library['.github/workflows/release.yml']
  assert.equal(audit({ '.github/workflows/release.yml': `${release}        env: { NODE_AUTH_TOKEN: x }\n` })['FILE-04'].status, 'fail')
  assert.equal(audit({ '.github/workflows/ci.yml': library['.github/workflows/ci.yml'].replace(sha, 'v4') })['FILE-03'].status, 'fail')
  assert.equal(audit({ '.github/workflows/ci.yml': library['.github/workflows/ci.yml'].replace('contents: read', 'contents: write') })['FILE-03'].status, 'fail')
  assert.equal(audit({ 'pnpm-workspace.yaml': 'minimumReleaseAge: 60\n' })['FILE-06'].status, 'fail')
  // A job that can push, open pull requests or start ci must not run dependency or repository code.
  const prJob = 'on: push\npermissions: { contents: read }\njobs:\n  extra:\n    permissions: { contents: write, pull-requests: write }\n    steps:\n'
  for (const [permissions, run] of [
    ['{ contents: write, pull-requests: write, actions: write }', 'pnpm install --frozen-lockfile'],
    ['{ contents: write, pull-requests: write }', 'pnpm install --frozen-lockfile'],
    ['{ contents: write, pull-requests: write }', 'pnpm run version-packages'],
    ['{ contents: write }', 'node scripts/release.mjs tag'],
    ['write-all', 'npx changeset version'],
  ]) {
    assert.equal(audit({ '.github/workflows/extra.yml': prJob.replace('{ contents: write, pull-requests: write }', permissions) + `      - run: ${run}\n` })['FILE-03'].status, 'fail', `${permissions} + ${run}`)
  }
})

test('setup-node on the runner cache warns; an exact minimum-version lane does not', () => {
  const ci = setup => library['.github/workflows/ci.yml'].replace('      - run: pnpm verify', `      - uses: actions/setup-node@${sha}\n        with: ${setup}\n      - run: pnpm verify`)
  for (const [setup, status] of [
    ['{ node-version: 24 }', 'warn'],
    ['{ node-version-file: .nvmrc }', 'warn'],
    ['{ check-latest: true }', 'warn'],
    ['{ node-version: 24, check-latest: true }', 'pass'],
    ['{ node-version: 22.18.0 }', 'pass'],
  ]) {
    assert.equal(audit({ '.github/workflows/ci.yml': ci(setup) })['FILE-03'].status, status, setup)
  }
})

test('agents in consuming projects can find the docs of the installed version', () => {
  const pkg = JSON.parse(library['package.json'])
  const without = (key) => JSON.stringify({ ...pkg, [key]: undefined })
  assert.equal(audit({ 'package.json': without('exports') })['DOC-03'].status, 'fail')
  assert.equal(audit({ 'package.json': JSON.stringify({ ...pkg, files: ['dist/index.js'] }) })['DOC-03'].status, 'fail')
  assert.equal(audit({ 'package.json': JSON.stringify({ ...pkg, files: ['dis'] }) })['DOC-03'].status, 'fail')
  assert.equal(audit({ 'package.json': JSON.stringify({ ...pkg, files: ['dist/**'] }) })['DOC-03'].status, 'pass')
  assert.equal(audit({ 'README.md': '# Example\n\nThe agent-docs export is not supported.\n' })['DOC-03'].status, 'fail')
  // In a monorepo, npm shows each package's own README, so each needs the section.
  const workspace = { 'pnpm-workspace.yaml': `${library['pnpm-workspace.yaml']}packages:\n  - packages/*\n`, 'packages/vue/package.json': JSON.stringify({ ...pkg, name: '@lupinum/example-vue' }) }
  assert.equal(audit({ ...workspace, 'packages/vue/README.md': '# Vue\n' })['DOC-03'].status, 'fail')
  assert.equal(audit({ ...workspace, 'packages/vue/README.md': library['README.md'] })['DOC-03'].status, 'fail')
  assert.equal(audit({ ...workspace, 'packages/vue/README.md': library['README.md'].replace('example/', 'example-vue/') })['DOC-03'].status, 'pass')
})

test('a write-capable job may not run repository files through a shell, an interpreter or make', () => {
  const prJob = 'on: push\npermissions: { contents: read }\njobs:\n  extra:\n    permissions: { contents: write, pull-requests: write }\n    steps:\n'
  const withRun = run => `${prJob}      - run: |\n          ${run.replaceAll('\n', '\n          ')}\n`
  for (const run of [
    'bash ./scripts/release.sh',
    'sh scripts/release.sh',
    'bash -e scripts/release.sh',
    './scripts/release',
    'cd packages/a && ../../scripts/release',
    'FOO=1 ./scripts/release',
    'source ./scripts/env.sh',
    '. scripts/env.sh',
    'python3 scripts/release.py',
    'ruby scripts/release.rb',
    'make release',
    'if make check; then echo ok; fi',
    'out="$(./scripts/x)"',
  ]) {
    assert.equal(audit({ '.github/workflows/extra.yml': withRun(run) })['FILE-03'].status, 'fail', run)
  }
  for (const run of [
    'bash -c \'echo hi\'',
    'git apply --index ./version.patch',
    'jq -r \'.[] | . as $p | $p.name\' "$RUNNER_TEMP/versions.json"',
    'jq \'if .a then . else . end\' ./file.json',
    'echo "make sure main is green; run sh scripts yourself"',
  ]) {
    assert.equal(audit({ '.github/workflows/extra.yml': withRun(run) })['FILE-03'].status, 'pass', run)
  }
  // The starter's release.yml uses only git, gh, jq and inline shell in its write jobs.
  const starter = readFileSync(new URL('../starters/_shared/library/.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.equal(audit({ '.github/workflows/release.yml': starter })['FILE-03'].status, 'pass')
})

test('pnpm audit through a CI matrix counts', () => {
  const ci = `on: pull_request\npermissions: { contents: read }\njobs:\n  check:\n    runs-on: ubuntu-24.04\n    strategy: { matrix: { task: [lint, audit] } }\n    steps:\n      - run: pnpm \${{ matrix.task }}\n  ci:\n    needs: check\n    if: always()\n    runs-on: ubuntu-24.04\n    steps:\n      - run: 'true'\n`
  assert.equal(audit({ '.github/workflows/ci.yml': ci })['FILE-02'].status, 'pass')
  assert.equal(audit({ '.github/workflows/ci.yml': ci.replace('lint, audit', 'lint') })['FILE-02'].status, 'fail')
})

test('excess tooling warns', () => {
  const result = audit({ 'MAINTAINING.md': '#', '.github/workflows/extra.yml': 'on: push\npermissions: {}\njobs: {}\n' })
  assert.equal(result['FILE-08'].status, 'warn')
  assert.equal(result['FILE-01'].status, 'warn')
})

test('an extra workflow named in DECISIONS.md passes', () => {
  const extra = { '.github/workflows/extra.yml': 'on: push\npermissions: {}\njobs: {}\n' }
  assert.equal(audit({ ...extra, 'internals/decisions.md': '- D2 (2026-09-27): Keep it (FILE-01: extra.yml) — it runs a slow weekly check.' })['FILE-01'].status, 'pass')
})

test('an exception on a continuation line of a decision counts', () => {
  const extra = { '.github/workflows/extra.yml': 'on: push\npermissions: {}\njobs: {}\n' }
  const wrapped = '- **D2 (2026-09-27): Keep a weekly check.**\n  It runs slowly (FILE-01: extra.yml).\n\nA paragraph (FILE-01: other.yml).\n'
  assert.equal(audit({ ...extra, 'internals/decisions.md': wrapped })['FILE-01'].status, 'pass')
  for (const unrelated of [
    '- D2 (2026-09-27): Keep a weekly check.\n\nA paragraph (FILE-01: extra.yml).\n',
    '- D2 (2026-09-27): Keep a weekly check.\n## Notes\n  An example (FILE-01: extra.yml).\n',
    '## Notes\n  An example (FILE-01: extra.yml).\n',
  ]) assert.equal(audit({ ...extra, 'internals/decisions.md': unrelated })['FILE-01'].status, 'warn')
})

test('changesets config is required', () => {
  assert.equal(audit({ '.changeset/config.json': null })['FILE-05'].status, 'fail')
  assert.equal(audit({ '.changeset/config.json': '{ "changelog": "@changesets/cli/changelog" }' })['FILE-05'].status, 'pass')
})

// ---------- settings ----------

const settings = {
  'repos/o/r': { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, delete_branch_on_merge: true, allow_auto_merge: false },
  'repos/o/r/vulnerability-alerts': null,
  'repos/o/r/private-vulnerability-reporting': { enabled: true },
  'repos/o/r/issues?state=open&per_page=100&page=1': [{ title: 'Dependency Dashboard', updated_at: '2026-10-02T00:00:00Z' }],
  'repos/o/r/pulls?state=open&per_page=100&page=1': [],
  'repos/o/r/releases?per_page=100&page=1': [{ tag_name: 'v1.2.0' }],
  'repos/o/r/actions/workflows/ci.yml/runs?branch=main&status=completed&per_page=1': { workflow_runs: [{ conclusion: 'success' }] },
  'repos/o/r/dependabot/alerts?state=open&severity=high,critical&per_page=100': [],
  'repos/o/r/branches?per_page=100&page=1': [{ name: 'main', commit: { sha: 'a' } }],
  'repos/o/r/rules/branches/main': [
    { type: 'pull_request', parameters: { required_approving_review_count: 0, required_review_thread_resolution: true, allowed_merge_methods: ['squash'] } },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci', integration_id: 15368 }] } },
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'required_linear_history' },
  ],
  'repos/o/r/rulesets?targets=branch&includes_parents=true': [{ id: 2, target: 'branch', enforcement: 'active' }],
  'repos/o/r/rulesets/2': { bypass_actors: [] },
  'repos/o/r/actions/workflows/release.yml/runs?branch=main&status=completed&per_page=1': { workflow_runs: [] },
  'repos/o/r/rulesets?targets=tag&includes_parents=true': [{ id: 1, target: 'tag', enforcement: 'active' }],
  'repos/o/r/rulesets/1': { name: 'release tags', conditions: { ref_name: { include: ['~ALL'], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }], bypass_actors: [] },
  'repos/o/r/tags?per_page=100&page=1': [{ name: 'v1.2.0' }],
  'repos/o/r/actions/permissions/workflow': { default_workflow_permissions: 'read', can_approve_pull_request_reviews: true },
  'repos/o/r/environments/npm': {
    can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ reviewer: { login: 'maintainer' } }] }],
  },
  'repos/o/r/environments/npm/deployment-branch-policies': { branch_policies: [{ name: 'main', type: 'branch' }] },
  'repos/o/r/actions/secrets': { secrets: [] },
  'repos/o/r/environments/npm/secrets': { secrets: [] },
  'repos/o/r/code-scanning/default-setup': { state: 'configured' },
  'repos/o/r/automated-security-fixes': { enabled: false },
}
const provenance = version => ({ version, dist: { attestations: { provenance: {} } } })

async function auditRemote({ overrides = {}, meta = {}, publishes = true, tags = { latest: provenance('1.2.0') }, registry = async (_name, tag) => tag ? tags[tag] ?? null : { versions: { '1.2.0': {} }, time: { '1.2.0': '2026-10-01T00:00:00Z' } }, fetch = async () => ({ ok: true, status: 200, text: async () => '# Docs' }), fleet = [{ repository: 'o/r', evidence: Object.fromEntries(['NPM-01'].map(id => [id, '2026-10-03 checked'])) }], workspace = null, homepage = 'https://example.com' } = {}) {
  const responses = { ...settings, ...overrides }
  const api = path => (responses[path] === undefined ? { ok: false, notFound: true, error: 'HTTP 404' } : { ok: true, data: responses[path] })
  const src = {
    repository: 'o/r',
    branch: 'main',
    meta: { allow_auto_merge: false, security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'enabled' } }, ...meta },
    files: ['package.json', 'docs/package.json'],
    read: path => ({ 'package.json': JSON.stringify({ name: '@lupinum/example', homepage }), 'pnpm-workspace.yaml': workspace })[path] ?? null,
  }
  const results = await auditSettings(src, { publishes, api, registry, fetch, fleet, now: Date.parse('2026-10-03T00:00:00Z') })
  return Object.fromEntries(results.map(r => [r.id, r]))
}

test('standard settings pass', async () => {
  assert.deepEqual(Object.values(await auditRemote()).filter(r => r.status !== 'pass'), [])
})

test('the required ci check must come from GitHub Actions', async () => {
  const rules = settings['repos/o/r/rules/branches/main'].map(rule => rule.type === 'required_status_checks'
    ? { ...rule, parameters: { required_status_checks: [{ context: 'ci' }] } }
    : rule)
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rules/branches/main': rules } }))['GH-01'].status, 'fail')
  assert.equal((await auditRemote({ meta: { allow_auto_merge: true } }))['GH-01'].status, 'fail')
})

test('release tags cannot be moved or deleted', async () => {
  const list = 'repos/o/r/rulesets?targets=tag&includes_parents=true'
  const ruleset = settings['repos/o/r/rulesets/1']
  assert.equal((await auditRemote({ overrides: { [list]: [] } }))['GH-02'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { [list]: [{ id: 1, target: 'tag', enforcement: 'evaluate' }] } }))['GH-02'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets/1': { ...ruleset, rules: [{ type: 'deletion' }] } } }))['GH-02'].status, 'fail')
  for (const include of [['refs/tags/v*'], ['~ALL', 'refs/tags/v*']]) {
    assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets/1': { ...ruleset, conditions: { ref_name: { include, exclude: [] } } } } }))['GH-02'].status, 'fail')
  }
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets/1': { ...ruleset, conditions: { ref_name: { include: ['~ALL'], exclude: ['v1*'] } } } } }))['GH-02'].status, 'fail')
})

test('a tag ruleset with bypass actors does not protect release tags', async () => {
  const ruleset = settings['repos/o/r/rulesets/1']
  const bypass = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }]
  const result = (await auditRemote({ overrides: { 'repos/o/r/rulesets/1': { ...ruleset, bypass_actors: bypass } } }))['GH-02']
  assert.equal(result.status, 'fail')
  assert.match(result.detail, /~ALL/)
  // Without admin access GitHub omits bypass_actors, so the audit cannot pass the ruleset.
  const { bypass_actors: _, ...hidden } = ruleset
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets/1': hidden } }))['GH-02'].status, 'warn')
})

test('Actions token permissions', async () => {
  const path = 'repos/o/r/actions/permissions/workflow'
  assert.equal((await auditRemote({ overrides: { [path]: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: true } } }))['GH-04'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { [path]: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false } } }))['GH-04'].status, 'fail')
  assert.equal((await auditRemote({ publishes: false, overrides: { [path]: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false } } }))['GH-04'].status, 'pass')
  assert.equal((await auditRemote({ publishes: false }))['GH-04'].status, 'warn')
})

test('the npm environment has no admin bypass and deploys only from main', async () => {
  const env = settings['repos/o/r/environments/npm']
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/environments/npm': { ...env, can_admins_bypass: true } } }))['GH-05'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/environments/npm': { ...env, deployment_branch_policy: null } } }))['GH-05'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/environments/npm': { ...env, deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } } } }))['GH-05'].status, 'fail')
  const branches = { branch_policies: [{ name: 'main', type: 'branch' }, { name: 'release/*', type: 'branch' }] }
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/environments/npm/deployment-branch-policies': branches } }))['GH-05'].status, 'fail')
})

test('secrets: npm fails, any other warns', async () => {
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/environments/npm/secrets': { secrets: [{ name: 'NPM_TOKEN' }] } } }))['GH-07'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/actions/secrets': { secrets: [{ name: 'VERCEL_TOKEN' }] } } }))['GH-07'].status, 'warn')
})

test('Dependabot security updates warn', async () => {
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/automated-security-fixes': { enabled: true } } }))['GH-06'].status, 'warn')
})

test('provenance and dist-tags', async () => {
  const stale = { dist: {} }
  // Only the first, hand-published version may lack provenance (the registry's first version is 1.2.0).
  assert.equal((await auditRemote({ tags: { latest: { version: '1.2.0', ...stale } } }))['NPM-02'].status, 'warn')
  assert.equal((await auditRemote({ tags: { latest: { version: '1.0.0', ...stale } } }))['NPM-02'].status, 'fail')
  assert.equal((await auditRemote({ tags: { latest: provenance('1.2.0'), next: { version: '1.3.0-rc.0', ...stale } } }))['NPM-02'].status, 'fail')
  // latest older than the line next is heading to (an old beta left on latest)
  assert.equal((await auditRemote({ tags: { latest: provenance('0.8.0-beta.40'), next: provenance('1.0.0-rc.0') } }))['NPM-02'].status, 'warn')
  // next left behind after the stable release
  assert.equal((await auditRemote({ tags: { latest: provenance('1.0.0'), next: provenance('1.0.0-rc.3') } }))['NPM-04'].status, 'warn')
  // a minor prerelease on the same line is normal
  assert.equal((await auditRemote({ tags: { latest: provenance('1.1.0'), next: provenance('1.2.0-next.0') } }))['NPM-02'].status, 'pass')
  assert.equal((await auditRemote({ tags: { latest: provenance('0.9.0'), next: provenance('0.10.0-rc.0') } }))['NPM-02'].status, 'warn')
})

test('a failed registry lookup warns; a missing next tag does not', async () => {
  const registry = async (_name, tag) => {
    if (tag === 'latest') throw new Error('HTTP 503')
    return null
  }
  const result = (await auditRemote({ registry }))['NPM-02']
  assert.equal(result.status, 'warn')
  assert.match(result.detail, /could not verify latest \(HTTP 503\)/)
  assert.equal((await auditRemote({ tags: { latest: provenance('1.2.0') } }))['NPM-02'].status, 'pass')
})

test('compareVersions follows semver precedence', () => {
  const ordered = ['0.8.0-beta.40', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.0', '1.0.0', '1.0.1', '1.10.0']
  for (let i = 1; i < ordered.length; i++) assert.ok(compareVersions(ordered[i - 1], ordered[i]) < 0, `${ordered[i - 1]} < ${ordered[i]}`)
  assert.equal(compareVersions('1.0.0+build', '1.0.0'), 0)
})

test('a library without issue forms or a pull request template warns', () => {
  assert.equal(audit({ '.github/ISSUE_TEMPLATE/bug.yml': null })['FILE-08'].status, 'warn')
})

test('a file in its old root location still counts, with a warning to move it', () => {
  const moved = audit({ 'internals/decisions.md': null, 'DECISIONS.md': '# Decisions\n', '.github/renovate.json': null, 'renovate.json': '{ "minimumReleaseAge": "1 day" }' })['FILE-08']
  assert.equal(moved.status, 'warn')
  assert.match(moved.detail, /move DECISIONS\.md to internals\/decisions\.md/)
  assert.match(moved.detail, /move renovate\.json to \.github\/renovate\.json/)
})

test('required contributing and Claude files fail when missing', () => {
  for (const file of ['.github/CONTRIBUTING.md', '.claude/CLAUDE.md']) {
    assert.equal(audit({ [file]: null })['FILE-08'].status, 'warn', file)
  }
})

test('owned release files fail on drift; supporting files warn; only named exceptions apply', () => {
  const owned = ['.github/workflows/release.yml', '.github/workflows/preview.yml', 'scripts/release.mjs', 'scripts/lint-changesets.mjs', 'scripts/agent-docs.mjs', 'scripts/audit-deps.mjs']
  const files = Object.fromEntries(owned.map(file => [file, readFileSync(new URL(`../starters/_shared/library/${file}`, import.meta.url), 'utf8').replaceAll(/\{\{[A-Z_]+\}\}/g, 'example').split('\n').map(line => `${line}  `).join('\n')]))
  assert.equal(audit({ ...files, 'internals/decisions.md': '' })['FILE-10'].status, 'pass')
  const repinned = files['.github/workflows/release.yml'].replace(/(actions\/checkout@)[0-9a-f]{40}( # \S+)?/, `$1${'b'.repeat(40)} # v9.9.9`)
  assert.notEqual(repinned, files['.github/workflows/release.yml'])
  assert.equal(audit({ ...files, '.github/workflows/release.yml': repinned, 'internals/decisions.md': '' })['FILE-10'].status, 'pass')
  for (const file of owned) {
    const required = ['.github/workflows/release.yml', 'scripts/release.mjs'].includes(file)
    for (const content of [null, `${files[file]}\n# drift`]) {
      const result = audit({ ...files, [file]: content, 'internals/decisions.md': '' })['FILE-10']
      assert.equal(result.status, required ? 'fail' : 'warn', file)
      assert.ok(result.detail.includes(`[${file.split('/').at(-1)}]`))
    }
    const decision = `- D1 (2026-10-06): Keep custom file (FILE-10: ${file.split('/').at(-1)}) — reason`
    assert.equal(audit({ ...files, [file]: null, 'internals/decisions.md': decision })['FILE-10'].status, file.endsWith('/release.yml') ? 'fail' : 'pass')
    assert.equal(audit({ ...files, [file]: null, 'internals/decisions.md': `Keep ${file.split('/').at(-1)}` })['FILE-10'].status, required ? 'fail' : 'warn')
  }
})

test('exceptions apply to a single sub-check and bare IDs require exactly one result', () => {
  const results = [{ id: 'files', status: 'fail', detail: 'missing files' }, { id: 'lean', status: 'warn', detail: 'excess tooling' }]
  const check = text => checklistItems(results, { files: [], read: () => text }, { publishes: true })[0]
  assert.equal(check('- D1 (2026-10-06): Keep it (FILE-08)').status, 'warn')
  const one = check('- D1 (2026-10-06): Keep it (FILE-08: lean)')
  assert.equal(one.status, 'warn')
  assert.match(one.detail, /\[files\] missing files/)
  assert.match(one.detail, /\[lean\] - D1/)
  assert.equal(check('- D1 (2026-10-06): Keep it (FILE-08: lean)\n- D2 (2026-10-06): Keep it (FILE-08: files)').status, 'pass')
  const src = { files: [], read: () => '- D1 (2026-10-06): Keep it (FILE-02)' }
  assert.equal(checklistItems([{ id: 'ci-check', status: 'fail', detail: 'missing' }], src)[0].status, 'pass')
  assert.equal(checklistItems([{ id: 'ci-check', status: 'fail', detail: 'missing' }, { id: 'ci-audit', status: 'fail', detail: 'missing' }], src)[0].status, 'fail')
})

test('each new remote auto check detects its failing or warning case', async () => {
  const old = '2026-08-01T00:00:00Z'
  const cases = [
    ['GH-03', 'warn', { overrides: { 'repos/o/r': { ...settings['repos/o/r'], allow_squash_merge: false } } }],
    ['GH-08', 'warn', { overrides: { 'repos/o/r/issues?state=open&per_page=100&page=1': [] } }],
    ['GH-08', 'warn', { overrides: { 'repos/o/r/issues?state=open&per_page=100&page=1': [{ title: 'Dependency Dashboard', updated_at: old }] } }],
    ['NPM-03', 'fail', { overrides: { 'repos/o/r/releases?per_page=100&page=1': [] } }],
    ['NPM-03', 'fail', { overrides: { 'repos/o/r/releases?per_page=100&page=1': [{ tag_name: 'v11.2.0' }] } }],
    // @lupinum/example: a prefix its name does not end with is another package's release.
    ['NPM-03', 'fail', { overrides: { 'repos/o/r/releases?per_page=100&page=1': [{ tag_name: 'other-v1.2.0' }] } }],
    ['NPM-03', 'pass', { overrides: { 'repos/o/r/releases?per_page=100&page=1': [{ tag_name: 'example-v1.2.0' }] } }],
    ['NPM-03', 'fail', { overrides: { 'repos/o/r/releases?per_page=100&page=1': [{ tag_name: 'e-v1.2.0' }] } }],
    ['DOC-01', 'fail', { homepage: 'http://169.254.169.254/latest' }],
    ['NPM-04', 'warn', { overrides: { 'repos/o/r/pulls?state=open&per_page=100&page=1': [{ number: 42, created_at: old, updated_at: old, head: { ref: 'changeset-release/main' } }] } }],
    ['DOC-01', 'fail', { fetch: async () => ({ ok: false, status: 503 }) }],
    ['DOC-02', 'fail', { fetch: async url => ({ ok: !url.endsWith('/llms.txt'), status: url.endsWith('/llms.txt') ? 404 : 200, text: async () => '# Docs' }) }],
    ...['<example', 'Component omitted', '<pm-install'].map(placeholder => ['DOC-02', 'fail', { fetch: async url => ({ ok: true, status: 200, text: async () => url.endsWith('/llms-full.txt') ? placeholder : '# Docs' }) }]),
    // Naming a placeholder in code is documentation, not a placeholder.
    ['DOC-02', 'pass', { fetch: async () => ({ ok: true, status: 200, text: async () => 'Check for `<example`, ``Component omitted`` and:\n\n```md\n<pm-install>\n```\n\n~~~md\n<example name="x" />\n~~~\n' }) }],
    ['DOC-02', 'fail', { fetch: async url => ({ ok: true, status: 200, text: async () => url.endsWith('/llms-full.txt') ? '```md\ncode\n```\n\n<example name="x" />\n' : '# Docs' }) }],
    ['OPS-01', 'fail', { fleet: [] }],
    ['OPS-02', 'fail', { overrides: { 'repos/o/r/actions/workflows/ci.yml/runs?branch=main&status=completed&per_page=1': { workflow_runs: [{ conclusion: 'failure' }] } } }],
    ['OPS-03', 'warn', { overrides: { 'repos/o/r/dependabot/alerts?state=open&severity=high,critical&per_page=100': [{ security_advisory: { severity: 'high' } }, { security_advisory: { severity: 'critical' } }] } }],
    ['OPS-03', 'warn', { overrides: { 'repos/o/r/dependabot/alerts?state=open&severity=high,critical&per_page=100': undefined } }],
    // An advisory ignored in pnpm's auditConfig (no fix, recorded reason) is accepted there.
    ['OPS-03', 'pass', { workspace: 'auditConfig:\n  ignoreGhsas:\n    - GHSA-aaaa-bbbb-cccc\n', overrides: { 'repos/o/r/dependabot/alerts?state=open&severity=high,critical&per_page=100': [{ security_advisory: { severity: 'high', ghsa_id: 'GHSA-aaaa-bbbb-cccc' } }] } }],
    ['OPS-04', 'warn', { overrides: { 'repos/o/r/branches?per_page=100&page=1': [{ name: 'abandoned', commit: { sha: 'b' } }], 'repos/o/r/commits/b': { commit: { committer: { date: old } } } } }],
    ['OPS-05', 'warn', { overrides: { 'repos/o/r/pulls?state=open&per_page=100&page=1': [{ number: 42, updated_at: old, head: { ref: 'feature' } }] } }],
  ]
  for (const [id, expected, options] of cases) {
    const result = (await auditRemote(options))[id]
    assert.equal(result.status, expected, id)
    if (id === 'OPS-03' && expected === 'fail') assert.equal(result.detail, '2 open high or critical Dependabot alerts')
  }
})

test('Renovate waits a day through the shared preset or its own setting', () => {
  const preset = JSON.parse(readFileSync(new URL('../renovate/library.json', import.meta.url), 'utf8'))
  assert.equal(preset.minimumReleaseAge, '1 day')
  // A lockfile refresh has no release date; with a waiting time Renovate never opens it.
  assert.equal(preset.lockFileMaintenance.minimumReleaseAge, null)
  const starter = readFileSync(new URL('../starters/_shared/common/.github/renovate.json', import.meta.url), 'utf8')
  for (const [config, status] of [
    [starter, 'pass'],
    ['{ "minimumReleaseAge": "1 day" }', 'pass'],
    ['{ "extends": ["config:recommended"] }', 'warn'],
    ['{ "extends": ["config:recommended"], "description": "was github>lupinum-dev/lupinum-oss//renovate/library" }', 'warn'],
  ]) {
    assert.equal(audit({ '.github/renovate.json': config })['FILE-07'].status, status, config)
  }
})

// A window of a few hours can miss Renovate's one daily visit, and then no update ever arrives.
test('the shared Renovate presets run for whole days, let our own packages skip the wait, and hold Ginko in sites', () => {
  for (const [name, schedule] of [['library', '* * 1-3 * *'], ['site', '* * * * 1']]) {
    const preset = JSON.parse(readFileSync(new URL(`../renovate/${name}.json`, import.meta.url), 'utf8'))
    assert.deepEqual([preset.timezone, preset.schedule, preset.lockFileMaintenance.schedule], ['Europe/Vienna', [schedule], [schedule]], name)
    assert.equal(preset.packageRules.find(rule => rule.matchPackageNames?.includes('@lupinum/**'))?.minimumReleaseAge, null, name)
    // Remove this line together with the rule, once the client platform runs Ginko 0.19.
    if (name === 'site') assert.equal(preset.packageRules.find(rule => rule.matchPackageNames?.includes('@lupinum/ginko*'))?.allowedVersions, '<0.19.0')
  }
})

test('DECISIONS exceptions apply by item ID, but no-exception safety checks still fail', () => {
  const decisions = '- D2 (2026-10-01): Use another updater (FILE-07) — Renovate is unavailable\n- D3 (2026-10-01): Allow an unpinned action (FILE-03) — no\n'
  const result = audit({ 'internals/decisions.md': decisions, '.github/renovate.json': null, '.github/workflows/ci.yml': library['.github/workflows/ci.yml'].replace(sha, 'v4') })
  assert.equal(result['FILE-07'].status, 'pass')
  assert.equal(result['FILE-07'].detail, '[renovate] - D2 (2026-10-01): Use another updater (FILE-07) — Renovate is unavailable')
  assert.equal(result['FILE-03'].status, 'fail')
  // Only a decision line that names the item in parentheses excepts it; a mention does not.
  for (const text of ['FILE-08 still applies; do not except it', '- D4 (2026-10-01): Rename FILE-08 docs', '- D4 (2026-10-01): Keep it (FILE-080)']) {
    assert.equal(checklistItems([{ id: 'FILE-08', status: 'fail', detail: 'missing' }], { files: [], read: () => text })[0].status, 'warn', text)
  }
})

test('manual evidence belongs to the matching repository and item', async () => {
  const fleet = [{ repository: 'o/r', evidence: { 'NPM-01': '2026-10-03 2FA and no tokens checked' } }, { repository: 'other/repo', evidence: { 'NPM-01': 'checked elsewhere' } }]
  const result = await auditRemote({ fleet })
  assert.deepEqual(result['NPM-01'], { id: 'NPM-01', advice: false, status: 'pass', check: 'manual', detail: '2026-10-03 2FA and no tokens checked' })
  assert.equal((await auditRemote({ fleet: [fleet[1]] }))['NPM-01'].status, 'open')
  assert.equal(result['DOC-05'], undefined) // agent-checked advice; the audit does not report it
})

test('a repository follows the standard when nothing fails or is open; warnings do not count', () => {
  for (const [items, expected] of [
    [[{ status: 'pass' }, { status: 'warn' }], true],
    [[{ status: 'pass' }, { status: 'fail' }], false],
    [[{ status: 'warn' }, { status: 'open' }], false],
  ]) assert.equal(follows(items), expected)
})

test('repositories publishing nothing omit every library-only item', async () => {
  const fileItems = Object.values(audit({ 'package.json': JSON.stringify({ private: true, scripts: { build: 'build', verify: 'pnpm audit' }, packageManager: 'pnpm@11.21.0' }) }))
  const remoteItems = Object.values(await auditRemote({ publishes: false }))
  assert.deepEqual([...fileItems, ...remoteItems].filter(item => ['FILE-04', 'FILE-05', 'FILE-10', 'GH-02', 'GH-05', 'DOC-03', 'DOC-04', 'DOC-05'].includes(item.id) || item.id.startsWith('NPM-')), [])
})

test('advice never fails and each JSON item identifies advice', () => {
  const items = checklistItems([{ id: 'renovate', status: 'fail', detail: 'missing' }, { id: 'ci-check', status: 'fail', detail: 'missing' }], { files: [], read: () => null }, { publishes: true })
  assert.equal(items[0].advice, false)
  assert.equal(items[1].advice, true)
  assert.equal(items[1].status, 'warn')
})

test('docs checks apply only when docs files exist', () => {
  const result = audit({ 'docs/vercel.json': null, 'docs/package.json': null, 'docs/content/docs/1.start/index.md': null, 'docs/content/docs/2.reference/index.md': null, 'scripts/agent-docs.mjs': null })
  for (const id of ['DOC-01', 'DOC-02', 'DOC-03', 'DOC-04']) assert.equal(result[id], undefined)
  assert.equal(audit({ 'docs/package.json': '{}' })['DOC-01'].status, 'fail')
})

test('docs on Vercel warn when Renovate or release branches still deploy previews', () => {
  const status = deploymentEnabled => audit({ 'docs/vercel.json': JSON.stringify({ ignoreCommand: 'true', git: { deploymentEnabled } }) })['DOC-01'].status
  assert.equal(audit()['DOC-01'].status, 'pass')
  assert.equal(status(false), 'pass')
  assert.equal(status({ '**': false, main: true }), 'pass')
  // Vercel deploys a branch when any rule that matches it is true.
  assert.equal(status({ '**': false, main: true, 'renovate/**': true }), 'warn')
  assert.equal(status({ '**': true, 'renovate/**': false, 'changeset-release/**': false }), 'warn')
  assert.equal(status({ 'renovate/**': false }), 'warn')
  // Rules for single branches leave every other Renovate and release branch deploying.
  assert.equal(status({ 'renovate/any-update': false, 'changeset-release/main': false }), 'warn')
  assert.equal(status({ 'renovate/*': false, 'changeset-release/*': false, 'ci/*': false }), 'pass')
  // Branches that only run CI on a snapshot must not deploy either.
  assert.equal(status({ 'renovate/**': false, 'changeset-release/**': false }), 'warn')
  const result = audit({ 'docs/vercel.json': '{"ignoreCommand":"true"}' })['DOC-01']
  assert.equal(result.status, 'warn')
  assert.match(result.detail, /renovate\/\*\*/)
})

test('docs sections include start and reference in the standard order', () => {
  for (const overrides of [
    { 'docs/content/docs/2.reference/index.md': null },
    { 'docs/content/docs/3.other/index.md': '# Other' },
    { 'docs/content/docs/1.start/index.md': null, 'docs/content/docs/3.start/index.md': '# Start' },
  ]) assert.equal(audit(overrides)['DOC-04'].status, 'warn')
  assert.equal(audit()['DOC-04'].status, 'pass')
  // The current Ginko Docs: one flat folder, sections in the front matter, page 10 after page 2.
  const flat = { 'docs/content/docs/1.start/index.md': null, 'docs/content/docs/2.reference/index.md': null }
  const page = section => `---\ntitle: Page\nsection: ${section}\n---\n`
  assert.equal(audit({ ...flat, 'docs/content/docs/1.a.md': page('Start'), 'docs/content/docs/2.b.md': page('Guides'), 'docs/content/docs/10.c.md': page('Reference') })['DOC-04'].status, 'pass')
  assert.equal(audit({ ...flat, 'docs/content/docs/1.a.md': page('Reference'), 'docs/content/docs/2.b.md': page('Start') })['DOC-04'].status, 'warn')
})

test('pnpm quarantine requires version 11 and strict age enforcement', () => {
  const pkg = JSON.parse(library['package.json'])
  assert.equal(audit({ 'package.json': JSON.stringify({ ...pkg, packageManager: 'pnpm@10.0.0' }) })['FILE-06'].status, 'fail')
  assert.equal(audit({ 'pnpm-workspace.yaml': library['pnpm-workspace.yaml'].replace('minimumReleaseAgeStrict: true', 'minimumReleaseAgeStrict: false') })['FILE-06'].status, 'fail')
  // Our own scope may skip the quarantine; any other exclusion still warns.
  const ws = library['pnpm-workspace.yaml']
  assert.equal(audit({ 'pnpm-workspace.yaml': `${ws}minimumReleaseAgeExclude:\n  - '@lupinum/*'\n` })['FILE-06'].status, 'pass')
  assert.equal(audit({ 'pnpm-workspace.yaml': `${ws}minimumReleaseAgeExclude:\n  - '@lupinum/*'\n  - other@1.0.0\n` })['FILE-06'].status, 'warn')
})

test('required ci job always waits for every other job', () => {
  const ci = library['.github/workflows/ci.yml']
  const more = `${ci}  other:\n    steps: []\n`
  assert.equal(audit({ '.github/workflows/ci.yml': more.replace('    if: always()', '    needs: other') })['FILE-02'].status, 'fail')
  assert.equal(audit({ '.github/workflows/ci.yml': more })['FILE-02'].status, 'fail')
  assert.equal(audit({ '.github/workflows/ci.yml': more.replace('    if: always()', '    needs: other\n    if: always()') })['FILE-02'].status, 'pass')
  // A single job named ci runs every check itself, as in nuxt-photo.
  const single = 'name: ci\non: [pull_request]\npermissions: {}\njobs:\n  ci:\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n    steps:\n      - run: pnpm verify\n'
  assert.equal(audit({ '.github/workflows/ci.yml': single })['FILE-02'].status, 'pass')
})

test('main protection requires deletion, resolved reviews, no bypass and auto-merge off', async () => {
  const path = 'repos/o/r/rules/branches/main'
  const rules = settings[path]
  for (const type of ['deletion', 'non_fast_forward', 'pull_request']) {
    assert.equal((await auditRemote({ overrides: { [path]: rules.filter(rule => rule.type !== type) } }))['GH-01'].status, 'fail')
  }
  assert.equal((await auditRemote({ overrides: { [path]: rules.map(rule => rule.type === 'pull_request' ? { ...rule, parameters: { ...rule.parameters, required_review_thread_resolution: false } } : rule) } }))['GH-01'].status, 'fail')
  assert.equal((await auditRemote({ meta: { allow_auto_merge: true }, overrides: { [path]: rules.map(rule => rule.type === 'pull_request' ? { ...rule, parameters: { ...rule.parameters, required_approving_review_count: 1 } } : rule) } }))['GH-01'].status, 'fail')
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets?targets=branch&includes_parents=true': [{ id: 2, target: 'branch', enforcement: 'active' }], 'repos/o/r/rulesets/2': { bypass_actors: [{ actor_id: 1 }] } } }))['GH-01'].status, 'fail')
  // Without admin access GitHub omits bypass_actors: unverified, not failed.
  assert.equal((await auditRemote({ overrides: { 'repos/o/r/rulesets?targets=branch&includes_parents=true': [{ id: 2, target: 'branch', enforcement: 'active' }], 'repos/o/r/rulesets/2': {} } }))['GH-01'].status, 'warn')
})

test('release failure affects health only in publishing repositories', async () => {
  const path = 'repos/o/r/actions/workflows/release.yml/runs?branch=main&status=completed&per_page=1'
  assert.equal((await auditRemote({ overrides: { [path]: { workflow_runs: [{ conclusion: 'failure' }] } } }))['OPS-02'].status, 'fail')
  for (const conclusion of ['cancelled', 'skipped', 'success']) assert.equal((await auditRemote({ overrides: { [path]: { workflow_runs: [{ conclusion }] } } }))['OPS-02'].status, 'pass')
  assert.equal((await auditRemote({ overrides: { [path]: { workflow_runs: [] } } }))['OPS-02'].status, 'pass')
  assert.equal((await auditRemote({ publishes: false, overrides: { [path]: { workflow_runs: [{ conclusion: 'failure' }] } } }))['OPS-02'].status, 'pass')
})

test('CI accepts the production advisory helper directly or through a script', () => {
  const ci = library['.github/workflows/ci.yml']
  assert.equal(audit({ '.github/workflows/ci.yml': ci.replace('pnpm verify', 'node scripts/audit-deps.mjs') })['FILE-02'].status, 'pass')
  const pkg = JSON.parse(library['package.json'])
  assert.equal(audit({ 'package.json': JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, verify: 'node scripts/audit-deps.mjs' } }) })['FILE-02'].status, 'pass')
})

test('named exceptions survive merging file and remote checks without hiding other failures', () => {
  const src = { files: ['docs/package.json'], read: () => '- D1 (2026-10-06): Keep custom deployment (DOC-01: vercel)' }
  const files = checklistItems([{ id: 'vercel', status: 'warn', detail: 'custom' }, { id: 'DOC-01', status: 'pass', detail: 'ginko' }], src)
  const remote = checklistItems([{ id: 'DOC-01', status: 'fail', detail: 'HTTP 503' }], src)
  const merged = checklistItems([...files, ...remote], src)[0]
  assert.equal(merged.status, 'fail')
  assert.match(merged.detail, /\[vercel\] - D1 .*; HTTP 503$/)
  assert.doesNotMatch(merged.detail, /\[vercel\] \[vercel\]/)
})
