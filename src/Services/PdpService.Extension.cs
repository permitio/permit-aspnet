using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PermitSDK.AspNet.Services;

/// <summary>Provides typed authorization checks for the PDP.</summary>
public partial class PdpService : IDisposable
{
    static partial void UpdateJsonSerializerSettings(JsonSerializerOptions settings)
    {
        settings.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
        settings.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    }

    /// <summary>Checks whether the user can perform an action on a resource.</summary>
    /// <exception cref="PdpCallException">The PDP could not return a decision.</exception>
    public virtual Task<AuthorizationResult> AllowedAsync(AuthorizationQuery body)
    {
        return AllowedAsync(body, CancellationToken.None);
    }

    /// <summary>Checks whether the user can perform an action on a resource.</summary>
    /// <param name="body">The authorization request.</param>
    /// <param name="cancellationToken">Cancels the PDP request.</param>
    /// <exception cref="PdpCallException">The PDP could not return a decision.</exception>
    public virtual async Task<AuthorizationResult> AllowedAsync(
        AuthorizationQuery body, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(body);

        using var request = new HttpRequestMessage();
        request.Method = HttpMethod.Post;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(body, JsonSerializerSettings);
        request.Content = new ByteArrayContent(bytes);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        var path = new StringBuilder("allowed");
        PrepareRequest(_httpClient, request, path);
        request.RequestUri = new Uri(path.ToString(), UriKind.RelativeOrAbsolute);
        PrepareRequest(_httpClient, request, request.RequestUri.OriginalString);

        using var response = await _httpClient.SendAsync(
            request, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
            .ConfigureAwait(false);
        var headers = new Dictionary<string, IEnumerable<string>>(response.Headers);
        foreach (var header in response.Content.Headers)
        {
            headers[header.Key] = header.Value;
        }
        ProcessResponse(_httpClient, response);

        var status = (int)response.StatusCode;
        if (response.StatusCode == HttpStatusCode.OK)
        {
            var decision = await ReadObjectResponseAsync<AuthorizationResult>(
                response, headers, cancellationToken).ConfigureAwait(false);
            return decision.Object ?? throw new PdpCallException(
                "The PDP returned a null decision.", status, decision.Text, headers, null);
        }

        if (response.StatusCode == HttpStatusCode.UnprocessableEntity)
        {
            var error = await ReadObjectResponseAsync<HTTPValidationError>(
                response, headers, cancellationToken).ConfigureAwait(false);
            if (error.Object == null)
            {
                throw new PdpCallException(
                    "The PDP returned a null error.", status, error.Text, headers, null);
            }
            throw new PdpCallException<HTTPValidationError>(
                "Validation Error", status, error.Text, headers, error.Object, null);
        }

        var text = await response.Content.ReadAsStringAsync(cancellationToken)
            .ConfigureAwait(false);
        throw new PdpCallException($"Unexpected PDP status {status}.", status, text, headers, null);
    }

    /// <summary>Disposes the HTTP client used by this service.</summary>
    public void Dispose()
    {
        _httpClient.Dispose();
    }
}
