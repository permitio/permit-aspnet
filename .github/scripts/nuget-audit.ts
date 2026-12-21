import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Finding } from '#ci/pnpm-audit.ts';
import { InputError } from '#ci/slack.ts';

const severities: readonly Finding['severity'][] = ['critical', 'high', 'moderate', 'low'];
const solution = readFileSync(new URL('../../src/PermitSDK.AspNet.sln', import.meta.url), 'utf8');
const projects = [...solution.matchAll(/^Project\(.+?\) = ".+?", "(.+?\.csproj)"/gmu)].map(
  (match) => basename((match[1] ?? '').replaceAll('\\', '/')),
);

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError('Expected an object in the NuGet audit report.');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InputError('The NuGet audit report contains a missing or empty field.');
  }
  return value;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new InputError('The NuGet audit report contains a missing or empty list.');
  }
  return value;
}

function advisories(value: unknown): Finding[] {
  const item = object(value);
  const name = `${text(item['id'])} ${text(item['resolvedVersion'])}`;
  return list(item['vulnerabilities']).map((entry) => {
    const advisory = object(entry);
    const level = text(advisory['severity']).toLowerCase();
    const severity = severities.find((candidate) => candidate === level);
    if (!severity) throw new InputError('Unknown NuGet advisory severity.');
    const url = text(advisory['advisoryurl']);
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
      throw new InputError('Expected a NuGet advisory URL.');
    }
    return { name, severity, id: basename(new URL(url).pathname) || url };
  });
}

/** Validate a complete solution scan and count a package advisory once across target frameworks. */
export function parseNuget(data: unknown): Finding[] {
  const report = object(data);
  if (
    report['version'] !== 1 ||
    report['parameters'] !== '--vulnerable --include-transitive' ||
    'error' in report ||
    'problems' in report
  ) {
    throw new InputError('Expected a complete NuGet scan with transitive dependencies.');
  }
  const expected = new Set(projects);
  const findings = new Map<string, Finding>();
  for (const entry of list(report['projects'])) {
    const project = object(entry);
    if (!expected.delete(basename(text(project['path']).replaceAll('\\', '/')))) {
      throw new InputError('Unexpected or duplicate project in the NuGet scan.');
    }
    // The CLI omits frameworks for a project without any findings.
    if (!('frameworks' in project)) continue;
    for (const target of list(project['frameworks'])) {
      const framework = object(target);
      text(framework['framework']);
      const dependencies = ['topLevelPackages', 'transitivePackages'].filter(
        (key) => key in framework,
      );
      if (dependencies.length === 0) {
        throw new InputError('NuGet reported a framework without packages.');
      }
      for (const key of dependencies) {
        for (const finding of list(framework[key]).flatMap((item) => advisories(item))) {
          findings.set(`${finding.name}/${finding.id}`, finding);
        }
      }
    }
  }
  if (expected.size > 0) {
    throw new InputError('NuGet did not scan every project in src/PermitSDK.AspNet.sln.');
  }
  return [...findings.values()].toSorted(
    (a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity),
  );
}

if (import.meta.main) {
  try {
    const [path] = process.argv.slice(2);
    if (!path) throw new InputError('Provide a NuGet report path.');
    const findings = parseNuget(JSON.parse(readFileSync(path, 'utf8')));
    console.log(`Scanned ${projects.length} projects. Found ${findings.length} NuGet advisories.`);
    if (findings.length > 0) {
      console.error('Check the transitive package report for affected NuGet versions.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof InputError ? error.message : 'Cannot read NuGet report.');
    process.exitCode = 2;
  }
}
