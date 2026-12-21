# Upgrade an existing application from 1.x to 2.0

This guide covers the [published 2.0.0 package][version]. It remains deprecated.
For new applications, use the [maintained .NET SDK][sdk].

## ASPNET-2-01 · Update the target framework

Version 1.x targets .NET 6. Version 2.0.0 requires .NET 8 or later. Check the application,
test projects, SDK pin, build agents and deployment runtime. Upgrade the application to a
compatible framework and run the existing tests before changing the middleware.

## ASPNET-2-02 · Update the package reference

In each application using the middleware, update the existing `PermitSDK.AspNet` reference
to `2.0.0`. If you manage versions centrally, edit the corresponding `PackageVersion` in
`Directory.Packages.props`. Otherwise, from the application project you can run

```sh
dotnet add package PermitSDK.AspNet --version 2.0.0
```

Keep the existing `PermitSDK.AspNet` namespace, authentication setup and PDP configuration.
Review changes to any lockfiles.

## ASPNET-2-03 · Check action names and access decisions

Version 2.0 treats commas as separators between alternatives in `[Permit]` and
`RequirePermit`. Review action names containing commas against the application's policy.
Keep separate checks when all permissions are required.

- `[Permit("read", "article")]` and `[Permit("write", "article")]` on the same endpoint require
  **both** permissions.
- `[Permit("read,write", "article")]` allows a user with **either** permission.

Review middleware order and the required user claim against the [README](README.md).
Test a user who has neither permission, each permission separately and both together.
Include missing identity and tenant cases. Build the application and run its test suite
before deploying it.

[version]: https://www.nuget.org/packages/PermitSDK.AspNet/2.0.0
[sdk]: https://github.com/permitio/permit-dotnet
