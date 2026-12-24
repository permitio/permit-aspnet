import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import {
  API_KEY,
  type Files,
  pack,
  PACKAGE,
  runScript,
  startNuGet,
  stub,
  SYMBOLS,
  tempDirectory,
  VERSION,
} from '#ci/nuget-testing.ts';

const SCRIPTS = import.meta.dirname;
const PASSED = { app: { slug: 'github-actions' }, conclusion: 'success' };
const CHANGELOG = `# Changelog

## [1.10.0](https://example.com)

- Later.

## [1.9.0](https://example.com)

- Notes.
`;

const WORKFLOW = 'example/sdk/.github/workflows/publish.yml';

/** A repository with a commit on main and a later one that is only on a feature branch. */
function releaseRepository(context: TestContext) {
  const folder = tempDirectory(context);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-C', folder, ...args],
      { encoding: 'utf8', env: { PATH: process.env['PATH'], HOME: folder } },
    ).trim();
  git('init', '--quiet');
  writeFileSync(join(folder, 'CHANGELOG.md'), CHANGELOG);
  git('add', '.');
  const commit = (branch: string) => {
    git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', branch);
    git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
    return git('rev-parse', 'HEAD');
  };
  const main = commit('main');
  const feature = commit('feature');
  const tools = join(folder, 'tools');
  stub(tools, 'dotnet', '[[ $* == *-getProperty:PackageVersion* ]] || exit 1; echo "$DECLARED"');
  stub(
    tools,
    'gh',
    '[[ $2 == *"/commits/$GITHUB_SHA/check-runs?check_name=CI&"* ]] || exit 1; echo "$CHECKS"',
  );
  const run = (
    overrides: Record<string, string> = {},
    { sha = main, checks = [PASSED] }: { sha?: string; checks?: unknown[] } = {},
  ) => {
    git('checkout', '--quiet', '--detach', sha);
    const output = join(folder, 'output');
    writeFileSync(output, '');
    const tag = overrides['RELEASE_TAG'] ?? '1.9.0';
    const result = spawnSync('bash', [join(SCRIPTS, 'check-release.sh')], {
      cwd: folder,
      encoding: 'utf8',
      env: {
        PATH: `${tools}:${process.env['PATH']}`,
        HOME: folder,
        GITHUB_REPOSITORY: 'example/sdk',
        GITHUB_EVENT_NAME: 'release',
        GITHUB_OUTPUT: output,
        GITHUB_REF: `refs/tags/${tag}`,
        GITHUB_RUN_ID: '42',
        GITHUB_SHA: sha,
        RELEASE_TAG: tag,
        RELEASE_PRERELEASE: String(tag.includes('-')),
        DECLARED: '1.9.0',
        CHECKS: JSON.stringify({ check_runs: checks }),
        ...overrides,
      },
    });
    return { ...result, output: readFileSync(output, 'utf8') };
  };
  return { folder, feature, run };
}

test('a release or a release candidate of the declared version passes', (context) => {
  const { run } = releaseRepository(context);
  for (const tag of ['1.9.0', '1.9.0-rc.1', '1.9.0-rc.10']) {
    const result = run({ RELEASE_TAG: tag });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.output, `version=${tag}\n`);
  }
});

test('a tag that is not exactly the package version is refused', (context) => {
  const { run } = releaseRepository(context);
  for (const tag of [
    '1.9',
    'v1.9.0',
    '01.9.0',
    '1.9.0.0',
    '1.9.0-rc',
    '1.9.0-rc1',
    '1.9.0-rc.0',
    '1.9.0-beta',
    '1.9.0-beta.1',
    '1.9.0-rehearsal.5',
    '1.9.0-rc.1+build',
    '1.9.0/../abc',
  ]) {
    const result = run({ RELEASE_TAG: tag });
    assert.equal(result.status, 1, tag);
    assert.match(result.stdout, /Release tags must be a version/u);
    // The notify job trusts the commit only if this script reported a version.
    assert.equal(result.output, '');
  }
  assert.match(run({ GITHUB_REF: 'refs/heads/main' }).stdout, /Release tags must be a version/u);
  for (const tag of ['1.9.1', '1.10.0', '1.8.0', '1.9.1-rc.1']) {
    assert.match(run({ RELEASE_TAG: tag }).stdout, /but the SDK project declares 1\.9\.0/u);
  }
  assert.match(run({ DECLARED: '1.9.0-rc.1' }).stdout, /must declare a version such as/u);
});

