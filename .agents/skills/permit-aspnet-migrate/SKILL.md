---
name: permit-aspnet-migrate
description: Upgrade an ASP.NET Core application from PermitSDK.AspNet 1.x or 2.0.0 to 2.0.1.
---

# Upgrade PermitSDK.AspNet consumers to 2.0.1

Read the [migration guide](../../../MIGRATION.md) and report results by its stable entry IDs.
Apply it to the requested consumer projects. This middleware is deprecated. Keep the
[maintained SDK](https://github.com/permitio/permit-dotnet) recommendation visible.
An application on 2.0.0 needs only ASPNET-2-02 and ASPNET-2-04.

1. For ASPNET-2-01, inspect the consuming projects, test targets, SDK pin, CI and hosting runtime.
   Preserve existing compatible targets. If a target is older than .NET 8, establish which
   compatible runtime the application can deploy to before changing it. Run the baseline tests.
2. For ASPNET-2-02, update the existing version at its source, including central package
   management if used. Restore dependencies and review lockfile changes. Leave applications
   already using a later version intact.
3. For ASPNET-2-03, inspect controller attributes, endpoint registrations and action constants.
   Preserve AND conditions. Review any action containing a comma with the policy owner before
   changing its meaning. Test grant and denial cases with a fake PDP and synthetic identities.
4. For ASPNET-2-04, list every endpoint with a Permit check, also `[Permit]` on Minimal API
   handlers and `RequirePermit` on mapped controllers. Find the ones that anonymous users should
   reach, and identities created without an authentication type. Ask the policy owner before
   removing a check. Test each endpoint without a user, with a denied and an allowed user, and
   with a PDP that fails.
5. Run the consuming project's build and test commands. Report changes, unresolved decisions
   and test results. Keep API keys out of source, test output and summaries.
