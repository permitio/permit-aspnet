using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.Extensions.Logging;
using PermitSDK.AspNet.Services;

namespace PermitSDK.AspNet;

/// <summary>
/// Authorizes each protected endpoint before executing its request handler.
/// </summary>
public sealed class PermitMiddleware
{
    private readonly RequestDelegate _next;
    private readonly PdpService _pdpService;
    private readonly Func<IResourceInputBuilder> _resourceInputBuilderFactory;
    private readonly PermitOptions _options;
    private readonly ILogger<PermitMiddleware> _logger;

    /// <summary>Uses the registered PDP client and policy settings.</summary>
    public PermitMiddleware(
        RequestDelegate next,
        PdpService pdpService,
        Func<IResourceInputBuilder> resourceInputBuilderFactory,
        PermitOptions options,
        ILogger<PermitMiddleware> logger)
    {
        _next = next;
        _pdpService = pdpService;
        _resourceInputBuilderFactory = resourceInputBuilderFactory;
        _options = options;
        _logger = logger;
    }

    /// <summary>
    /// Checks every Permit policy. Missing identities return 401, denials return 403,
    /// and an unreachable or invalid PDP response returns 503.
    /// </summary>
    public async Task InvokeAsync(HttpContext httpContext, IServiceProvider serviceProvider)
    {
        var endpoint = httpContext.GetEndpoint();
        var policies = endpoint == null ? [] : GetPermitMetadataList(endpoint);
        if (policies.Count == 0)
        {
            await _next(httpContext);
            return;
        }

        httpContext.Request.EnableBuffering();
        var user = await GetUserKeyAsync(httpContext);
        if (string.IsNullOrWhiteSpace(user?.Key))
        {
            httpContext.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }

        foreach (var policy in policies)
        {
            if (string.IsNullOrWhiteSpace(policy.ResourceType)
                || string.IsNullOrWhiteSpace(policy.Action))
            {
                httpContext.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            var resource = await _resourceInputBuilderFactory().BuildAsync(policy, httpContext);
            if (resource == null)
            {
                httpContext.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            try
            {
                if (!await IsAllowedAsync(
                    policy.Action, resource, user, httpContext.RequestAborted))
                {
                    httpContext.Response.StatusCode = StatusCodes.Status403Forbidden;
                    return;
                }
            }
            catch (Exception error) when (
                error is PdpCallException or HttpRequestException
                || (error is OperationCanceledException
                    && !httpContext.RequestAborted.IsCancellationRequested))
            {
                // The PDP exception message can include the response body.
                _logger.LogError("PDP authorization failed with {ErrorType}", error.GetType().Name);
                httpContext.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
                return;
            }
        }

        await _next(httpContext);
    }

    private static IReadOnlyList<IPermitData> GetPermitMetadataList(Endpoint endpoint)
    {
        var policies = endpoint.Metadata.GetOrderedMetadata<IPermitData>();
        var descriptor = endpoint.Metadata.GetMetadata<ControllerActionDescriptor>();
        if (descriptor == null || policies.Any(policy => policy is PermitAttribute))
        {
            return policies;
        }

        // Custom MVC endpoints may only expose attributes through the descriptor.
        var controller = descriptor.ControllerTypeInfo.GetCustomAttributes<PermitAttribute>(true);
        var action = descriptor.MethodInfo.GetCustomAttributes<PermitAttribute>(true);
        return [.. controller, .. action, .. policies];
    }

    private async Task<User?> GetUserKeyAsync(HttpContext httpContext)
    {
        if (_options.GlobalUserKeyProviderType != null)
        {
            return await httpContext.GetProviderUserKey(_options.GlobalUserKeyProviderType);
        }

        foreach (var identity in httpContext.User.Identities.Where(i => i.IsAuthenticated))
        {
            var key = identity.FindFirst(UserIdClaimTypes.Subject)
                ?? identity.FindFirst(UserIdClaimTypes.NameIdentifier)
                ?? identity.FindFirst(UserIdClaimTypes.FullyQualifiedId)
                ?? identity.FindFirst(UserIdClaimTypes.ObjectIdentifier);
            if (key != null)
            {
                return new User(
                    null,
                    identity.FindFirst(ClaimTypes.Email)?.Value ?? string.Empty,
                    identity.FindFirst(ClaimTypes.GivenName)?.Value ?? string.Empty,
                    key.Value,
                    identity.FindFirst(ClaimTypes.Surname)?.Value ?? string.Empty);
            }
        }

        return null;
    }

    private async Task<bool> IsAllowedAsync(
        string actions, Resource resource, User user, CancellationToken cancellationToken)
    {
        foreach (var action in actions.Split(',', StringSplitOptions.TrimEntries))
        {
            if (action.Length == 0)
            {
                continue;
            }

            var request = new AuthorizationQuery(action, null, resource, null, user);
            var response = await _pdpService.AllowedAsync(request, cancellationToken);
            if (response.Allow == true)
            {
                return true;
            }
        }

        return false;
    }
}