test('the prerelease flag agrees with the tag', (context) => {
  const { run } = releaseRepository(context);
  for (const [tag, flag] of [
    ['1.9.0', 'true'],
    ['1.9.0', ''],
    ['1.9.0-rc.1', 'false'],
  ] as const) {
    const result = run({ RELEASE_TAG: tag, RELEASE_PRERELEASE: flag });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /prerelease flag/u);
  }
});

test('a release comes from a commit on main', (context) => {
  const { feature, run } = releaseRepository(context);
  const result = run({}, { sha: feature });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /must already be on main/u);
  assert.equal(result.output, '');
  assert.match(run({ GITHUB_SHA: feature }).stdout, /does not match the release commit/u);
});

test('a manual run is a rehearsal with a version of its own', (context) => {
  const { feature, run } = releaseRepository(context);
  const manual = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    RELEASE_TAG: '',
    RELEASE_PRERELEASE: '',
  };
  const result = run(manual);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.output, 'version=1.9.0-rehearsal.42\n');
  assert.equal(run(manual, { sha: feature }).status, 1);
  // A manual run from a release tag must not become that release.
  const tagged = run({ ...manual, GITHUB_REF: 'refs/tags/1.9.0', RELEASE_TAG: '1.9.0' });
  assert.equal(tagged.output, 'version=1.9.0-rehearsal.42\n');
  for (const event of ['push', 'pull_request', 'schedule']) {
    assert.match(run({ GITHUB_EVENT_NAME: event }).stdout, /cannot start from/u);
  }
});

test('a release needs notes for its version in the changelog', (context) => {
  const { folder, run } = releaseRepository(context);
  for (const changelog of [
    CHANGELOG.replace('- Notes.\n', ''),
    CHANGELOG.replace('[1.9.0]', '[1.9.01]'),
    CHANGELOG.replace('[1.9.0]', '[1x9.0]'),
    '',
  ]) {
    writeFileSync(join(folder, 'CHANGELOG.md'), changelog);
    const result = run();
    assert.equal(result.status, 1, changelog);
    assert.match(result.stdout, /CHANGELOG\.md needs notes/u);
  }
});

test('a release needs a passed CI check on its commit', (context) => {
  const { run } = releaseRepository(context);
  for (const checks of [
    [],
    [{ ...PASSED, conclusion: null }],
    [{ ...PASSED, conclusion: 'skipped' }],
    [PASSED, { ...PASSED, conclusion: 'failure' }],
    [{ ...PASSED, app: { slug: 'other' } }],
  ]) {
    const result = run({}, { checks });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /CI check has not passed/u);
  }
});

test('an environment that is missing or needs no review stops the release', (context) => {
  const folder = tempDirectory(context);
  stub(folder, 'gh', '[[ $2 == */environments/release && -n $ANSWER ]] || exit 1; echo "$ANSWER"');
  const review = { type: 'required_reviewers', reviewers: [{ type: 'Team' }] };
  const good = {
    name: 'release',
    can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [review],
  };
  const run = (answer: object | string) =>
    spawnSync('bash', [join(SCRIPTS, 'check-environment.sh'), 'release'], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        GITHUB_REPOSITORY: 'example/sdk',
        ANSWER: typeof answer === 'string' ? answer : JSON.stringify(answer),
      },
    }).status;
  assert.equal(run(good), 0);
  for (const answer of [
    '',
    'not JSON',
    {},
    { ...good, name: 'other' },
    { ...good, can_admins_bypass: true },
    { ...good, can_admins_bypass: undefined },
    { ...good, protection_rules: [] },
    { ...good, protection_rules: [{ type: 'branch_policy' }] },
    { ...good, protection_rules: [{ ...review, type: 'custom' }] },
    { ...good, protection_rules: [{ ...review, reviewers: [] }] },
    { ...good, deployment_branch_policy: null },
  ]) {
    assert.equal(run(answer), 1, JSON.stringify(answer));
  }
});

function sha256(content: Buffer | string) {
  return createHash('sha256').update(content).digest('hex');
}

