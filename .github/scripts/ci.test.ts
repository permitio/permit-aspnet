import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import { WEBHOOK } from '#ci/slack-testing.ts';

interface Job {
  name: string;
  uses?: string;
  if?: string;
  'timeout-minutes': number;
  steps: { run?: string }[];
}

interface Workflow {
  on: { pull_request: null; push: { branches: string[] } };
  permissions: { contents: string };
  jobs: Record<string, Job> & {
    ci: Job & { needs: string[] };
    alert: Job;
  };
}

const workflow = parse(readFileSync('.github/workflows/tests.yml', 'utf8')) as Workflow;
const { jobs } = workflow;

test('Dependabot checks the private tooling package and keeps Node types compatible', () => {
  const plan = parse(readFileSync('.github/dependabot.yml', 'utf8')) as {
    updates: { 'package-ecosystem': string; directory: string; ignore?: unknown[] }[];
  };
  const npm = plan.updates.filter((update) => update['package-ecosystem'] === 'npm');
  assert.deepEqual(
    npm.map(({ directory }) => directory),
    ['/'],
  );
  assert.deepEqual(npm[0]?.ignore, [
    { 'dependency-name': '@types/node', 'update-types': ['version-update:semver-major'] },
  ]);
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
    private: boolean;
    engines: { node: string };
    devDependencies: { '@types/node': string };
  };
  assert.equal(manifest.private, true);
  assert.equal(
    manifest.devDependencies['@types/node'].split('.')[0],
    manifest.engines.node.split('.')[0],
  );
});

test('CI protects every PR and requires every relevant job', () => {
  assert.deepEqual(workflow.on, { pull_request: null, push: { branches: ['main'] } });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  for (const job of Object.values(jobs)) {
    if (job.uses) {
      assert.equal(job.uses, './.github/workflows/build.yml');
    } else {
      assert.ok(job['timeout-minutes'] > 0);
    }
  }
  assert.equal(jobs.ci.name, 'CI');
  assert.equal(jobs.ci.if, 'always()');
  const gates = Object.keys(jobs).filter((name) => name !== 'ci' && name !== 'alert');
  assert.deepEqual(jobs.ci.needs.toSorted(), gates.toSorted());
});

test('a cancelled, failed or unexpectedly skipped check blocks CI', () => {
  const gate = jobs.ci.steps[0]?.run;
  assert.ok(gate);
  for (const event of ['pull_request', 'push']) {
    const results = Object.fromEntries(
      jobs.ci.needs.map((name) => [
        name,
        { result: name === 'review' && event === 'push' ? 'skipped' : 'success' },
      ]),
    );
    const run = (overrides: Record<string, { result: string }>): number | null =>
      spawnSync('bash', ['-euo', 'pipefail', '-c', gate], {
        env: { GITHUB_EVENT_NAME: event, RESULTS: JSON.stringify({ ...results, ...overrides }) },
      }).status;
    assert.equal(run({}), 0);
    for (const name of jobs.ci.needs) {
      for (const result of ['failure', 'cancelled', 'skipped']) {
        if (results[name]?.result !== result) {
          assert.equal(run({ [name]: { result } }), 1);
        }
      }
    }
  }
});

function tempDirectory(context: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'aspnet-ci-'));
  context.after(() => rmSync(folder, { recursive: true }));
  return folder;
}

test('a failed gate on main links the run, and a refused Slack post fails', (context) => {
  const alert = jobs.alert.steps[0]?.run;
  assert.ok(alert);
  const folder = tempDirectory(context);
  writeFileSync(join(folder, 'curl'), '#!/usr/bin/env bash\nset -euo pipefail\ncat\nexit 22\n', {
    mode: 0o700,
  });
  const run = (webhook: string) =>
    spawnSync('bash', ['-euo', 'pipefail', '-c', alert], {
      encoding: 'utf8',
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        WEBHOOK: webhook,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'example/sdk',
        GITHUB_RUN_ID: '123',
      },
    });
  const missing = run('');
  assert.equal(missing.status, 0);
  assert.match(missing.stdout, /notice/u);
  assert.equal(run('https://example.invalid').status, 1);
  const refused = run(WEBHOOK);
  assert.equal(refused.status, 22);
  assert.match(refused.stdout, /example\/sdk\/actions\/runs\/123/u);
});

