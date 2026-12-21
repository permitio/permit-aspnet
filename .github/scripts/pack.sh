#!/usr/bin/env bash
set -euo pipefail

project=src/PermitSDK.AspNet.csproj
version=$(dotnet msbuild "$project" -nologo -getProperty:PackageVersion)
output="$RUNNER_TEMP/nuget"
mkdir -p "$output"
dotnet pack "$project" -c Release --no-build -o "$output" \
  -p:EnablePackageValidation=true \
  -p:PackageValidationBaselinePath="$RUNNER_TEMP/api-baseline.nupkg"
archive="$output/PermitSDK.AspNet.$version.nupkg"
bash scripts/check-package.sh "$archive" "$version"

# The consumer SBOM covers the union of the SDK target frameworks, without the test tools.
serial=$(node -p 'crypto.randomUUID()')
jq -e --arg version "$version" --arg serial "urn:uuid:$serial" '
  select(.dependencies | type == "object" and length > 0)
  | select(all(.dependencies[][]; .type == "Project" or (.resolved | type == "string")))
  | {
    bomFormat: "CycloneDX", specVersion: "1.6", serialNumber: $serial, version: 1,
    metadata: { component: { type: "library", name: "PermitSDK.AspNet", version: $version } },
    components: ([
      .dependencies[] | to_entries[] | select(.value.type != "Project")
      | {type: "library", name: .key, version: .value.resolved,
         purl: "pkg:nuget/\(.key)@\(.value.resolved)"}
    ] | unique_by(.purl))
  }
' src/packages.lock.json >"$output/sbom.json"
(
  cd "$output"
  sha256sum "PermitSDK.AspNet.$version.nupkg" sbom.json >SHA256SUMS
)
