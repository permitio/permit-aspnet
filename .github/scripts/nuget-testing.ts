// A stand-in for nuget.org that the real curl of the release scripts talks to over HTTPS.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

export const VERSION = '1.2.3-rc.1';
export const API_KEY = 'fixture-key';
const SIGNATURE = '.signature.p7s';

export type Files = Readonly<Record<string, string>>;
export const PACKAGE: Files = {
  'PermitSDK.AspNet.nuspec': '<package/>',
  'lib/net10.0/PermitSDK.AspNet.dll': 'code',
};
export const SYMBOLS: Files = {
  'PermitSDK.AspNet.nuspec': '<package/>',
  'lib/net10.0/PermitSDK.AspNet.pdb': 'lines',
};

export function tempDirectory(context: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'aspnet-release-'));
  context.after(() => rmSync(folder, { recursive: true }));
  return folder;
}

/** Put a command on the PATH folder `folder` that runs `body` in place of the real one. */
export function stub(folder: string, name: string, body: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, {
    mode: 0o700,
  });
}

/** Write a package with `files` to `path`. */
export function pack(path: string, files: Files): Buffer {
  const folder = mkdtempSync(join(dirname(path), 'pack-'));
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  rmSync(path, { force: true });
  execFileSync('zip', ['--quiet', '-X', '--recurse-paths', path, ...Object.keys(files)], {
    cwd: folder,
  });
  return readFileSync(path);
}

interface Push {
  readonly path: string;
  readonly bytes: Buffer;
}

export interface NuGet {
  /** The files of the published package, or null. nuget.org adds its signature to them. */
  published: Files | null;
  symbols: Files | null;
  /** Reads of the version list that still miss a version that was already pushed. */
  hiddenReads: number;
  /** Statuses that replace the next answers for a path that contains the key. */
  readonly answers: Record<string, number[]>;
  readonly pushes: Push[];
}

async function uploaded(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const boundary = /boundary=(\S+)/u.exec(request.headers['content-type'] ?? '')?.[1];
  if (boundary === undefined) return Buffer.alloc(0);
  return body.subarray(body.indexOf('\r\n\r\n') + 4, body.lastIndexOf(`\r\n--${boundary}--`));
}

/** Start the stand-in, and return the environment that leads the real curl to it. */
export async function startNuGet(context: TestContext) {
  const folder = tempDirectory(context);
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
  const hosts = ['api', 'www', 'globalcdn'].map((name) => `DNS:${name}.nuget.org`).join(',');
  const curve = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  const subject = ['-subj', '/CN=nuget.org', '-addext', `subjectAltName=${hosts}`];
  const output = ['-keyout', key, '-out', cert, '-days', '1'];
  execFileSync('openssl', ['req', '-x509', ...curve, ...subject, ...output], { stdio: 'pipe' });

  const nuget: NuGet = {
    published: null,
    symbols: null,
    hiddenReads: 0,
    answers: {},
    pushes: [],
  };
  const archive = (files: Files) => pack(join(folder, 'answer.zip'), files);
  const push = async (path: string, request: IncomingMessage): Promise<number> => {
    const bytes = await uploaded(request);
    nuget.pushes.push({ path, bytes });
    if (request.headers['x-nuget-apikey'] !== API_KEY) return 403;
    // nuget.org refuses a push without this header.
    if (request.headers['x-nuget-protocol-version'] !== '4.1.0') return 400;
    if (path.endsWith('/symbolpackage')) {
      if (nuget.published === null) return 404;
      nuget.symbols ??= SYMBOLS;
      return 201;
    }
    if (nuget.published !== null) return 409;
    nuget.published = PACKAGE;
    return 201;
  };
  const read = (host: string, path: string): [number, (Buffer | string)?] => {
    if (path === '/v3-flatcontainer/permitsdk.aspnet/index.json') {
      const listed = nuget.published !== null && nuget.hiddenReads <= 0;
      nuget.hiddenReads -= 1;
      return [200, JSON.stringify({ versions: ['1.2.2', ...(listed ? [VERSION] : [])] })];
    }
    if (
      path === `/v3-flatcontainer/permitsdk.aspnet/${VERSION}/permitsdk.aspnet.${VERSION}.nupkg`
    ) {
      return nuget.published
        ? [200, archive({ ...nuget.published, [SIGNATURE]: 'signature' })]
        : [404];
    }
    if (path === `/api/v2/symbolpackage/PermitSDK.AspNet/${VERSION}` && nuget.symbols) return [302];
    if (host.startsWith('globalcdn') && nuget.symbols) return [200, archive(nuget.symbols)];
    return [404];
  };
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    async (request, response) => {
      const { headers, method, url = '' } = request;
      const planned = Object.keys(nuget.answers).find((part) => url.includes(part));
      const status = planned === undefined ? undefined : nuget.answers[planned]?.shift();
      if (status !== undefined) {
        response.writeHead(status).end();
      } else if (method === 'PUT') {
        response.writeHead(await push(url, request)).end();
      } else {
        const [code, body] = read(headers.host ?? '', url);
        const target = `https://globalcdn.nuget.org/symbol-packages/permitsdk.aspnet.${VERSION}.snupkg`;
        response.writeHead(code, code === 302 ? { location: target } : {}).end(body);
      }
    },
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  context.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  writeFileSync(
    join(folder, '.curlrc'),
    `cacert = "${cert}"\nconnect-to = "::127.0.0.1:${port}"\nnoproxy = "*"\n`,
  );
  return { nuget, env: { CURL_HOME: folder } };
}

/** Run a script while the stand-in keeps answering, which spawnSync would prevent. */
export async function runScript(
  script: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ status: number; output: string }> {
  return new Promise((resolve) => {
    const child = execFile('bash', [script], { env: { ...env } }, (_error, stdout, stderr) => {
      resolve({ status: child.exitCode ?? -1, output: stdout + stderr });
    });
  });
}
