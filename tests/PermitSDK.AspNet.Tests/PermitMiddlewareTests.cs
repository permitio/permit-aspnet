using System.Reflection;
using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PermitSDK.AspNet.Services;

namespace PermitSDK.AspNet.Tests;

public class PermitMiddlewareTests(LoopbackServers servers) : IClassFixture<LoopbackServers>
{
    [Theory]
    [InlineData("public", 200)]
    [InlineData("read", 401)]
    [InlineData("read?identity=unsigned", 401)]
    [InlineData("read?identity=empty", 401)]
    [InlineData("read?identity=unknown", 401)]
    [InlineData("read?identity=sub", 200)]
    [InlineData("read?identity=object", 200)]
    [InlineData("read?identity=qualified", 200)]
    [InlineData("read?identity=name", 200)]
    [InlineData("write?identity=sub", 403)]
    [InlineData("either?identity=sub", 200)]
    [InlineData("neither?identity=sub", 403)]
    [InlineData("both?identity=sub", 403)]
    [InlineData("invalid-action?identity=sub", 403)]
    [InlineData("invalid-type?identity=sub", 403)]
    [InlineData("attribute", 401)]
    [InlineData("attribute?identity=sub", 200)]
    [InlineData("mapped", 401)]
    [InlineData("mapped?identity=sub", 200)]
    [InlineData("controller/read", 401)]
    [InlineData("controller/read?identity=sub", 200)]
    [InlineData("controller/write?identity=sub", 403)]
    [InlineData("controller/repeated?identity=sub", 200)]
    [InlineData("controller/either?identity=sub", 200)]
    [InlineData("controller/neither?identity=sub", 403)]
    [InlineData("controller/denied?identity=sub", 403)]
    [InlineData("tenant?identity=sub", 403)]
    [InlineData("tenant?identity=sub&org=", 403)]
    [InlineData("tenant?identity=sub&org=default&org=other", 403)]
    [InlineData("tenant?identity=sub&org=default", 200)]
    [InlineData("resource/deny?identity=sub", 403)]
    [InlineData("resource/missing?identity=sub", 403)]
    [InlineData("resource/error?identity=sub", 503)]
    [InlineData("resource/rejected?identity=sub", 503)]
    [InlineData("resource/null?identity=sub", 503)]
    [InlineData("resource/invalid?identity=sub", 503)]
    [InlineData("resource/redirect?identity=sub", 503)]
    public async Task EnforcesPoliciesBeforeInvokingTheEndpoint(string path, int expected)
    {
        using var response = await servers.Client.GetAsync(
            path, TestContext.Current.CancellationToken);
        Assert.Equal(expected, (int)response.StatusCode);
        var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Equal(expected == 200 ? "endpoint" : string.Empty, body);
    }

    [Theory]
    [InlineData("""{"doc":{"id":"123"},"org":"default"}""", 200)]
    [InlineData("""{"doc":{"id":123},"org":"default"}""", 200)]
    [InlineData("""{"doc":{"id":"123"}}""", 403)]
    [InlineData("""{"doc":null}""", 403)]
    [InlineData("""{"doc":3}""", 403)]
    [InlineData("""{"doc":{"id":""}}""", 403)]
    [InlineData("""{"doc":{"id":[]}}""", 403)]
    [InlineData("invalid", 403)]
    [InlineData("", 403)]
    public async Task RewindsBodyAfterCheckingKeys(string body, int expected)
    {
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var response = await servers.Client.PostAsync(
            "body?identity=sub", content, TestContext.Current.CancellationToken);
        Assert.Equal(expected, (int)response.StatusCode);
        var result = await response.Content.ReadAsStringAsync(
            TestContext.Current.CancellationToken);
        Assert.Equal(expected == 200 ? body : string.Empty, result);
    }

