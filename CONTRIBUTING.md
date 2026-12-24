# Contributing to the ASP.NET Core middleware

Use the .NET SDK pinned in [global.json](global.json) alongside .NET SDKs 8.0.428 and 10.0.405.
The library targets .NET 8, 10 and 11, and the test project runs on each of them.
Run commands from the repository root.

## Build and test locally

```sh
dotnet tool restore
dotnet restore src/PermitSDK.AspNet.sln --locked-mode
dotnet build src/PermitSDK.AspNet.sln -c Release --no-restore -warnaserror
dotnet format src/PermitSDK.AspNet.sln --verify-no-changes --no-restore
dotnet test --project tests/PermitSDK.AspNet.Tests/PermitSDK.AspNet.Tests.csproj \
  -c Release --no-build
dotnet package list --project src/PermitSDK.AspNet.sln --vulnerable --include-transitive \
  --no-restore --format json
```

The tests use local fixtures and require no credentials or Permit account.
To apply formatting, run `dotnet format src/PermitSDK.AspNet.sln --no-restore`.
After a dependency change, run `dotnet restore src/PermitSDK.AspNet.sln --force-evaluate`.
Review the generated `packages.lock.json` files and commit them with the project changes.

## Regenerate the PDP client

The NSwag configuration in `src/NSwagConfiguration.nswag` embeds the schema.
After `dotnet tool restore`, generate the client locally with Bash.

```sh
./generate_openapi.sh
git diff -- src/Services/PdpService.cs src/Services/PdpService.Contracts.cs
```

Keep changes to the schema, generator configuration and generated C# together. Use partial
classes for handwritten behavior so regeneration preserves it.

## Workflow tools and Git hooks

The private [package.json](package.json) at the repository root declares the workflow
and hook tools so Dependabot can check them. Install its pinned Node.js and pnpm versions.
Keep `@types/node` on the same major version as Node.js when updating the runtime.
The notification tests also use Bash and `jq`. Run the hook commands from the repository root.

```sh
pnpm audit --audit-level=low
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec prek install
pnpm exec prek run --all-files
pnpm test
```

The hooks check formatting, lint, types, lockfile consistency, workflows, shell scripts,
spelling and secrets. The weekly scan checks NuGet and pnpm dependencies, Git history and the
Dependabot queue.

The workflows post to Slack with the shared action `slack-notify` of
[permitio/actions](https://github.com/permitio/actions). The `config` of the step says what the
message reports. The one of the weekly scan also names each project of
`src/PermitSDK.AspNet.sln`, so add a new project there. With `dry-run: true` the action posts
nothing and has the message in its output `payload`. Never print the payload of the weekly scan,
because the logs of this repository are public.

## Check package compatibility

CI compares the public API with the published 2.0.0 package. To run the same check locally
after building in Release mode, use Bash with `curl`, `sha256sum`, `jq`, `unzip` and Node.js.
The scripts check the reference package's checksum and signature before comparing the APIs.

```sh
export RUNNER_TEMP="$(mktemp -d)"
bash .github/scripts/fetch-baseline.sh
GITHUB_OUTPUT="$RUNNER_TEMP/output" bash .github/scripts/pack.sh
```

The package and dependency inventory stay in `$RUNNER_TEMP/nuget`. Neither script publishes.
CI also installs that package in new applications on .NET 8, 9, 10 and 11. With those SDKs
installed, run `bash .github/scripts/consumer.sh "$RUNNER_TEMP/nuget"` to do the same.

## Pull requests

Open a pull request against `main` with the behavior change, tests and any compatibility
considerations. Add or update tests and examples for public API changes. CI runs the tests on
.NET 8, 10 and 11. On .NET 10 and 11 it requires at least 70% coverage of changed executable
lines in handwritten middleware code. Use the [security policy](SECURITY.md) for vulnerability
reports.

## Publishing to NuGet

Merging to `main` runs checks and publishes nothing. A published GitHub release starts the release
workflow, and a person approves it. [Publishing the middleware](PUBLISHING.md) describes how to
prepare, rehearse, release and rerun, and what to check afterwards.
