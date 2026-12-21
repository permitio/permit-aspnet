# Security policy

## Report a vulnerability

Use [Report a vulnerability][report] in GitHub's **Security** tab. If the form is
unavailable, contact <support@permit.io>. Keep reports out of public issues and pull requests.

Include the affected `PermitSDK.AspNet` package version or commit, .NET version, steps to reproduce,
and expected and actual behavior. Use synthetic users and resources. Redact API keys,
authorization headers, customer data and logs before sharing a report.

If a credential was exposed, contact its owner and arrange rotation immediately. Retain the
file name, commit and line number for investigation. Do not send the credential itself.

## Supported versions and disclosure

This community integration is deprecated. No release line receives ongoing support.
Reports about the latest [NuGet package](https://www.nuget.org/packages/PermitSDK.AspNet)
or the `main` branch are welcome. List any affected older versions. For new development,
use the [maintained .NET SDK](https://github.com/permitio/permit-dotnet).

The maintainers review impact privately and coordinate a disclosure date with you
after assessing a fix or mitigation. Please keep details private until that date.

## Protecting authorization checks

Keep the environment key in a server-side secret store. The middleware sends its key to the
configured PDP. Use trusted endpoints, use HTTPS for remote PDPs, and never let a caller
choose the PDP URL. Derive users and tenants from authenticated application state and deny
access if a permission check cannot complete.

[report]: https://github.com/permitio/permit-aspnet/security/advisories/new
