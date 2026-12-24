import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parse } from 'yaml';
import { projects } from '#ci/nuget-audit.ts';

const ACTION = /^permitio\/actions\/slack-notify@[0-9a-f]{40}$/u;
const FOLDER = '.github/workflows';

/** The workflows that post to Slack, with the job and the secret that names the channel. */
const POSTS = {
  'aspnet-sdk-publish.yml': ['notify', 'PERMITIO_RND_SLACK_WEBHOOK_URL'],
  'security.yml': ['notify', 'PERMITIO_SECURITY_ALERTS_SLACK_WEBHOOK_URL'],
  'tests.yml': ['alert', 'PERMITIO_RND_SLACK_WEBHOOK_URL'],
} as const;

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}

interface Job {
  if?: string;
  needs?: string | string[];
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
}

function postOf(file: keyof typeof POSTS) {
  const workflow = parse(readFileSync(join(FOLDER, file), 'utf8')) as { jobs: Record<string, Job> };
  const [name, secret] = POSTS[file];
  const job = workflow.jobs[name];
  const steps = job?.steps ?? [];
  const [post, last] = steps.slice(-2);
  assert.ok(job && post && last);
  assert.match(post.uses ?? '', ACTION, `${file} does not end with the action and its backup`);
  const config = JSON.parse(post.with?.['config'] ?? '') as Record<string, unknown>;
  return {
    jobs: workflow.jobs,
    job,
    secret,
    needs: [job.needs ?? []].flat(),
    steps,
    post,
    last,
    config,
  };
}

/** Every string in a configuration, with the key that holds it. */
function strings(value: unknown, key = ''): [string, string][] {
  if (typeof value === 'string') return [[key, value]];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, inner]) => strings(inner, name));
}

test('only these workflows post to Slack', () => {
  const files = readdirSync(FOLDER).filter((file) =>
    /slack/iu.test(readFileSync(join(FOLDER, file), 'utf8')),
  );
  assert.deepEqual(files.toSorted(), Object.keys(POSTS));
});

for (const file of Object.keys(POSTS) as (keyof typeof POSTS)[]) {
  const { jobs, secret, needs, steps, post, last, config } = postOf(file);

  test(`${file} posts to its own channel and waits for the jobs it reports`, () => {
    assert.equal(post.if, '${{ always() }}');
    assert.equal(post.with?.['webhook-url'], `\${{ secrets.${secret} }}`);
    assert.equal(post.with?.['needs'], '${{ toJSON(needs) }}');
    // GitHub fills in an expression before the action reads the JSON, so it could change it.
    assert.doesNotMatch(post.with?.['config'] ?? '', /\$\{\{/u);
    // Only the last two steps get the webhook.
    assert.doesNotMatch(JSON.stringify(steps.slice(0, -2)), /secrets\./u);
    const secrets = JSON.stringify(steps).match(/secrets\.\w+/gu);
    assert.deepEqual(secrets, [`secrets.${secret}`, `secrets.${secret}`]);
  });

  test(`${file} configures only jobs, outputs and steps that exist`, () => {
    const ids = steps.flatMap(({ id }) => id ?? []);
    for (const [key, text] of strings(config)) {
      if (key === 'job') assert.ok(needs.includes(text), `job ${text}`);
      if (key === 'step') assert.ok(ids.includes(text), `step ${text}`);
      for (const [, name = '', output = ''] of text.matchAll(
        /\{needs\.([\w-]+)\.outputs\.([\w-]+)\}/gu,
      )) {
        assert.ok(needs.includes(name), text);
        assert.ok(Object.hasOwn(jobs[name]?.outputs ?? {}, output), text);
      }
      for (const [, step = ''] of text.matchAll(/\{steps\.([\w-]+)\./gu)) {
        assert.ok(ids.includes(step), text);
        assert.equal(post.with?.['steps'], '${{ toJSON(steps) }}');
      }
    }
  });

  test(`${file} still posts when GitHub could not start the action`, (context) => {
    assert.equal(last.if, `\${{ always() && steps.${post.id}.outputs.outcome == '' }}`);
    assert.equal(last.env?.['WEBHOOK'], `\${{ secrets.${secret} }}`);
    // Nothing escapes this text, so it must not hold a name from outside.
    assert.doesNotMatch(last.env?.['TEXT'] ?? '', /\$\{\{/u);
    const env = {
      WEBHOOK: 'https://hooks.example.com/test',
      RUN: 'https://github.com/example/sdk/actions/runs/123',
      TEXT: last.env?.['TEXT'] ?? '',
    };
    const folder = fakeCurl(context);
    const body = join(folder, 'body');
    const run = (code: string) => runStep(last, folder, { ...env, BODY: body, CURL_EXIT: code });
    assert.equal(run('0').status, 0);
    const { text } = JSON.parse(readFileSync(body, 'utf8')) as { text: string };
    assert.equal(text, `${env.TEXT} <${env.RUN}|View the run>`);
    assert.match(text, /^:rotating_light: .*permit-aspnet/u);
    const refused = run('22');
    assert.equal(refused.status, 22);
    assert.equal(refused.stderr, `url = "${env.WEBHOOK}"\n`);
  });
}

test('the CI alert reports every result of the gate on main that is not a success', () => {
  const { job, needs, post } = postOf('tests.yml');
  assert.deepEqual(needs, ['ci']);
  assert.equal(
    job.if,
    "always() && github.ref == 'refs/heads/main' && needs.ci.result != 'success'",
  );
  assert.deepEqual(job.permissions, {});
  assert.equal(post.with?.['if-no-webhook'], 'warn');
});

test('the security message covers every scan and each project of the solution', () => {
  const { job, needs, config } = postOf('security.yml');
  assert.equal(job.if, "${{ always() && github.ref == 'refs/heads/main' }}");
  const parts = config['parts'] as Record<string, string>[];
  assert.deepEqual(
    parts.flatMap((part) => part['job'] ?? []),
    needs,
  );
  assert.deepEqual(
    parts.find(({ format }) => format === 'nuget-audit')?.['projects']?.split(' '),
    projects,
  );
});

test('the release message lists every job of the release and runs no code of the tag', () => {
  const { job, needs, steps, config } = postOf('aspnet-sdk-publish.yml');
  assert.deepEqual(
    (config['jobs'] as { job: string }[]).map(({ job: name }) => name),
    needs,
  );
  assert.equal(steps.length, 2);
  assert.deepEqual(job.permissions, {});
});

/** A folder for PATH with a curl that saves the message and prints its config. */
function fakeCurl(context: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'slack-messages-'));
  context.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(
    join(folder, 'curl'),
    '#!/usr/bin/env bash\nset -euo pipefail\ncat >"$BODY"\ncat "${@: -1}" >&2\nexit "$CURL_EXIT"\n',
    { mode: 0o700 },
  );
  return folder;
}

function runStep(step: Step, folder: string, env: Record<string, string>) {
  assert.ok(step.run);
  return spawnSync('bash', ['--noprofile', '--norc', '-euo', 'pipefail', '-c', step.run], {
    encoding: 'utf8',
    env: { PATH: `${folder}:${process.env['PATH']}`, ...env },
  });
}