test('an unverified Gitleaks download is rejected before extraction', (context) => {
  const folder = tempDirectory(context);
  writeFileSync(
    join(folder, 'curl'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho invalid > "$RUNNER_TEMP/gitleaks.tar.gz"\n',
    { mode: 0o700 },
  );
  const result = spawnSync('bash', ['.github/scripts/install-gitleaks.sh'], {
    encoding: 'utf8',
    env: { RUNNER_TEMP: folder, PATH: `${folder}:${process.env['PATH']}`, LC_ALL: 'C' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Gitleaks checksum mismatch/u);
});

test('Gitleaks rejects empty scans, failed git commands and findings', (context) => {
  const folder = tempDirectory(context);
  const scan = (message: string, code: number) => {
    writeFileSync(
      join(folder, 'gitleaks'),
      `#!/usr/bin/env bash\nset -euo pipefail\necho "${message}"\nexit ${code}\n`,
      { mode: 0o700 },
    );
    return spawnSync('bash', ['.github/scripts/scan-commits.sh'], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        RUNNER_TEMP: folder,
        SCAN_BASE: 'a'.repeat(40),
        SCAN_HEAD: 'b'.repeat(40),
      },
    }).status;
  };
  writeFileSync(
    join(folder, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
rev-parse) echo false ;;
rev-list) echo 1 ;;
cat-file) exit 0 ;;
*) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  assert.equal(scan('1 commits scanned.', 0), 0);
  assert.equal(scan('0 commits scanned.', 0), 2);
  assert.equal(scan('1 commits scanned. stderr is not empty', 0), 2);
  assert.equal(scan('1 commits scanned.', 10), 1);
  assert.equal(scan('1 commits scanned.', 127), 2);
});

test('release tags agree with main, package version and prerelease status', (context) => {
  const folder = tempDirectory(context);
  const sha = 'b'.repeat(40);
  writeFileSync(
    join(folder, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  rev-parse) echo "$GITHUB_SHA" ;;
  merge-base) test "$ANCESTOR" = true ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(folder, 'dotnet'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "$VERSION"\n',
    {
      mode: 0o700,
    },
  );
  const run = (tag: string, prerelease: boolean, version = tag, ancestor = true) =>
    spawnSync('bash', ['.github/scripts/check-release.sh'], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        GITHUB_SHA: sha,
        GITHUB_REF: `refs/tags/${tag}`,
        RELEASE_TAG: tag,
        RELEASE_PRERELEASE: String(prerelease),
        ANCESTOR: String(ancestor),
        VERSION: version,
      },
    }).status;
  assert.equal(run('1.2.3', false), 0);
  assert.equal(run('1.2.3-rc.1', true), 0);
  assert.equal(run('1.2.3-rc.1', false), 1);
  assert.equal(run('1.2.3', true), 1);
  assert.equal(run('1.2.3', false, '1.2.2'), 1);
  assert.equal(run('1.2.3', false, '1.2.3', false), 1);
  for (const tag of ['1.2', 'v1.2.3', '01.2.3', '1.2.3/../abc']) {
    assert.equal(run(tag, false), 1);
  }
});

test('both runtimes must run all offline tests and cover changed SDK lines', (context) => {
  const folder = tempDirectory(context);
  writeFileSync(
    join(folder, 'git'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "+++ src/Api.cs"\necho "@@ -0,0 +2 @@"\n',
    { mode: 0o700 },
  );
  const run = () =>
    spawnSync('bash', ['.github/scripts/check-tests.sh', folder], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        GITHUB_EVENT_NAME: 'pull_request',
        COVERAGE_BASE: 'a'.repeat(40),
      },
    }).status;
  const report = (
    runtime: string,
    total: number,
    passed: number,
    hits: number,
    name = 'PermitSDK.AspNet',
  ) => {
    const directory = join(folder, runtime);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, `PermitSDK.AspNet.Tests_${runtime}_x64.trx`),
      `<TestRun><ResultSummary>
        <Counters total="${total}" passed="${passed}"/>
      </ResultSummary></TestRun>`,
    );
    writeFileSync(
      join(directory, 'coverage.cobertura.1.xml'),
      `<coverage><packages><package name="${name}"><classes><class filename="Api.cs"><lines>
         <line number="1" hits="1"/>
         <line number="2" hits="${hits}"/>
       </lines></class></classes></package></packages></coverage>`,
    );
  };
  report('net10.0', 3, 3, 1);
  assert.equal(run(), 1);
  report('net11.0', 0, 0, 1);
  assert.equal(run(), 1);
  report('net11.0', 2, 1, 1);
  assert.equal(run(), 1);
  report('net11.0', 2, 2, 0);
  assert.equal(run(), 1);
  report('net11.0', 2, 2, 1, 'Unrelated.Assembly');
  assert.equal(run(), 1);
  report('net11.0', 2, 2, 1);
  assert.equal(run(), 0);
});

