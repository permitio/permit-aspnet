#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=.github/scripts/package.sh
source "$(dirname "${BASH_SOURCE[0]}")/package.sh"
version=$(package_version)
output="$RUNNER_TEMP/nuget"
mkdir -p "$output"
dotnet pack "$project" -c Release --no-build "-p:Version=$version" -o "$output" \
  -p:EnablePackageValidation=true \
  -p:PackageValidationBaselinePath="$RUNNER_TEMP/api-baseline.nupkg"
archive="$output/$package_id.$version.nupkg"
bash scripts/check-package.sh "$archive" "$version"

libraries=$(unzip -Z1 "$archive" | sed -n 's/\.dll$/.pdb/p' | LC_ALL=C sort)
symbols=$(unzip -Z1 "$output/$package_id.$version.snupkg" | sed -n '/\.pdb$/p' | LC_ALL=C sort)
if [[ $symbols != "$libraries" ]]; then
  echo "::error::Expected one symbol file for each library in the package."
  exit 1
fi

# The consumer SBOM covers the union of the SDK target frameworks, without the test tools.
serial=$(node -p 'crypto.randomUUID()')
jq -e --arg id "$package_id" --arg version "$version" --arg serial "urn:uuid:$serial" '
  select(.dependencies | type == "object" and length > 0)
  | select(all(.dependencies[][]; .type == "Project" or (.resolved | type == "string")))
  | {
    bomFormat: "CycloneDX", specVersion: "1.6", serialNumber: $serial, version: 1,
    metadata: { component: { type: "library", name: $id, version: $version } },
    components: ([
      .dependencies[] | to_entries[] | select(.value.type != "Project")
      | {type: "library", name: .key, version: .value.resolved,
         purl: "pkg:nuget/\(.key)@\(.value.resolved)"}
    ] | unique_by(.purl))
  }
' "$(dirname "$project")/packages.lock.json" >"$output/sbom.json"
(
  cd "$output"
  sha256sum "$package_id.$version.nupkg" "$package_id.$version.snupkg" sbom.json >SHA256SUMS
)
# Later jobs get this digest as a job output and compare the files with it.
digest=$(sha256sum "$output/SHA256SUMS" | cut -d ' ' -f 1)
echo "digest=$digest" >>"$GITHUB_OUTPUT"