test('a changed, added or missing file or a replaced hash list stops the release', (context) => {
  const directory = tempDirectory(context);
  const files = [
    `PermitSDK.AspNet.${VERSION}.nupkg`,
    `PermitSDK.AspNet.${VERSION}.snupkg`,
    'sbom.json',
  ];
  const write = () => {
    for (const file of files) writeFileSync(join(directory, file), `content of ${file}`);
    writeFileSync(join(directory, 'SHA256SUMS'), manifest);
  };
  const manifest = files.map((file) => `${sha256(`content of ${file}`)}  ${file}\n`).join('');
  const run = (digest = sha256(manifest)) =>
    spawnSync('bash', [join(SCRIPTS, 'check-files.sh'), directory, digest]).status;
  write();
  assert.equal(run(), 0);
  for (const digest of ['', 'none', `0${sha256(manifest)}`]) assert.notEqual(run(digest), 0);
  writeFileSync(join(directory, 'PermitSDK.AspNet.9.9.9.nupkg'), 'extra');
  assert.notEqual(run(), 0);
  rmSync(join(directory, 'PermitSDK.AspNet.9.9.9.nupkg'));
  rmSync(join(directory, 'sbom.json'));
  assert.notEqual(run(), 0);
  write();
  writeFileSync(join(directory, files[0] ?? ''), 'replaced');
  assert.notEqual(run(), 0);
  // A replaced artifact brings a list that fits its own files. The job output does not.
  const replaced = manifest.replace(/^\S+/u, sha256('replaced'));
  writeFileSync(join(directory, 'SHA256SUMS'), replaced);
  assert.notEqual(run(), 0);
  assert.equal(run(sha256(replaced)), 0);
});

test('packing records the hash of each file and refuses symbols that do not fit', (context) => {
  const folder = tempDirectory(context);
  const tools = join(folder, 'tools');
  mkdirSync(join(folder, 'scripts'));
  mkdirSync(join(folder, 'src'));
  writeFileSync(join(folder, 'scripts/check-package.sh'), '[[ -s $1 && $2 == "$EXPECTED" ]]\n');
  const lock = join(folder, 'src/packages.lock.json');
  writeFileSync(lock, '{"dependencies":{"net10.0":{}}}');
  // The stand-in writes a package only for the version that it was asked for.
  stub(
    tools,
    'dotnet',
    `if [[ $1 == msbuild ]]; then echo 1.9.0; exit; fi
[[ $1 == pack && $* == *--no-build* ]] || exit 1
[[ $* == *"-p:EnablePackageValidation=true"* ]] || exit 1
[[ $* == *"-p:PackageValidationBaselinePath=$RUNNER_TEMP/api-baseline.nupkg"* ]] || exit 1
while [[ $1 != -o ]]; do [[ $1 != -p:Version=* ]] || version=\${1#*=}; shift; done
cp "$FIXTURES/built.nupkg" "$2/PermitSDK.AspNet.$version.nupkg"
cp "$FIXTURES/built.snupkg" "$2/PermitSDK.AspNet.$version.snupkg"`,
  );
  const run = (version: string, symbols: Files = SYMBOLS) => {
    pack(join(folder, 'built.nupkg'), PACKAGE);
    pack(join(folder, 'built.snupkg'), symbols);
    rmSync(join(folder, 'nuget'), { recursive: true, force: true });
    const output = join(folder, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', [join(SCRIPTS, 'pack.sh')], {
      cwd: folder,
      encoding: 'utf8',
      env: {
        PATH: `${tools}:${process.env['PATH']}`,
        RUNNER_TEMP: folder,
        GITHUB_OUTPUT: output,
        FIXTURES: folder,
        RELEASE_VERSION: version,
        EXPECTED: version || '1.9.0',
      },
    });
    return { ...result, output: readFileSync(output, 'utf8') };
  };
  for (const version of ['', VERSION]) {
    const result = run(version);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const nuget = join(folder, 'nuget');
    const name = `PermitSDK.AspNet.${version || '1.9.0'}`;
    assert.deepEqual(
      readdirSync(nuget).toSorted(),
      [`${name}.nupkg`, `${name}.snupkg`, 'SHA256SUMS', 'sbom.json'].toSorted(),
    );
    const digest = sha256(readFileSync(join(nuget, 'SHA256SUMS')));
    assert.equal(result.output, `digest=${digest}\n`);
    assert.equal(
      spawnSync('bash', [join(SCRIPTS, 'check-files.sh'), nuget, digest]).status,
      0,
      'the hash list must cover every file',
    );
    const inventory = JSON.parse(readFileSync(join(nuget, 'sbom.json'), 'utf8'));
    assert.match(inventory.serialNumber, /^urn:uuid:/u);
    assert.equal(inventory.metadata.component.name, 'PermitSDK.AspNet');
    assert.equal(inventory.metadata.component.version, version || '1.9.0');
    // The middleware needs only the framework, so its list of dependencies may be empty.
    assert.deepEqual(inventory.components, []);
  }
  for (const symbols of [
    { 'PermitSDK.AspNet.nuspec': '<package/>' },
    { ...SYMBOLS, 'lib/net8.0/PermitSDK.AspNet.pdb': 'lines' },
  ]) {
    const result = run('', symbols);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /one symbol file for each/u);
    assert.equal(result.output, '');
  }
  for (const content of ['', '{"dependencies":{}}', '{"dependencies":{"net10.0":{"Json":{}}}}']) {
    writeFileSync(lock, content);
    const result = run('');
    assert.notEqual(result.status, 0, content);
    assert.equal(result.output, '');
  }
});

