# Permit middleware for ASP.NET Core

> **Deprecated.** This unofficial integration was contributed by Matteo Bortolazzo and is
> no longer in active development. For new applications, use the
> [maintained Permit.io .NET SDK][sdk] and its [.NET quick start][guide].

This middleware asks a Permit policy decision point (PDP) whether a user can perform an
action on a resource. It supports ASP.NET Core Minimal APIs and MVC controllers. The
instructions below are for applications that already use this integration.

[NuGet][package] · [Upgrade][migration] · [Changelog][changes] · [Contributing][contributing]

## Install

The package requires .NET 8 or later. If you use an older version, [update to 2.0.2][migration].
From an ASP.NET Core application directory, run

```sh
dotnet add package PermitSDK.AspNet
```

## Protect a route

Suppose only users with permission to read an article should see it. Configure the
`article` resource and `read` action in Permit. Run a PDP for that environment. Use the
same user and resource keys in Permit and your application.

Set these values in the server's configuration. ASP.NET Core maps a double underscore in
an environment variable to a nested configuration key.

| Environment variable              | Purpose                                                  |
| --------------------------------- | -------------------------------------------------------- |
| `Permit__ApiKey`                  | Required. Set the environment key via a secret manager.  |
| `Permit__PdpUrl`                  | Defaults to `http://localhost:7766`. Use HTTPS remotely. |
| `Permit__DefaultTenant`           | Default tenant key. Defaults to `default`.               |
| `Permit__UseDefaultTenantIfEmpty` | Use the fallback if omitted. Defaults to `true`.         |

This `Program.cs` example uses cookie authentication. Keep your application's existing
authentication scheme and sign-in flow. The policy requires a nonempty `sub` claim from
the authenticated identity. Choose the trusted claim that holds your Permit user key.

```csharp
using Microsoft.AspNetCore.Authentication.Cookies;
using PermitSDK.AspNet;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie();
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("PermitUser", policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(context =>
            !string.IsNullOrWhiteSpace(context.User.FindFirst("sub")?.Value)));
builder.Services.AddPermit(builder.Configuration);

var app = builder.Build();
app.UseRouting();
app.UseAuthentication();
app.UseAuthorization();
app.UsePermit();

app.MapGet("/articles/{id}", (string id) => Results.Ok(new { id }))
    .RequireAuthorization("PermitUser")
    .RequirePermit("read", "article", check => check.ResourceKeyFromRoute = "id");

app.Run();
```

Start your application, then request the route using an authenticated session.

```sh
dotnet run
```

For `GET /articles/42`, the middleware checks whether the user can read article `42`.
An allowed request reaches the handler. A denied permission check returns HTTP 403.
The authentication scheme handles anonymous requests. The example does not create a login
endpoint. Routes without Permit metadata do not trigger a PDP check.

## Protect a controller

Register controllers with `builder.Services.AddControllers()` and map them with
`app.MapControllers()`. Use the same policy and middleware order as above.
This example uses a separate route so both examples can coexist.

```csharp
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PermitSDK.AspNet;

[ApiController]
[Route("editor/articles")]
[Authorize(Policy = "PermitUser")]
public class ArticlesController : ControllerBase
{
    [HttpGet("{id}")]
    [Permit("read,write", "article", ResourceKeyFromRoute = "id")]
    public IActionResult Get(string id) => Ok(new { id });
}
```

**Comma-separated actions mean OR.** In the controller above, either `read` or `write`
grants access. Use a comma without surrounding spaces. **Separate checks mean AND.**
Every controller and action attribute must pass. The same rule applies to multiple
`RequirePermit` calls on a Minimal API endpoint.

## Choose a resource, tenant and user

Choose one source for each value. For example, `TenantFromClaim = "organization_id"`
takes the tenant key from a claim. Validate that the requested resource belongs to the
authorized tenant. Never rely on an unverified client header to identify the tenant.

