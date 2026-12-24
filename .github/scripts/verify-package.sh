#!/usr/bin/env bash
set -euo pipefail

# Compare what nuget.org publishes with the tested files, and check who built them.
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=.github/scripts/nuget.sh
source "$scripts/nuget.sh"

cd "$RUNNER_TEMP/nuget"
package=$package_id.$RELEASE_VERSION.nupkg
symbols=$package_id.$RELEASE_VERSION.snupkg
published=$(mktemp -d "$RUNNER_TEMP/published.XXXXXXXX")

attested() {
  gh attestation verify "$@" --repo "$GITHUB_REPOSITORY" --source-digest "$GITHUB_SHA" \
    --signer-workflow "${GITHUB_WORKFLOW_REF%@*}"
}
attested "$package"
attested "$symbols"
attested "$package" --predicate-type https://cyclonedx.org/bom

if ! wait_for fetch_package "$RELEASE_VERSION" "$published/$package"; then
  fail "NuGet has no version $RELEASE_VERSION after 30 minutes. See PUBLISHING.md."
fi
if ! same_contents "$package" "$published/$package"; then
  fail "NuGet has version $RELEASE_VERSION with other contents than the tested package."
fi
dotnet nuget verify "$published/$package" --all

if ! wait_for fetch_symbols "$RELEASE_VERSION" "$published/$symbols"; then
  fail "NuGet has no symbols for $RELEASE_VERSION after 30 minutes. The package itself is fine."
fi
if ! same_contents "$symbols" "$published/$symbols"; then
  fail "NuGet has symbols for $RELEASE_VERSION with other contents than the tested ones."
fi
echo "NuGet has version $RELEASE_VERSION with the tested contents."