/** A package for some .NET versions. */
function packageFiles(majors: string[]): Files {
  const libraries = majors.flatMap((major) => [
    [`lib/net${major}.0/PermitSDK.AspNet.dll`, 'code'],
    [`lib/net${major}.0/PermitSDK.AspNet.xml`, 'help'],
  ]);
  return {
    'PermitSDK.AspNet.nuspec': `<package><metadata>
      <id>PermitSDK.AspNet</id><version>${VERSION}</version><readme>README.md</readme>
      <license type="file">LICENSE</license>
      <projectUrl>https://github.com/permitio/permit-aspnet</projectUrl>
      <repository type="git" url="https://github.com/permitio/permit-aspnet" />
      </metadata></package>`,
    'README.md': 'text',
    LICENSE: 'text',
    '_rels/.rels': '<Relationships/>',
    '[Content_Types].xml': '<Types/>',
    'package/services/metadata/core-properties/1.psmdcp': '<coreProperties/>',
    ...Object.fromEntries(libraries),
  };
}

test('the package holds a library and its help texts for each target', (context) => {
  const folder = tempDirectory(context);
  const archive = join(folder, 'built.nupkg');
  stub(folder, 'dotnet', 'echo "$TARGETS"');
  const run = (files: Files, targets: string) => {
    pack(archive, files);
    return spawnSync('bash', ['scripts/check-package.sh', archive, VERSION], {
      encoding: 'utf8',
      env: { PATH: `${folder}:${process.env['PATH']}`, TARGETS: targets },
    });
  };
  const good = packageFiles(['8', '10']);
  const manifest = good['PermitSDK.AspNet.nuspec'] ?? '';
  for (const [files, targets] of [
    [good, 'net8.0;net10.0'],
    [packageFiles(['10']), 'net10.0'],
  ] as const) {
    const result = run(files, targets);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.match(run(good, '').stderr, /names no target frameworks/u);
  for (const [files, message] of [
    [
      { 'lib/net8.0/PermitSDK.AspNet.xml': '' },
      /missing a nonempty lib\/net8\.0\/PermitSDK\.AspNet\.xml/u,
    ],
    [{ 'README.md': '' }, /missing a nonempty README\.md/u],
    [{ LICENSE: '' }, /missing a nonempty LICENSE/u],
    [{ 'lib/net9.0/PermitSDK.AspNet.dll': 'code' }, /Unexpected file .*net9\.0/u],
    [{ 'tools/install.ps1': 'code' }, /Unexpected file .*install\.ps1/u],
    [{ 'PermitSDK.AspNet.nuspec': manifest.replace(VERSION, '9.9.9') }, /metadata <version>/u],
  ] as [Files, RegExp][]) {
    const result = run({ ...good, ...files }, 'net8.0;net10.0');
    assert.equal(result.status, 1, String(message));
    assert.match(result.stderr, message);
  }
});

/** The files of a build, the stand-in for nuget.org, and the scripts that use them. */
async function publishing(context: TestContext) {
  const { nuget, env } = await startNuGet(context);
  const folder = tempDirectory(context);
  const tools = join(folder, 'tools');
  mkdirSync(join(folder, 'nuget'));
  const packageFile = join(folder, 'nuget', `PermitSDK.AspNet.${VERSION}.nupkg`);
  const symbolsFile = join(folder, 'nuget', `PermitSDK.AspNet.${VERSION}.snupkg`);
  const built = { package: pack(packageFile, PACKAGE), symbols: pack(symbolsFile, SYMBOLS) };
  stub(tools, 'sleep', 'echo "$1" >>"$RUNNER_TEMP/sleeps"');
  stub(tools, 'curl', 'echo "$*" >>"$RUNNER_TEMP/requests"; PATH=${PATH#*:} exec curl "$@"');
  stub(tools, 'gh', 'echo "$*" >>"$RUNNER_TEMP/attestations"; [[ -z ${NOT_ATTESTED:-} ]]');
  stub(tools, 'dotnet', '[[ $1 == nuget && $2 == verify && -s $3 && -z ${NOT_SIGNED:-} ]]');
  const run = (script: string, overrides: Record<string, string> = {}) =>
    runScript(join(SCRIPTS, script), {
      ...env,
      PATH: `${tools}:${process.env['PATH']}`,
      RUNNER_TEMP: folder,
      GITHUB_REPOSITORY: 'example/sdk',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_WORKFLOW_REF: `${WORKFLOW}@refs/tags/${VERSION}`,
      NUGET_API_KEY: API_KEY,
      RELEASE_VERSION: VERSION,
      ...overrides,
    });
  const lines = (file: string) => {
    try {
      return readFileSync(join(folder, file), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  return {
    nuget,
    built,
    publish: (overrides?: Record<string, string>) => run('publish-package.sh', overrides),
    verify: (overrides?: Record<string, string>) => run('verify-package.sh', overrides),
    pushed: () => nuget.pushes.map(({ path }) => path),
    waited: () => lines('sleeps').reduce((sum, seconds) => sum + Number(seconds), 0),
    attestations: () => lines('attestations'),
    requests: () => lines('requests'),
  };
}

const PACKAGE_PUSH = '/api/v2/package';
const SYMBOLS_PUSH = '/api/v2/symbolpackage';

test('a new version is pushed once, and then its symbols', async (context) => {
  const { nuget, built, publish, pushed, requests } = await publishing(context);
  const result = await publish();
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(pushed(), [PACKAGE_PUSH, SYMBOLS_PUSH]);
  assert.deepEqual(nuget.pushes[0]?.bytes, built.package);
  assert.deepEqual(nuget.pushes[1]?.bytes, built.symbols);
  assert.match(result.output, new RegExp(`::add-mask::${API_KEY}`, 'u'));
  // Other processes can read the arguments of a command.
  assert.ok(requests().some((request) => request.includes('--request PUT')));
  assert.ok(requests().every((request) => !request.includes(API_KEY)));
});

test('a rehearsal version or a missing key never reaches NuGet', async (context) => {
  const { publish, pushed } = await publishing(context);
  for (const version of ['1.2.3-rehearsal.42', '1.2.3-beta', 'v1.2.3', '']) {
    const result = await publish({ RELEASE_VERSION: version });
    assert.equal(result.status, 1);
    assert.match(result.output, /Only a release or a release candidate/u);
  }
  const result = await publish({ NUGET_API_KEY: '' });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /did not return a temporary key/u);
  assert.deepEqual(pushed(), []);
});

test('a rerun skips what NuGet already has with the same contents', async (context) => {
  const { nuget, publish, pushed } = await publishing(context);
  // The first attempt ended between the two pushes.
  nuget.published = PACKAGE;
  const partial = await publish();
  assert.equal(partial.status, 0, partial.output);
  assert.deepEqual(pushed(), [SYMBOLS_PUSH]);
  const complete = await publish();
  assert.equal(complete.status, 0, complete.output);
  assert.deepEqual(pushed(), [SYMBOLS_PUSH]);
});

test('a rerun stops when NuGet has other contents', async (context) => {
  for (const files of [
    { ...PACKAGE, 'lib/net10.0/PermitSDK.AspNet.dll': 'other code' },
    { ...PACKAGE, 'lib/net8.0/PermitSDK.AspNet.dll': 'code' },
    { ...PACKAGE, 'lib/.signature.p7s': 'hidden' },
    { 'PermitSDK.AspNet.nuspec': '<package/>' },
  ]) {
    const { nuget, publish, pushed } = await publishing(context);
    nuget.published = files;
    const result = await publish();
    assert.equal(result.status, 1, JSON.stringify(files));
    assert.match(result.output, /other contents/u);
    assert.deepEqual(pushed(), []);
  }
  const { nuget, publish, pushed } = await publishing(context);
  nuget.published = PACKAGE;
  nuget.symbols = { ...SYMBOLS, 'lib/net10.0/PermitSDK.AspNet.pdb': 'other lines' };
  const result = await publish();
  assert.equal(result.status, 1);
  assert.match(result.output, /other contents/u);
  assert.deepEqual(pushed(), []);
});

test('a rerun waits for an accepted version that NuGet does not list yet', async (context) => {
  const same = await publishing(context);
  same.nuget.published = PACKAGE;
  same.nuget.hiddenReads = 4;
  const accepted = await same.publish();
  assert.equal(accepted.status, 0, accepted.output);
  assert.equal(same.waited(), 3 * 15);
  assert.deepEqual(same.pushed(), [PACKAGE_PUSH, SYMBOLS_PUSH]);

  const other = await publishing(context);
  other.nuget.published = { ...PACKAGE, 'lib/net10.0/PermitSDK.AspNet.dll': 'other code' };
  other.nuget.hiddenReads = 4;
  const refused = await other.publish();
  assert.equal(refused.status, 1);
  assert.match(refused.output, /other contents/u);
  assert.deepEqual(other.pushed(), [PACKAGE_PUSH]);

  // NuGet also answers 409 while it still checks symbols that an earlier attempt pushed.
  const pending = await publishing(context);
  pending.nuget.published = PACKAGE;
  pending.nuget.answers[SYMBOLS_PUSH] = [404, 409];
  const checking = await pending.publish();
  assert.equal(checking.status, 0, checking.output);
});

test('a refused push or an unclear answer stops the release', async (context) => {
  for (const status of [400, 401, 403, 500]) {
    const { nuget, publish, pushed } = await publishing(context);
    nuget.answers['/api/v2/package'] = [status];
    const result = await publish();
    assert.equal(result.status, 1);
    assert.match(result.output, new RegExp(`NuGet answered ${status}`, 'u'));
    assert.deepEqual(pushed(), []);
  }
  // An outage must not look like a version that is still free.
  for (const [part, status] of [
    ['index.json', 503],
    [`permitsdk.aspnet.${VERSION}.nupkg`, 403],
    ['/api/v2/symbolpackage/PermitSDK.AspNet/', 403],
  ] as const) {
    const { nuget, publish, pushed } = await publishing(context);
    nuget.published = PACKAGE;
    nuget.answers[part] = Array.from({ length: 10 }, () => status);
    const result = await publish();
    assert.equal(result.status, 1, part);
    assert.match(result.output, /no clear answer/u);
    assert.deepEqual(pushed(), []);
  }
});

test('verification waits for the package and its symbols and compares both', async (context) => {
  const { nuget, verify, waited, attestations } = await publishing(context);
  nuget.published = PACKAGE;
  nuget.symbols = SYMBOLS;
  nuget.hiddenReads = 100;
  const result = await verify();
  assert.equal(result.status, 0, result.output);
  assert.equal(waited(), 100 * 15);
  const signer = `--signer-workflow ${WORKFLOW}`;
  for (const line of attestations()) {
    assert.ok(line.includes(`--source-digest ${'a'.repeat(40)} ${signer}`), line);
  }
  const kinds = attestations().map((line) => line.replace(/ --repo.*signer-workflow \S+/u, ''));
  assert.deepEqual(kinds, [
    `attestation verify PermitSDK.AspNet.${VERSION}.nupkg`,
    `attestation verify PermitSDK.AspNet.${VERSION}.snupkg`,
    `attestation verify PermitSDK.AspNet.${VERSION}.nupkg --predicate-type https://cyclonedx.org/bom`,
  ]);
});

test('verification fails for other contents or a missing proof', async (context) => {
  const cases: [Partial<{ published: Files; symbols: Files }>, Record<string, string>, RegExp][] = [
    [{ published: { ...PACKAGE, 'README.md': 'new' } }, {}, /other contents/u],
    [{ symbols: { 'PermitSDK.AspNet.nuspec': '<package/>' } }, {}, /other contents/u],
    [{}, { NOT_ATTESTED: 'yes' }, /^$/u],
    [{}, { NOT_SIGNED: 'yes' }, /^$/u],
  ];
  for (const [files, overrides, message] of cases) {
    const { nuget, verify } = await publishing(context);
    Object.assign(nuget, { published: PACKAGE, symbols: SYMBOLS, ...files });
    const result = await verify(overrides);
    assert.equal(result.status, 1);
    assert.match(result.output, message);
  }
});

test('a job that waits for NuGet gives up after 30 minutes', async (context) => {
  for (const [script, hiddenReads, message] of [
    ['publish', 1000, /did not list it within 30 minutes/u],
    ['verify', 1000, /has no version/u],
    ['verify', 0, /has no symbols/u],
  ] as const) {
    const never = await publishing(context);
    Object.assign(never.nuget, { published: PACKAGE, hiddenReads });
    const result = await never[script]();
    assert.equal(result.status, 1);
    assert.match(result.output, message);
    // 120 checks with 15 seconds between them.
    assert.equal(never.waited(), 119 * 15);
  }
});

test('customer projects get the tested library from the folder or from NuGet', (context) => {
  const folder = tempDirectory(context);
  const nuget = join(folder, 'nuget');
  mkdirSync(nuget);
  const libraries = [8, 10, 11].map((major) => [
    `lib/net${major}.0/PermitSDK.AspNet.dll`,
    'tested',
  ]);
  pack(join(nuget, `PermitSDK.AspNet.${VERSION}.nupkg`), Object.fromEntries(libraries));
  stub(
    join(folder, 'tools'),
    'dotnet',
    `case $1 in
msbuild)
  if [[ $* == *PackageVersion* ]]; then echo "$DECLARED"; exit; fi
  echo "$TARGETS"
  ;;
--list-sdks) printf '%s [/sdks]\\n' $SDKS ;;
new) cp ../nuget.config "$RUNNER_TEMP/used.config" ;;
build)
  mkdir -p "bin/Release/\${PWD##*/}"
  printf %s "$INSTALLED" >"bin/Release/\${PWD##*/}/PermitSDK.AspNet.dll"
  ;;
bin/*) echo "ran $1" ;;
esac`,
  );
  const run = (source: string[], overrides: Record<string, string> = {}) => {
    const result = spawnSync('bash', [join(SCRIPTS, 'consumer.sh'), ...source], {
      encoding: 'utf8',
      env: {
        PATH: `${join(folder, 'tools')}:${process.env['PATH']}`,
        RUNNER_TEMP: folder,
        RELEASE_VERSION: VERSION,
        TARGETS: 'net8.0;net10.0;net11.0',
        SDKS: '8.0.1 9.0.1 10.0.1 11.0.1',
        INSTALLED: 'tested',
        ...overrides,
      },
    });
    const config = readFileSync(join(folder, 'used.config'), 'utf8');
    const values = (pattern: RegExp) => [...config.matchAll(pattern)].map((match) => match[1]);
    return {
      status: result.status,
      runs: result.stdout.match(/^ran .*$/gmu)?.length,
      addresses: values(/ value="([^"]+)"/gu),
      patterns: values(/<package pattern="([^"]+)"/gu),
    };
  };
  const feed = 'https://api.nuget.org/v3/index.json';
  const tested = {
    status: 0,
    runs: 4,
    addresses: [feed, nuget],
    patterns: ['*', 'PermitSDK.AspNet'],
  };
  assert.deepEqual(run([nuget]), tested);
  // A pull request has no release version.
  assert.deepEqual(run([nuget], { RELEASE_VERSION: '', DECLARED: VERSION }), tested);
  // NuGet drops one of two sources with the same address, and the packages mapped to it.
  assert.deepEqual(run([]), { status: 0, runs: 4, addresses: [feed], patterns: ['*'] });
  assert.equal(run([nuget], { INSTALLED: 'other' }).status, 1);
  assert.equal(run([nuget], { SDKS: '9.0.1 10.0.1 11.0.1' }).status, 1);
  assert.equal(run([nuget], { SDKS: '8.0.1 10.0.1 11.0.1' }).status, 1);
  // Without a target, the script would test nothing and pass.
  assert.equal(run([nuget], { TARGETS: '' }).status, 1);
});

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  uses?: string;
  environment?: string;
  permissions?: Record<string, string>;
  'timeout-minutes'?: number;
  steps?: Step[];
}

