# Upgrade an existing application to 2.0.2

This guide covers the [published 2.0.2 package][version]. It remains deprecated.
For new applications, use the [maintained .NET SDK][sdk].

From 1.x, follow every entry. From 2.0.0, only ASPNET-2-02, ASPNET-2-04
and ASPNET-2-05 apply. From 2.0.1, only ASPNET-2-02 and ASPNET-2-05 apply.

## ASPNET-2-01 · Update the target framework

Version 1.x targets .NET 6. Version 2.0 requires .NET 8 or later. Check the application,
test projects, SDK pin, build agents and deployment runtime. Upgrade the application to a
compatible framework and run the existing tests before changing the middleware.

## ASPNET-2-02 · Update the package reference

In each application using the middleware, update the existing `PermitSDK.AspNet` reference
to `2.0.2`. If you manage versions centrally, edit the corresponding `PackageVersion` in
`Directory.Packages.props`. Otherwise, from the application project you can run

```sh
dotnet add package PermitSDK.AspNet --version 2.0.2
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

## ASPNET-2-04 · Check the answers of protected endpoints

Since version 2.0.1, an endpoint with a Permit check runs only after every check has passed.
The README lists [the answers](README.md#request-handling). Check these points before you deploy.

- **Public endpoints.** A request without a user key gets HTTP 401. Remove the Permit check from
  an endpoint that anonymous users should reach.
- **Middleware order.** Call `UseAuthentication` before `UsePermit`, or the middleware sees no user.
- **Custom authentication.** The default user lookup skips an identity that is not authenticated.
  In .NET, `new ClaimsIdentity(claims)` is not authenticated. Pass an authentication type, as in
  `new ClaimsIdentity(claims, "MyScheme")`.
- **All checks count.** This includes `[Permit]` on a Minimal API handler and `RequirePermit` on
  `MapControllers()`. Make sure that your policy in Permit grants the access they ask for.
- **Failures.** Clients and monitoring get HTTP 503 when the PDP fails. An invalid resource or
  tenant gets HTTP 403.
- **Configuration.** The application stops at startup if the API key is blank or `PdpUrl` is not a
  plain HTTP or HTTPS address. If `PdpUrl` has a path, the requests now include all of it.

## ASPNET-2-05 · Check the proxy settings

Since version 2.0.2, requests to a PDP on `localhost` or another loopback address use no
proxy. The proxy settings of the environment still apply to a PDP on another host. A name such as
`pdp.localhost` counts as another host.

An API key with a line break, an unpaired quote or a comma still stops the application at
startup. `AddPermit` now throws an `ArgumentException` that does not contain the key.

[version]: https://www.nuget.org/packages/PermitSDK.AspNet/2.0.2
[sdk]: https://github.com/permitio/permit-dotnet