test('only the verified release artifact can use NuGet trusted publishing', (context) => {
  const release = parse(readFileSync('.github/workflows/aspnet-sdk-publish.yml', 'utf8')) as {
    on: { release: { types: string[] } };
    jobs: {
      build: { uses: string };
      publish: {
        needs: string;
        environment: string;
        permissions: Record<string, string>;
        steps: { uses?: string; run?: string }[];
      };
    };
  };
  const { publish } = release.jobs;
  assert.deepEqual(release.on, { release: { types: ['published'] } });
  assert.equal(release.jobs.build.uses, './.github/workflows/build.yml');
  assert.equal(publish.needs, 'build');
  assert.equal(publish.environment, 'release');
  assert.equal(publish.permissions['id-token'], 'write');
  assert.ok(!publish.steps.some((step) => step.uses?.startsWith('actions/checkout@')));
  assert.ok(publish.steps.some((step) => step.uses?.startsWith('NuGet/login@')));
  assert.doesNotMatch(JSON.stringify(publish), /secrets\./u);
  const push = publish.steps.at(-1)?.run;
  assert.ok(push);
  const folder = tempDirectory(context);
  writeFileSync(
    join(folder, 'curl'),
    `#!/usr/bin/env bash
set -euo pipefail
[[ $* != *"$NUGET_API_KEY"* ]]
[[ $(cat) == "X-NuGet-ApiKey: $NUGET_API_KEY" ]]
[[ $* == *"package=@PermitSDK.AspNet.$RELEASE_TAG.nupkg"* ]]
printf '%s' "$STATUS"
`,
    { mode: 0o700 },
  );
  const run = (status: string, key = 'fixture') =>
    spawnSync('bash', ['-euo', 'pipefail', '-c', push], {
      env: {
        PATH: `${folder}:${process.env['PATH']}`,
        NUGET_API_KEY: key,
        NUGET_PUSH: 'https://example.invalid',
        RELEASE_TAG: '1.2.3',
        STATUS: status,
      },
    }).status;
  assert.equal(run('201'), 0);
  assert.equal(run('202'), 0);
  assert.equal(run('201', ''), 1);
  for (const status of ['302', '401', '409', '500']) {
    assert.equal(run(status), 1);
  }
});

test('a framework-only SDK can ship an empty inventory but a missing lock must fail', (context) => {
  const folder = tempDirectory(context);
  mkdirSync(join(folder, 'src'));
  mkdirSync(join(folder, 'scripts'));
  writeFileSync(
    join(folder, 'dotnet'),
    `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  msbuild) echo 1.2.3 ;;
  pack)
    [[ $* == *"-p:EnablePackageValidation=true"* ]]
    [[ $* == *"-p:PackageValidationBaselinePath=$RUNNER_TEMP/api-baseline.nupkg"* ]]
    touch "$RUNNER_TEMP/nuget/PermitSDK.AspNet.1.2.3.nupkg"
    ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(folder, 'scripts', 'check-package.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\ntest -f "$1" && test "$2" = 1.2.3\n',
  );
  const run = () =>
    spawnSync('bash', [join(import.meta.dirname, 'pack.sh')], {
      cwd: folder,
      env: { PATH: `${folder}:${process.env['PATH']}`, RUNNER_TEMP: folder },
    }).status;
  assert.notEqual(run(), 0);
  const lock = join(folder, 'src', 'packages.lock.json');
  writeFileSync(lock, '{"dependencies":{}}');
  assert.notEqual(run(), 0);
  writeFileSync(lock, '{"dependencies":{"net10.0":{"Package":{}}}}');
  assert.notEqual(run(), 0);
  writeFileSync(lock, '{"dependencies":{"net10.0":{}}}');
  assert.equal(run(), 0);
  const inventory = JSON.parse(readFileSync(join(folder, 'nuget', 'sbom.json'), 'utf8')) as {
    serialNumber: string;
    metadata: { component: { name: string; version: string } };
    components: unknown[];
  };
  assert.match(inventory.serialNumber, /^urn:uuid:/u);
  assert.equal(inventory.metadata.component.name, 'PermitSDK.AspNet');
  assert.equal(inventory.metadata.component.version, '1.2.3');
  assert.deepEqual(inventory.components, []);
});

test('reject a substituted baseline before package validation', (context) => {
  const folder = tempDirectory(context);
  writeFileSync(
    join(folder, 'curl'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho invalid > "$RUNNER_TEMP/api-baseline.nupkg"\n',
    { mode: 0o700 },
  );
  const result = spawnSync('bash', ['.github/scripts/fetch-baseline.sh'], {
    encoding: 'utf8',
    env: { RUNNER_TEMP: folder, PATH: `${folder}:${process.env['PATH']}` },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /API baseline checksum mismatch/u);
});
