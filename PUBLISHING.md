# Publishing the ASP.NET Core middleware

The [release workflow](.github/workflows/aspnet-sdk-publish.yml) publishes the package
[PermitSDK.AspNet](https://www.nuget.org/packages/PermitSDK.AspNet) and its symbols to nuget.org.
It runs when a GitHub release is published. Pull requests and merges run checks without publishing.
The package is deprecated, so a release only fixes what existing applications need.

**A release needs a person's approval click.** The `publish` job waits until a member of the
R&D team opens the run on GitHub, chooses **Review deployments** and approves `release`.
Scripts, bots and coding agents never give this approval. The person who publishes the GitHub
release may also approve it.

## Prepare a release

1. Set `Version` in `src/PermitSDK.AspNet.csproj` to the new version, such as `2.0.1`.
   Release candidates use the version of the final release, without a suffix.
2. Add notes to the [changelog](CHANGELOG.md) under a heading such as
   `## [2.0.1](https://www.nuget.org/packages/PermitSDK.AspNet/2.0.1)`.
3. Merge to `main` and wait until `CI` passes there.
4. Run a [rehearsal](#rehearse-a-release).
5. Publish a GitHub release for that commit. Name the tag exactly after the version, with no
   leading `v`.

| Release           | Tag          | Set as a pre-release |
| ----------------- | ------------ | -------------------- |
| Release candidate | `2.0.1-rc.1` | Yes                  |
| Final release     | `2.0.1`      | No                   |

A candidate and its final release can come from the same commit. NuGet installs a candidate only
when a project asks for a pre-release.

A version number is used up by its first upload. nuget.org never replaces or deletes a version.

## What the workflow does

| Job            | Purpose                                                                       |
| -------------- | ----------------------------------------------------------------------------- |
| `validate`     | Checks the tag, commit, changelog, `CI` and the protection of `release`       |
| `build`        | Builds and tests once, checks the public API, and records a hash of each file |
| `test-package` | Installs the package in new applications on .NET 8, 10 and 11 and runs them   |
| Approval       | A person allows publishing, which cannot be undone                            |
| `publish`      | Attests the files, then pushes the package and its symbols                    |
| `verify`       | Waits for nuget.org, compares the contents and repeats the new applications   |
| `notify`       | Posts the outcome to Slack, also after a failure                              |

`validate` refuses a release if

- the tag is not `X.Y.Z` or `X.Y.Z-rc.N`, or its version is not the one in the project file,
- the pre-release setting does not agree with the tag,
- the commit is not on `main`, or `CI` has not passed on it,
- the changelog has no notes for the version, or
- the `release` environment is missing, has no required reviewers, lets administrators skip them
  or accepts every branch and tag. GitHub creates a missing environment without protection, so
  `publish` checks this again before it does anything else.

Packing compares the public API with the release that `.github/scripts/fetch-baseline.sh` names, and
fails if a public member is gone or has changed. It cannot see a change in behavior.

The new applications protect a route with the installed package. Without a user it must answer
HTTP 401, to a denied user 403 and to an allowed user 200.

Pull requests build, check and install the package in the same way, but don't save it.

`test-package` runs code that NuGet downloads, so it has no credentials. `publish` restores and
builds nothing, and uses only files with the hashes that `build` recorded. It gets a key from
nuget.org that is valid for one hour. It uses no stored publishing key.

## Rehearse a release

Start the workflow by hand on `main`.

```sh
gh workflow run aspnet-sdk-publish.yml --ref main
```

A manual run is always a rehearsal. It checks, builds, tests and installs a version of its own,
such as `2.0.1-rehearsal.<run ID>`, and ends there. It needs no approval, publishes nothing and
posts nothing. The script that publishes also refuses a rehearsal version.

Rehearse before each release and after each change of the workflow. GitHub offers a manual start
only for a workflow on the default branch, and `validate` refuses a commit that is not on `main`.
So a changed workflow gets its first rehearsal right after the merge.

A rehearsal does not cover the approval, the login at nuget.org, the attestations, the push or the
Slack message. A release candidate does.

## Rerun a failed release

Look at the failed job first, then choose **Re-run failed jobs** on the same run. `publish` asks for
the approval again. GitHub allows this for 30 days, and the saved package expires then too.

| What nuget.org has                           | What `publish` does                               |
| -------------------------------------------- | ------------------------------------------------- |
| Nothing                                      | Pushes the package and the symbols                |
| The package without its symbols              | Pushes the symbols                                |
| Both, with the same contents                 | Pushes nothing and passes                         |
| The version, but not in the version list yet | Waits up to 30 minutes, then compares             |
| The version with other contents              | Fails. Release a new version                      |
| No clear answer                              | Fails without a push. Rerun when nuget.org is up  |

nuget.org adds its own signature to each package, so the workflow compares the files in the
package and not the bytes of the archive.

- `verify` gives up when nuget.org needs more than 30 minutes. Look at the
  [package page](https://www.nuget.org/packages/PermitSDK.AspNet#versions-body-tab) and at the
  email of the package owners, which says when validation has failed. Rerun `verify` once the
  version is there.
- Releases run one at a time. A release that waits for an approval holds up the next one, so reject
  the approval of a release that you will not finish.
- A failure in `validate`, `build` or `test-package` published nothing. If the fix needs a commit,
  the tag cannot move, because releases here are immutable. Use the next version or candidate.

To withdraw a bad version, publish a fixed one. Then deprecate the bad one on nuget.org and mark it
in its release notes and in the changelog. Unlisting alone does not help projects with a floating
version, which can still select it.

## Check the result

After a rehearsal, check that `validate`, `build` and `test-package` passed, that `publish`,
`verify` and `notify` were skipped, and that the log of `test-package` names all three .NET
versions.

After a release, check that

1. every job is green and Slack has the message,
2. the [package page](https://www.nuget.org/packages/PermitSDK.AspNet) shows the version, its
   README and the link **Download symbols**,
3. a new project installs it with `dotnet add package PermitSDK.AspNet --version <version>`, and
4. the attestation is valid for the package that customers download. Removing the signature that
   nuget.org added restores the attested file.

```sh
zip -d permitsdk.aspnet.2.0.1.nupkg .signature.p7s
gh attestation verify permitsdk.aspnet.2.0.1.nupkg --repo permitio/permit-aspnet
```

nuget.org does not promise that the other bytes stay the same, so `verify` compares the files in the
package instead.

After a final release, set the version and the checksum in `.github/scripts/fetch-baseline.sh` to it
in the next pull request.

## Maintainer setup

1. On nuget.org, an administrator of the organization `permitio` adds a trusted publishing policy
   with these values.

   | Setting           | Value                                                 |
   | ----------------- | ----------------------------------------------------- |
   | Package owner     | `permitio`                                            |
   | Repository owner  | `permitio`                                            |
   | Repository        | `permit-aspnet`                                       |
   | Workflow file     | `aspnet-sdk-publish.yml`                              |
   | Environment       | `release`                                             |
   | Scope and package | New versions of existing packages, `PermitSDK.AspNet` |

2. Set the variable `NUGET_USER` in the `release` environment to the nuget.org user name of the
   person who created the policy. The name of the organization does not work. The policy stops
   working when that person leaves the organization.
3. Keep the protection of the `release` environment. It has required reviewers, no administrator
   bypass, and deployments from version tags only.

The policy names the workflow file. Do not rename it, and keep the login step in it, since the login
fails inside a reusable workflow.
