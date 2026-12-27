// Runs an application that uses the installed middleware, with a local stand-in for the PDP.
// Only a user that the PDP allows may reach the protected route, and nobody without a PDP.
using System.Net;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using PermitSDK.AspNet;

const string UserHeader = "X-Test-User";
const string AnyPort = "http://127.0.0.1:0";
string expected = args[0];
string runtime = args[1];

string? version = typeof(PermitMiddleware)
    .Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()
    ?.InformationalVersion.Split('+')[0];
if (version != expected || Environment.Version.Major.ToString() != runtime)
{
    Console.Error.WriteLine($"Loaded PermitSDK.AspNet {version} on .NET {Environment.Version}.");
    return 1;
}

await using WebApplication pdp = WebApplication.Create();
pdp.Urls.Add(AnyPort);
pdp.MapPost("/allowed", (JsonElement query) =>
    new { allow = query.GetProperty("user").GetProperty("key").GetString() == "reader" });
await pdp.StartAsync();

// Nothing listens at this proxy. On .NET 8, Uri.IsLoopback is false for a host in capitals, but
// the middleware must not use a proxy for it either.
HttpClient.DefaultProxy = new WebProxy("http://127.0.0.1:1");
string pdpUrl = pdp.Urls.Single().Replace("127.0.0.1", "LOCALHOST");
WebApplicationBuilder builder = WebApplication.CreateBuilder();
builder.Services.AddPermit(new PermitOptions { ApiKey = "placeholder", PdpUrl = pdpUrl });
await using WebApplication app = builder.Build();
app.Urls.Add(AnyPort);
app.Use((context, next) =>
{
    string? user = context.Request.Headers[UserHeader];
    if (user != null)
    {
        context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", user)], "Test"));
    }

    return next(context);
});
app.UseRouting();
app.UsePermit();
app.MapGet("/open", () => "open");
app.MapGet("/documents/{id}", (string id) => id)
    .RequirePermit("read", "document", check => check.ResourceKeyFromRoute = "id");
await app.StartAsync();

using var client = new HttpClient(new HttpClientHandler { UseProxy = false })
{
    BaseAddress = new Uri(app.Urls.Single()),
};
foreach ((string path, string? user, HttpStatusCode answer) in new[]
{
    ("/open", null, HttpStatusCode.OK),
    ("/documents/1", null, HttpStatusCode.Unauthorized),
    ("/documents/1", "guest", HttpStatusCode.Forbidden),
    ("/documents/1", "reader", HttpStatusCode.OK),
})
{
    if (!await AnswersAsync(path, user, answer))
    {
        return 1;
    }
}

await pdp.StopAsync();
if (!await AnswersAsync("/documents/1", "reader", HttpStatusCode.ServiceUnavailable))
{
    return 1;
}

Console.WriteLine(
    $"PermitSDK.AspNet {version} protected a route on .NET {Environment.Version}");
return 0;

async Task<bool> AnswersAsync(string path, string? user, HttpStatusCode answer)
{
    using var request = new HttpRequestMessage(HttpMethod.Get, path);
    if (user != null)
    {
        request.Headers.Add(UserHeader, user);
    }

    using HttpResponseMessage response = await client.SendAsync(request);
    if (response.StatusCode == answer)
    {
        return true;
    }

    Console.Error.WriteLine(
        $"{path} answered {response.StatusCode} instead of {answer} to {user ?? "nobody"}.");
    return false;
}
