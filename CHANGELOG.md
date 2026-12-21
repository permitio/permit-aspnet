# Changelog

This history covers [published NuGet packages](https://www.nuget.org/packages/PermitSDK.AspNet).
The middleware is deprecated. For new development, see the
[maintained .NET SDK](https://github.com/permitio/permit-dotnet).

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