    [Theory]
    [InlineData(typeof(ValidProvider), 200)]
    [InlineData(typeof(FaultyProvider), 401)]
    [InlineData(typeof(string), 401)]
    public async Task GlobalProviderMustReturnAnIdentity(Type provider, int expected)
    {
        var options = new PermitOptions { GlobalUserKeyProviderType = provider };
        using var client = new HttpClient { BaseAddress = servers.PdpAddress };
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-only");
        client.DefaultRequestHeaders.Add("X-Test", "present");
        using var pdp = new PdpService(client);
        var middleware = new PermitMiddleware(
            context =>
            {
                context.Response.StatusCode = 200;
                return Task.CompletedTask;
            },
            pdp, () => new ResourceInputBuilder(options), options,
            NullLogger<PermitMiddleware>.Instance);
        var context = new DefaultHttpContext();
        context.Response.StatusCode = 500;
        context.SetEndpoint(new Endpoint(
            null, new EndpointMetadataCollection(new PermitData("read", "article")), "test"));
        await middleware.InvokeAsync(context, context.RequestServices);
        Assert.Equal(expected, context.Response.StatusCode);
    }

    [Fact]
    public async Task DescriptorOnlyMetadataStillRequiresAnIdentity()
    {
        var descriptor = new ControllerActionDescriptor
        {
            ControllerTypeInfo = typeof(ArticleController).GetTypeInfo(),
            MethodInfo = typeof(ArticleController).GetMethod(nameof(ArticleController.Read))!
        };
        var context = new DefaultHttpContext();
        context.SetEndpoint(new Endpoint(null, new EndpointMetadataCollection(descriptor), "test"));
        var options = new PermitOptions();
        using var pdp = new PdpService(new HttpClient { BaseAddress = servers.PdpAddress });
        var middleware = new PermitMiddleware(
            _ => throw new InvalidOperationException("Endpoint must not run."),
            pdp, () => new ResourceInputBuilder(options), options,
            NullLogger<PermitMiddleware>.Instance);

        await middleware.InvokeAsync(context, context.RequestServices);
        Assert.Equal(401, context.Response.StatusCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("relative/path")]
    [InlineData("file:///tmp")]
    [InlineData("https://example.org/#foo")]
    [InlineData("https://example.org/?query")]
    public void RejectsInvalidPdpConfiguration(string url)
    {
        var services = new ServiceCollection();
        Assert.Throws<InvalidOperationException>(() => services.AddPermit(
            new PermitOptions { ApiKey = "test-only", PdpUrl = url }));
    }

    [Fact]
    public void RejectsBlankKeys()
    {
        var services = new ServiceCollection();
        Assert.Throws<InvalidOperationException>(() =>
            services.AddPermit(new PermitOptions { ApiKey = " " }));
    }

    private sealed class ValidProvider : IPermitUserKeyProvider
    {
        public Task<User> GetUserKeyAsync(HttpContext httpContext) =>
            Task.FromResult(new User(null, null, null, "alice", null));
    }

    private sealed class FaultyProvider : IPermitUserKeyProvider
    {
        public Task<User> GetUserKeyAsync(HttpContext httpContext) =>
            throw new InvalidOperationException("Unavailable provider");
    }
}

[Route("controller")]
[Permit("read", "article")]
public sealed class ArticleController : ControllerBase
{
    [HttpGet("read")]
    public string Read() => "endpoint";

    [HttpGet("write")]
    [Permit("write", "article")]
    public string Write() => "endpoint";

    [HttpGet("repeated")]
    [Permit("read", "article")]
    [Permit("read", "article")]
    public string Repeated() => "endpoint";

    [HttpGet("either")]
    [Permit("write,read", "article")]
    public string Either() => "endpoint";

    [HttpGet("neither")]
    [Permit("write,remove", "article")]
    public string Neither() => "endpoint";

    [HttpGet("denied")]
    [Permit("read", "article")]
    [Permit("write", "article")]
    public string Denied() => "endpoint";
}

public sealed class MappedController : ControllerBase
{
    public string Read() => "endpoint";
}

public sealed class LoopbackServers : IAsyncLifetime
{
    private readonly WebApplication pdp = Builder().Build();
    private WebApplication app = null!;
    public Uri PdpAddress => new(pdp.Urls.Single() + "/gateway/");
    public HttpClient Client { get; private set; } = null!;

    private static WebApplicationBuilder Builder()
    {
        var builder = WebApplication.CreateBuilder(
            new WebApplicationOptions
            {
                ApplicationName = typeof(ArticleController).Assembly.FullName
            });
        builder.Logging.ClearProviders();
        return builder;
    }

