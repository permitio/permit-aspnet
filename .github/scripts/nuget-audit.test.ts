import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseNuget } from '#ci/nuget-audit.ts';
import { InputError } from '#ci/slack.ts';

const fixtures = join(import.meta.dirname, 'testdata', 'security-slack');
const clean = JSON.parse(readFileSync(join(fixtures, 'nuget-clean.json'), 'utf8'));
const alert = JSON.parse(readFileSync(join(fixtures, 'nuget-alert.json'), 'utf8'));

test('a successful audit names every project, including those without vulnerable packages', () => {
  assert.deepEqual(parseNuget(clean), []);
});

test('duplicate direct and transitive package advisories count once across frameworks', () => {
  const report = structuredClone(alert);
  const [, { frameworks }] = report.projects;
  frameworks.push({ framework: 'net11.0', topLevelPackages: frameworks[0].transitivePackages });
  assert.deepEqual(parseNuget(report), [
    { name: 'Example.Client 1.0.0', severity: 'high', id: 'GHSA-demo' },
  ]);
});

test('reject partial reports and malformed package advisories', () => {
  const [dependency] = alert.projects[1].frameworks[0].transitivePackages;
  const [first] = dependency.vulnerabilities;
  const invalid = [
    null,
    {},
    { ...clean, version: 2 },
    { ...clean, parameters: '--vulnerable' },
    { ...clean, problems: ['failed'] },
    { ...clean, error: {} },
    { ...clean, projects: clean.projects.slice(1) },
    { ...clean, projects: [...clean.projects, clean.projects[0]] },
    { ...clean, projects: [{ ...clean.projects[0], frameworks: [] }] },
    { ...clean, projects: [{ ...clean.projects[0], frameworks: [{ framework: 'net10.0' }] }] },
  ];
  for (const entry of [
    {},
    { ...dependency, id: '' },
    { ...dependency, vulnerabilities: [] },
    { ...dependency, vulnerabilities: [{ ...first, severity: 'Not known' }] },
    { ...dependency, vulnerabilities: [{ ...first, advisoryurl: 'http://example.invalid' }] },
  ]) {
    const report = structuredClone(alert);
    report.projects[1].frameworks[0].transitivePackages = [entry];
    invalid.push(report);
  }
  for (const data of invalid) assert.throws(() => parseNuget(data), InputError);
});

test('CLI distinguishes a clean report, findings and incomplete scans', () => {
  for (const [file, status] of [
    ['nuget-clean.json', 0],
    ['nuget-alert.json', 1],
    ['unreadable.json', 2],
    ['missing', 2],
  ] as const) {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'nuget-audit.ts'), join(fixtures, file)],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, status, run.stderr);
    assert.doesNotMatch(run.stdout + run.stderr, /planted|GHSA-demo|Example.Client/u);
  }
});
