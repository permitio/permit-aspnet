# Changelog

This history covers [published NuGet packages](https://www.nuget.org/packages/PermitSDK.AspNet).
The middleware is deprecated. For new development, see the
[maintained .NET SDK](https://github.com/permitio/permit-dotnet).

## [2.0.2](https://www.nuget.org/packages/PermitSDK.AspNet/2.0.2)

Update from 2.0.1 to this version. Your code still compiles. See
[ASPNET-2-05](MIGRATION.md#aspnet-2-05--check-the-proxy-settings).

### Changed

- Requests to a PDP on `localhost` or another loopback address use no proxy.
- `AddPermit` throws `ArgumentException` if the API key has a line break, an unpaired quote or a
  comma. The exception does not contain the key. Before, `UsePermit` threw `FormatException`.

## [2.0.1](https://www.nuget.org/packages/PermitSDK.AspNet/2.0.1)

Update from 2.0.0 to this version. Your code still compiles, but some requests get another
answer. Follow [ASPNET-2-04](MIGRATION.md#aspnet-2-04--check-the-answers-of-protected-endpoints)
before you deploy it.

### Security

In versions before 2.0.1, an endpoint with a Permit check can run although no check allowed it.
Update every application that uses one of them.

- **All versions before 2.0.1:** if a request has no user key, the endpoint runs and the middleware
  does not ask the PDP. This happens for an anonymous request, for a signed-in user without a
  supported claim, and when your `GlobalUserKeyProviderType` returns `null` or throws an exception.
- **All versions before 2.0.1:** the default user lookup accepts the claims of an identity that is
  not authenticated.
- **Only 2.0.0:** `[Permit]` on a Minimal API handler and `RequirePermit` on mapped controllers are
  ignored, so these endpoints run for every user.
- **Only 1.0.0 and 1.1.0:** requests share the resource key. A check can use the key of an earlier
  request. After a request without its resource key, protected endpoints answer HTTP 500 until the
  application restarts.

The [security advisory](https://github.com/permitio/permit-aspnet/security/advisories/GHSA-f8m9-hch8-gwxj)
says how to check your application, and what to do if you can't update yet.

### Changed

- An endpoint with a Permit check answers HTTP 401 if the request has no user key.
- The default user lookup reads claims only from an authenticated identity.
- An endpoint runs only after all its Permit checks have passed, `[Permit]` on a Minimal API handler
  and `RequirePermit` on mapped controllers included.
- An endpoint answers HTTP 503 if the PDP cannot be reached, fails or sends an invalid answer.
- An endpoint answers HTTP 403 if a configured resource key or tenant is empty, or if its header or
  query parameter appears more than once. A body path selects only a string or a number.
- `AddPermit` throws an exception if the API key is blank or `PdpUrl` is not an HTTP or HTTPS
  address. The address cannot contain credentials, a query or a fragment.
- Requests to the PDP follow no redirects, keep no cookies and end when the client disconnects.
- The middleware logs the type of a PDP or provider error without its message. It no longer logs the
  reason that the PDP gives for a decision.

### Fixed

- `PdpUrl` keeps its whole path, with or without a slash at the end.
- Spaces around the commas in a list of actions are ignored.
- A body that is not valid JSON gets HTTP 403 instead of an exception.

### Added

- Builds for .NET 10 and 11 beside .NET 8.
- Debugging symbols on nuget.org.

## [2.0.0](https://www.nuget.org/packages/PermitSDK.AspNet/2.0.0)

- Moved the library from .NET 6 to .NET 8.
- Added alternatives within a permission check using a comma-separated action list.
  See [Upgrading from 1.x](MIGRATION.md).

## [1.2.0](https://www.nuget.org/packages/PermitSDK.AspNet/1.2.0)

- Added a callback before each PDP request.
- Fixed service resolution for custom providers.

## [1.1.2](https://www.nuget.org/packages/PermitSDK.AspNet/1.1.2)

- Fixed reuse of the resource input builder across checks.

## [1.1.0](https://www.nuget.org/packages/PermitSDK.AspNet/1.1.0)

- Expanded the set of claims the middleware checks for a user identifier.

## [1.0.0](https://www.nuget.org/packages/PermitSDK.AspNet/1.0.0)

- Published the ASP.NET Core middleware for .NET 6.