| Source                               | Resource option           | Tenant option        |
| ------------------------------------ | ------------------------- | -------------------- |
| Fixed value                          | `ResourceKey`             | `Tenant`             |
| Route parameter                      | `ResourceKeyFromRoute`    | `TenantFromRoute`    |
| Header                               | `ResourceKeyFromHeader`   | `TenantFromHeader`   |
| Query parameter                      | `ResourceKeyFromQuery`    | `TenantFromQuery`    |
| Claim                                | `ResourceKeyFromClaim`    | `TenantFromClaim`    |
| JSON body path, such as `article.id` | `ResourceKeyFromBody`     | `TenantFromBody`     |
| Custom provider                      | `ResourceKeyProviderType` | `TenantProviderType` |

Body paths can select a nested string or number.
`ResourceKeyFromBody = "article.id"` reads the ID from the nested `article` object.

The default user lookup tries `sub`, `ClaimTypes.NameIdentifier`, `fully_qualified_id`,
then the object identifier claim. If your identity contains more than one identifier,
make sure your policy and Permit use the same one.

For application-specific values, implement a [provider][providers] and set the corresponding
type in the endpoint options. Register providers with constructor dependencies in the
service collection using their concrete types.

- `IPermitValueProvider` returns a resource or tenant key.
- `IPermitValuesProvider` supplies a dictionary through `AttributesProviderType` or
  `ContextProviderType`.
- `IPermitUserKeyProvider` supplies the user through `PermitOptions.GlobalUserKeyProviderType`.

You can pass a `PermitOptions` instance directly to `AddPermit`. Its `BeforeSendCallbackAsync`
runs before each PDP request. Keep credentials and request bodies out of logs. To call the
PDP directly, inject `PermitSDK.AspNet.Services.PdpService`.

## Request handling

The middleware answers requests this way since version 2.0.1. Keep authentication and the
required user claim in your application policy.

| Middleware result                                | Response                                      |
| ------------------------------------------------ | --------------------------------------------- |
| No Permit metadata                               | Continue without calling providers or the PDP |
| No authenticated user key or custom provider key | HTTP 401                                      |
| Invalid resource or tenant data, or PDP denial   | HTTP 403                                      |
| PDP request failure or malformed PDP response    | HTTP 503                                      |
| All checks succeed                               | Continue to the endpoint                      |

The PDP base URL accepts HTTP or HTTPS and an optional path prefix. Leave credentials,
query parameters and fragments out of the URL. The client does not follow redirects.
It uses the proxy of the environment, but not for a PDP on `localhost` or another
loopback address.

## Test this repository

From a [source checkout][source], install the SDK in [global.json][global] and the runtimes of
.NET 8 and 10. The tests run on .NET 8, 10 and 11 without a Permit account or a live PDP.

```sh
dotnet restore src/PermitSDK.AspNet.sln --locked-mode
dotnet build src/PermitSDK.AspNet.sln -c Release --no-restore -warnaserror
dotnet test --project tests/PermitSDK.AspNet.Tests/PermitSDK.AspNet.Tests.csproj \
  -c Release --no-build
```

See [Contributing][contributing] for formatting and client generation. Report
vulnerabilities through the [security policy][security]. Licensed under [Apache 2.0][license].

[sdk]: https://github.com/permitio/permit-dotnet
[guide]: https://docs.permit.io/sdk/dotnet/quickstart-dotnet/
[package]: https://www.nuget.org/packages/PermitSDK.AspNet
[migration]: https://github.com/permitio/permit-aspnet/blob/main/MIGRATION.md
[changes]: https://github.com/permitio/permit-aspnet/blob/main/CHANGELOG.md
[contributing]: https://github.com/permitio/permit-aspnet/blob/main/CONTRIBUTING.md
[providers]: https://github.com/permitio/permit-aspnet/tree/main/src
[source]: https://github.com/permitio/permit-aspnet
[global]: https://github.com/permitio/permit-aspnet/blob/main/global.json
[security]: https://github.com/permitio/permit-aspnet/blob/main/SECURITY.md
[license]: https://github.com/permitio/permit-aspnet/blob/main/LICENSE
