using System.Text.Json;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Http;
using PermitSDK.AspNet.Services;

namespace PermitSDK.AspNet;

internal class ResourceInputBuilder(PermitOptions options) : IResourceInputBuilder
{
    private bool _isFailed;
    private string? _resourceKey;
    private string? _tenant = options.UseDefaultTenantIfEmpty
        ? options.DefaultTenant
        : null;
    private Dictionary<string, object>? _attributes;
    private Dictionary<string, object>? _context;
    private static readonly char[] JsonSeparator = ['.'];

    public async Task<Resource?> BuildAsync(IPermitData data, HttpContext httpContext)
    {
        await TryAppendResourceKeyAsync();
        await TryAppendTenantAsync();
        await TryAppendAttributesAsync();
        await TryAppendContextAsync();

        if (_isFailed)
        {
            return null;
        }

        return new Resource(
            _attributes,
            _context,
            _resourceKey,
            _tenant,
            data.ResourceType);

        async Task TryAppendResourceKeyAsync()
        {
            var (isSpecified, resourceKey) = await GetValueAsync(
                data.ResourceKey,
                data.ResourceKeyFromRoute,
                data.ResourceKeyFromHeader,
                data.ResourceKeyFromQuery,
                data.ResourceKeyFromClaim,
                data.ResourceKeyFromBody,
                data.ResourceKeyProviderType,
                options.GlobalResourceKeyProviderType);

            if (isSpecified && string.IsNullOrWhiteSpace(resourceKey))
            {
                _isFailed = true;
            }
            else if (resourceKey != null)
            {
                _resourceKey = resourceKey;
            }
        }

        async Task TryAppendTenantAsync()
        {
            if (_isFailed)
            {
                return;
            }

            var (isSpecified, tenant) = await GetValueAsync(
                data.Tenant,
                data.TenantFromRoute,
                data.TenantFromHeader,
                data.TenantFromQuery,
                data.TenantFromClaim,
                data.TenantFromBody,
                data.TenantProviderType,
                options.GlobalTenantProviderType);

            if (isSpecified && string.IsNullOrWhiteSpace(tenant))
            {
                _isFailed = true;
            }
            else if (tenant != null)
            {
                _tenant = tenant;
            }
        }

        async Task<(bool IsSpecified, string? Value)> GetValueAsync(
            string? staticValue,
            string? fromRoute,
            string? fromHeader,
            string? fromQuery,
            string? fromClaim,
            string? fromBody,
            Type? providerType,
            Type? globalProviderType)
        {
            if (!string.IsNullOrWhiteSpace(staticValue))
            {
                return (true, staticValue);
            }

            if (!string.IsNullOrWhiteSpace(fromRoute))
            {
                return (true, GetValueFromRoute(fromRoute));
            }

            if (!string.IsNullOrWhiteSpace(fromHeader))
            {
                var value = GetValueFromHeader(fromHeader);
                return (true, value);
            }

            if (!string.IsNullOrWhiteSpace(fromQuery))
            {
                var value = GetValueFromQuery(fromQuery);
                return (true, value);
            }

            if (!string.IsNullOrWhiteSpace(fromClaim))
            {
                var value = GetValueFromClaim(fromClaim);
                return (true, value);
            }

            if (!string.IsNullOrWhiteSpace(fromBody))
            {
                return (true, await GetValueFromBody(fromBody));
            }

            if (providerType != null)
            {
                var value = await httpContext.GetProviderValue(providerType);
                return (true, value);
            }

            if (globalProviderType != null)
            {
                var value = await httpContext.GetProviderValue(globalProviderType);
                return (true, value);
            }

            return (false, null);
        }

        async Task TryAppendAttributesAsync()
        {
            var providerType = data.AttributesProviderType ?? options.GlobalAttributesProviderType;
            if (_isFailed || providerType == null)
            {
                return;
            }

            var attributes = await httpContext.GetProviderValues(providerType);
            if (attributes == null)
            {
                _isFailed = true;
            }
            else
            {
                _attributes = attributes;
            }
        }

        async Task TryAppendContextAsync()
        {
            var providerType = data.ContextProviderType ?? options.GlobalContextProviderType;
            if (_isFailed || providerType == null)
            {
                return;
            }

            var context = await httpContext.GetProviderValues(providerType);
            if (context == null)
            {
                _isFailed = true;
            }
            else
            {
                _context = context;
            }
        }

        string? GetValueFromRoute(string routeName)
        {
            return httpContext.GetRouteValue(routeName)?.ToString();
        }

        string? GetValueFromHeader(string headerName)
        {
            var values = httpContext.Request.Headers[headerName];
            return values.Count == 1 ? values[0] : null;
        }

        string? GetValueFromQuery(string queryParameter)
        {
            var values = httpContext.Request.Query[queryParameter];
            return values.Count == 1 ? values[0] : null;
        }

        string? GetValueFromClaim(string claimType)
        {
            return httpContext.User.FindFirst(claimType)?.Value;
        }

        async Task<string?> GetValueFromBody(string jsonPropertyPath)
        {
            httpContext.Request.EnableBuffering();
            var body = httpContext.Request.Body;
            try
            {
                using var document = await JsonDocument.ParseAsync(
                    body, cancellationToken: httpContext.RequestAborted);
                var node = document.RootElement;
                foreach (var part in jsonPropertyPath.Split(JsonSeparator))
                {
                    if (part.Length == 0 || node.ValueKind != JsonValueKind.Object
                        || !node.TryGetProperty(part, out node))
                    {
                        return null;
                    }
                }

                return node.ValueKind switch
                {
                    JsonValueKind.String => node.GetString(),
                    JsonValueKind.Number => node.GetRawText(),
                    _ => null
                };
            }
            catch (JsonException)
            {
                // A malformed body cannot identify a resource for authorization.
                return null;
            }
            finally
            {
                body.Position = 0;
            }
        }
    }
}
