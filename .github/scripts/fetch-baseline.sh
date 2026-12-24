#!/usr/bin/env bash
set -euo pipefail

# Compare against the published API, even on a PR that changes the project version.
baseline="$RUNNER_TEMP/api-baseline.nupkg"
digest=3206e0a6bc24f28f2ecea9d1fa93327ce4f09b3c8f88b9a60ec34d89e5bb2d24
source=https://api.nuget.org/v3-flatcontainer/permitsdk.aspnet/2.0.1
curl --fail --show-error --silent --proto '=https' --max-time 60 --retry 3 \
  "$source/permitsdk.aspnet.2.0.1.nupkg" --output "$baseline"
actual=$(sha256sum "$baseline" | cut -d ' ' -f 1)
if [[ $actual != "$digest" ]]; then
  echo "::error::NuGet API baseline checksum mismatch. Verify the signed 2.0.1 package." >&2
  exit 2
fi
dotnet nuget verify "$baseline" --all