    public async ValueTask InitializeAsync()
    {
        pdp.Urls.Add("http://127.0.0.1:0");
        pdp.MapPost("/gateway/allowed", Decide);
        pdp.MapGet("/redirect", () => Results.Json(new { allow = true }));
        await pdp.StartAsync(TestContext.Current.CancellationToken);

        var builder = Builder();
        builder.Services.AddControllers();
        builder.Configuration["Permit:ApiKey"] = "test-only";
        builder.Configuration["Permit:PdpUrl"] = PdpAddress.AbsoluteUri.TrimEnd('/');
        builder.Services.AddPermit(builder.Configuration, options =>
        {
            options.BeforeSendCallbackAsync = request =>
            {
                request.Headers.Add("X-Test", "present");
                return Task.CompletedTask;
            };
        });

        app = builder.Build();
        app.Urls.Add("http://127.0.0.1:0");
        app.UseRouting();
        app.Use((context, next) =>
        {
            var kind = context.Request.Query["identity"].ToString();
            var claim = kind switch
            {
                "sub" or "empty" or "unsigned" => UserIdClaimTypes.Subject,
                "object" => UserIdClaimTypes.ObjectIdentifier,
                "qualified" => UserIdClaimTypes.FullyQualifiedId,
                "name" => UserIdClaimTypes.NameIdentifier,
                _ => "unknown"
            };
            var value = kind == "empty" ? " " : "alice";
            var scheme = kind is "" or "unsigned" ? null : "test";
            var identity = new ClaimsIdentity([new Claim(claim, value)], scheme);
            context.User = new ClaimsPrincipal(identity);
            return next(context);
        });
        app.UsePermit();
        app.MapControllers();
        app.MapControllerRoute("mapped", "mapped", new { controller = "Mapped", action = "Read" })
            .RequirePermit("read", "article");
        app.MapGet("/attribute", [Permit("read", "article")] () => "endpoint");
        app.MapGet("/public", () => "endpoint");
        app.MapGet("/read", () => "endpoint").RequirePermit("read", "article");
        app.MapGet("/write", () => "endpoint").RequirePermit("write", "article");
        app.MapGet("/either", () => "endpoint").RequirePermit("write, read", "article");
        app.MapGet("/neither", () => "endpoint").RequirePermit("write,remove", "article");
        app.MapGet("/both", () => "endpoint")
            .RequirePermit("read", "article").RequirePermit(new PermitData("write", "article"));
        app.MapGet("/invalid-action", () => "endpoint").RequirePermit(" ", "article");
        app.MapGet("/invalid-type", () => "endpoint").RequirePermit("read", "");
        app.MapGet("/tenant", () => "endpoint")
            .RequirePermit("read", "article", data => data.TenantFromQuery = "org");
        app.MapGet("/resource/{id}", () => "endpoint")
            .RequirePermit("read", "article", data => data.ResourceKeyFromRoute = "id");
        app.MapPost("/body", async (HttpContext context) =>
        {
            using var reader = new StreamReader(context.Request.Body);
            return await reader.ReadToEndAsync(context.RequestAborted);
        }).RequirePermit("read", "article", data =>
        {
            data.ResourceKeyFromBody = "doc.id";
            data.TenantFromBody = "org";
        });

        await app.StartAsync(TestContext.Current.CancellationToken);
        Client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
    }

    private static IResult Decide(AuthorizationQuery query, HttpRequest request)
    {
        if (request.Headers.Authorization != "Bearer test-only"
            || request.Headers["X-Test"] != "present")
        {
            return Results.Unauthorized();
        }

        var allow = query.User.Key == "alice" && query.Action == "read"
            && query.Resource.Type == "article" && query.Resource.Tenant == "default";
        return query.Resource.Key switch
        {
            "error" => Results.Text("sensitive error", statusCode: 500),
            "rejected" => Results.UnprocessableEntity(new { detail = Array.Empty<string>() }),
            "null" => Results.Text("null", "application/json"),
            "invalid" => Results.Text("invalid", "application/json"),
            "redirect" => Results.Redirect("/redirect"),
            "missing" => Results.Json(new { }),
            "deny" => Results.Json(new { allow = false }),
            _ => Results.Json(new { allow })
        };
    }

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await app.DisposeAsync();
        await pdp.DisposeAsync();
    }
}
