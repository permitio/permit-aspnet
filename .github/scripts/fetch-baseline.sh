#!/usr/bin/env bash
set -euo pipefail

# Compare against the published API, even on a PR that changes the project version.
baseline="$RUNNER_TEMP/api-baseline.nupkg"
digest=23e464d9d3d7c24e5344afbb3726282ebbdcb782cf66e13b2b960b648517abc6
source=https://api.nuget.org/v3-flatcontainer/permitsdk.aspnet/2.0.0
curl --fail --show-error --silent --proto '=https' --max-time 60 --retry 3 \
  "$source/permitsdk.aspnet.2.0.0.nupkg" --output "$baseline"
actual=$(sha256sum "$baseline" | cut -d ' ' -f 1)
if [[ $actual != "$digest" ]]; then
  echo "::error::NuGet API baseline checksum mismatch. Verify the signed 2.0.0 package." >&2
  exit 2
fi
dotnet nuget verify "$baseline" --all
