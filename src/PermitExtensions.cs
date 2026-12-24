using System.Net.Http.Headers;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using PermitSDK.AspNet.Services;

namespace PermitSDK.AspNet;

/// <summary>
/// Extension methods for the Permit middleware.
/// </summary>
public static class PermitExtensions
{
    /// <summary>
    /// Register the Permit middleware.
    /// </summary>
    /// <param name="services">Service collection</param>
    /// <param name="configuration">Configuration reference</param>
    /// <param name="configureOptions">Function to configure global providers</param>
    /// <returns></returns>
    public static IServiceCollection AddPermit(this IServiceCollection services,
        IConfiguration configuration,
        Action<PermitOptions>? configureOptions = null)
    {
        var options = new PermitOptions();
        configuration.GetSection("Permit").Bind(options);
        configureOptions?.Invoke(options);
        return services.AddPermit(options);
    }

    /// <summary>
    /// Register the Permit middleware.
    /// </summary>
    /// <param name="services">Service collection</param>
    /// <param name="options">Permit SDK options</param>
    /// <exception cref="ArgumentException">
    /// The API key can't be sent in an HTTP header.
    /// </exception>
    /// <exception cref="InvalidOperationException">No API key, or an invalid PDP URL.</exception>
    /// <returns></returns>
    public static IServiceCollection AddPermit(this IServiceCollection services,
        PermitOptions options)
    {
        if (string.IsNullOrWhiteSpace(options.ApiKey))
        {
            throw new InvalidOperationException("API key not set.");
        }

        if (!AuthenticationHeaderValue.TryParse($"Bearer {options.ApiKey}", out var authorization))
        {
            throw new ArgumentException(
                "The API key can't be sent in an HTTP header. " +
                "Check it for line breaks, quotes and commas.", nameof(options));
        }

        if (!Uri.TryCreate(options.PdpUrl, UriKind.Absolute, out var url)
            || (url.Scheme != Uri.UriSchemeHttp && url.Scheme != Uri.UriSchemeHttps)
            || url.UserInfo.Length > 0 || url.Query.Length > 0 || url.Fragment.Length > 0)
        {
            throw new InvalidOperationException("Set Permit:PdpUrl to an HTTP or HTTPS base URL.");
        }

        var baseAddress = new Uri(url.AbsoluteUri.TrimEnd('/') + "/");
        services.AddSingleton(options);

        var httpClientBuilder = services.AddHttpClient<PdpService>(client =>
        {
            client.BaseAddress = baseAddress;
            client.DefaultRequestHeaders.Authorization = authorization;
            client.DefaultRequestHeaders.Add("x-permit-sdk-language", "permitio-aspnet-sdk");
        }).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            // Not url: on .NET 8, IsLoopback is false for LOCALHOST. This one is in lowercase.
            UseProxy = !baseAddress.IsLoopback
        });

        if (options.BeforeSendCallbackAsync != null)
        {
            httpClientBuilder.AddHttpMessageHandler(_ =>
                new InternalDelegatingHandler(options.BeforeSendCallbackAsync));
        }

        return services;
    }

    /// <summary>
    /// Use the Permit middleware.
    /// </summary>
    /// <param name="applicationBuilder">Application builder</param>
    /// <returns></returns>
    public static IApplicationBuilder UsePermit(
        this IApplicationBuilder applicationBuilder)
    {
        var options = applicationBuilder.ApplicationServices.GetService<PermitOptions>();
        if (options == null)
        {
            throw new InvalidOperationException("Permit middleware not registered.");
        }

        Func<IResourceInputBuilder> resourceInputBuilderFactory =
            () => new ResourceInputBuilder(options);
        var pdp = applicationBuilder.ApplicationServices.GetRequiredService<PdpService>();
        var logger = applicationBuilder.ApplicationServices
            .GetRequiredService<ILogger<PermitMiddleware>>();

        return applicationBuilder.UseMiddleware<PermitMiddleware>(
            pdp, resourceInputBuilderFactory, options, logger);
    }

    internal static Task<User?> GetProviderUserKey(this HttpContext httpContext, Type providerType)
    {
        return RunProviderAsync<IPermitUserKeyProvider, User>(
            providerType, provider => provider.GetUserKeyAsync(httpContext), httpContext);
    }

    internal static Task<string?> GetProviderValue(this HttpContext httpContext, Type providerType)
    {
        return RunProviderAsync<IPermitValueProvider, string>(
            providerType, provider => provider.GetValueAsync(httpContext), httpContext);
    }

    internal static Task<Dictionary<string, object>?> GetProviderValues(
        this HttpContext httpContext, Type providerType)
    {
        return RunProviderAsync<IPermitValuesProvider, Dictionary<string, object>>(
            providerType, provider => provider.GetValues(httpContext), httpContext);
    }

    private static async Task<TResult?> RunProviderAsync<TProvider, TResult>(Type providerType,
        Func<TProvider, Task<TResult>> getValues, HttpContext httpContext)
        where TProvider : class
        where TResult : class
    {
        // If the provider type is not assignable to the interface, abort
        if (!typeof(TProvider).IsAssignableFrom(providerType))
        {
            return null;
        }

        var constructor = providerType.GetConstructor(Type.EmptyTypes);
        var hasParameterlessConstructor = constructor != null;

        // If the provider type has a parameterless constructor, use it directly
        // Otherwise, use the service provider to create an instance
        var provider = hasParameterlessConstructor
            ? Activator.CreateInstance(providerType) as TProvider
            : httpContext.RequestServices.GetService(providerType) as TProvider;

        if (provider == null)
        {
            return null;
        }

        try
        {
            return await getValues(provider);
        }
        catch (Exception error) when (!httpContext.RequestAborted.IsCancellationRequested)
        {
            httpContext.RequestServices?.GetService<ILogger<PermitMiddleware>>()?
                .LogError("Permit provider failed with {ErrorType}", error.GetType().Name);
            return null;
        }
    }
}
