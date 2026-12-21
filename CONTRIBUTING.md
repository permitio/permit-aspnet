# Contributing to the ASP.NET Core middleware

Use the .NET SDK pinned in [global.json](global.json) alongside .NET SDK 10.0.405.
The library targets .NET 8, 10 and 11. The test project runs on .NET 10 and 11.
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

The private project in `.github/scripts` contains the workflow and hook tools. Install the
Node.js and pnpm versions pinned in its [package.json](.github/scripts/package.json).
The notification tests also use Bash and `jq`. Run the hook commands from the repository root.

```sh
pnpm --dir .github/scripts audit --audit-level=low
pnpm --dir .github/scripts install --frozen-lockfile --ignore-scripts
.github/scripts/node_modules/.bin/prek install
.github/scripts/node_modules/.bin/prek run --all-files
pnpm --dir .github/scripts test
```

The hooks check formatting, lint, types, lockfile consistency, workflows, shell scripts,
spelling and secrets. The weekly scan checks NuGet and pnpm dependencies, Git history and the
Dependabot queue. Run `node .github/scripts/slack-previews.ts` to render notification examples
locally. The previews use synthetic data and a mock webhook and stay in the ignored
`.github/scripts/slack-previews/` directory.

## Check package compatibility

CI compares the public API with the published 2.0.0 package. To run the same check locally
after building in Release mode, use Bash with `curl`, `sha256sum`, `jq`, `unzip` and Node.js.
The scripts check the reference package's checksum and signature before comparing the APIs.

```sh
export RUNNER_TEMP="$(mktemp -d)"
bash .github/scripts/fetch-baseline.sh
bash .github/scripts/pack.sh
```

The package and dependency inventory stay in `$RUNNER_TEMP/nuget`. Neither script publishes.

## Pull requests

Open a pull request against `main` with the behavior change, tests and any compatibility
considerations. Add or update tests and examples for public API changes. CI checks both
test targets and requires at least 70% coverage of changed executable lines in handwritten
middleware code. Use the [security policy](SECURITY.md) for vulnerability reports.

## Publishing to NuGet

Merging to `main` runs checks. A published GitHub release triggers
[the publishing workflow](.github/workflows/aspnet-sdk-publish.yml).

Before publishing, the package owner must configure a NuGet trusted publishing policy for
`permitio/permit-aspnet`, workflow `aspnet-sdk-publish.yml` and environment `release`.
Set the GitHub Actions variable `NUGET_USER` to the associated NuGet username. The publish
job uses GitHub OIDC to obtain a short-lived credential.

A release tag must reference a commit on `main` and match `PackageVersion` in
`src/PermitSDK.AspNet.csproj`. Use a numeric version such as `1.2.3` or mark a tag such
as `1.2.3-rc.1` as a prerelease. Keep the
[changelog](CHANGELOG.md) aligned with published versions.

The workflow builds and tests the middleware, attests the package, publishes it and verifies
the NuGet signature and package contents. If publishing or verification fails, check
[the registry](https://www.nuget.org/packages/PermitSDK.AspNet) before retrying.