const workflow = parse(readFileSync('.github/workflows/aspnet-sdk-publish.yml', 'utf8')) as {
  on: Record<string, unknown>;
  concurrency: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};
const { jobs } = workflow;
const PROJECT = readFileSync('src/PermitSDK.AspNet.csproj', 'utf8');

test('only an approved release can publish, and only the tested files', () => {
  const { on, concurrency, permissions } = workflow;
  assert.deepEqual(on, { release: { types: ['published'] }, workflow_dispatch: null });
  assert.deepEqual(permissions, { contents: 'read' });
  // A rehearsal must not hold up a release, and no waiting release may be dropped.
  assert.deepEqual(concurrency, {
    group: "${{ github.event_name == 'release' && 'nuget-release' || github.run_id }}",
    'cancel-in-progress': false,
    queue: 'max',
  });
  assert.deepEqual(Object.keys(jobs), [
    'validate',
    'build',
    'test-package',
    'publish',
    'verify',
    'notify',
  ]);
  const text = (name: string) => JSON.stringify(jobs[name]);
  assert.match(text('validate'), /check-release\.sh/u);
  assert.match(text('validate'), /check-environment\.sh release"/u);
  assert.equal(jobs['build']?.uses, './.github/workflows/build.yml');
  assert.equal(jobs['build'].needs, 'validate');

  // The policy on nuget.org names this file, so the login has to stay here.
  const { publish } = jobs;
  assert.ok(publish?.steps);
  assert.equal(publish.if, "github.event_name == 'release'");
  assert.deepEqual(publish.needs, ['validate', 'build', 'test-package']);
  assert.equal(publish.environment, 'release');
  const position = (pattern: RegExp) => {
    const index = publish.steps?.findIndex(({ uses, run }) => pattern.test(uses ?? run ?? ''));
    assert.notEqual(index, -1, String(pattern));
    return index ?? -1;
  };
  // GitHub creates a missing environment without protection, and a rerun of this job skips
  // validate. So the job checks its own protection before it does anything else.
  const order = [
    /^actions\/checkout@/u,
    /^bash \.github\/scripts\/check-environment\.sh release$/u,
    /^actions\/download-artifact@/u,
    /^bash \.github\/scripts\/check-files\.sh/u,
    /^actions\/attest@/u,
    /^NuGet\/login@/u,
    /^bash \.github\/scripts\/publish-package\.sh$/u,
  ].map((pattern) => position(pattern));
  assert.deepEqual(
    order,
    order.toSorted((a, b) => a - b),
  );
  assert.deepEqual(order.slice(0, 2), [0, 1]);
  // Nothing that restores, builds or installs code may run beside the credentials.
  assert.doesNotMatch(text('publish'), /dotnet |pnpm|consumer\.sh|setup-/u);

  for (const [name, job] of Object.entries(jobs)) {
    const approved = name === 'publish';
    assert.equal(job.environment !== undefined, approved, name);
    assert.equal(job.permissions?.['id-token'] === 'write', approved, name);
    assert.equal(job.permissions?.['attestations'] === 'write', approved, name);
    assert.equal(/NuGet\/login/u.test(text(name)), approved, name);
    assert.equal(/secrets\./u.test(text(name)), name === 'notify', name);
    // Each job that uses the files compares them with the hash that the build job reported.
    if (/download-artifact/u.test(text(name))) {
      assert.match(text(name), /"DIGEST":"\$\{\{ needs\.build\.outputs\.digest \}\}"/u);
      assert.match(text(name), /check-files\.sh \\"\$RUNNER_TEMP\/nuget\\" \\"\$DIGEST\\"/u);
    }
  }
});

test('every pull request installs its package in customer projects', () => {
  const build = parse(readFileSync('.github/workflows/build.yml', 'utf8')) as {
    jobs: Record<string, Job>;
  };
  const install = build.jobs['test']?.steps?.find(({ run }) => run?.includes('consumer.sh'));
  assert.equal(install?.run, 'bash .github/scripts/consumer.sh "$RUNNER_TEMP/nuget"');
  // A release does it in a job of its own.
  assert.equal(install.if, "inputs.version == ''");
});

test('customer projects run without secrets, on .NET 9 and every version of the package', () => {
  const setup = (name: string) =>
    jobs[name]?.steps?.find(({ uses }) => uses?.startsWith('actions/setup-dotnet@'))?.with;
  assert.deepEqual(jobs['test-package']?.permissions, { contents: 'read' });
  assert.doesNotMatch(JSON.stringify(jobs['test-package']), /secrets|github\.token|GH_TOKEN/u);
  assert.match(JSON.stringify(jobs['test-package']), /consumer\.sh \\"\$RUNNER_TEMP\/nuget\\"/u);
  assert.match(JSON.stringify(jobs['verify']), /consumer\.sh"/u);
  const targets = /<TargetFrameworks>([^<]+)</u.exec(PROJECT)?.[1]?.split(';');
  assert.ok(targets);
  const pinned = JSON.parse(readFileSync('global.json', 'utf8')).sdk.version;
  for (const name of ['test-package', 'verify']) {
    assert.equal(setup(name)?.['global-json-file'], 'global.json');
    const installed = `${String(setup(name)?.['dotnet-version'])}${pinned}`.split('\n');
    assert.deepEqual(
      new Set(installed.map((version) => `net${version.split('.')[0]}.0`)),
      new Set([...targets, 'net9.0']),
      name,
    );
  }
});

test('the jobs that wait for NuGet have more time than the wait', () => {
  for (const name of ['publish', 'verify']) {
    assert.ok((jobs[name]?.['timeout-minutes'] ?? 0) >= 45, name);
  }
});

test('every release attempt is reported, also a failed one', () => {
  const { notify } = jobs;
  assert.deepEqual(notify?.needs, ['validate', 'build', 'test-package', 'publish', 'verify']);
  assert.equal(notify.if, "${{ always() && github.event_name == 'release' }}");
  // The message must fit the workflow that released, but a rejected commit gets no secret.
  assert.equal(
    notify.steps?.[0]?.with?.['ref'],
    "${{ needs.validate.outputs.version && github.sha || 'refs/heads/main' }}",
  );
  const post = notify.steps.find(({ id }) => id === 'post');
  for (const name of notify.needs) {
    const variable = `${name.toUpperCase().replace('-', '_')}_RESULT`;
    assert.equal(post?.env?.[variable], `\${{ needs.${name}.result }}`);
  }
});

test('the project keeps its symbols and a build that can be repeated', () => {
  for (const property of [
    /<IncludeSymbols>true</u,
    /<SymbolPackageFormat>snupkg</u,
    /<ContinuousIntegrationBuild\s[^>]*GITHUB_ACTIONS[^>]*>true</u,
  ]) {
    assert.match(PROJECT, property);
  }
});
