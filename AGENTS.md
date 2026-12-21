# Working on PermitSDK.AspNet

This community middleware is deprecated. Keep the status and
[maintained SDK](https://github.com/permitio/permit-dotnet) recommendation visible.
Preserve the public namespace and package ID, both `PermitSDK.AspNet`.

## Local checks

See [Contributing](CONTRIBUTING.md) for the SDK versions and hook installation.
Run these checks from the repository root.

```sh
dotnet tool restore
dotnet restore src/PermitSDK.AspNet.sln --locked-mode
dotnet build src/PermitSDK.AspNet.sln -c Release --no-restore -warnaserror
dotnet format src/PermitSDK.AspNet.sln --verify-no-changes --no-restore
dotnet test --project tests/PermitSDK.AspNet.Tests/PermitSDK.AspNet.Tests.csproj \
  -c Release --no-build
pnpm --dir .github/scripts test
.github/scripts/node_modules/.bin/prek run --all-files
```

- Test the middleware with local fixtures. Cover anonymous requests, missing claims, grants,
  denials and PDP failures. Keep user data, credentials and request bodies out of logs.
- Keep controllers and Minimal APIs consistent. Separate Permit checks must all succeed.
  Comma-separated actions are alternatives within a single check.
- Change the schema or generator settings in `src/NSwagConfiguration.nswag`, then run
  `./generate_openapi.sh`. Keep generated output in sync with the configuration.
- Review and commit lockfiles alongside dependency changes. Keep Node dependencies in
  `.github/scripts`. Use local notification previews and tests with synthetic data.
- For an existing application's 1.x to 2.0 upgrade, follow [MIGRATION.md](MIGRATION.md).
