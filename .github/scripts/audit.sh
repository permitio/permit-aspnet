#!/usr/bin/env bash
set -euo pipefail

# The weekly report distinguishes findings (1) from an incomplete scan (2).
# Advisory warnings are reported below. Missing audit services must still fail restore.
report=${1:?Usage: audit.sh OUTPUT.json}
dotnet restore src/PermitSDK.AspNet.sln --locked-mode -p:TreatWarningsAsErrors=false \
  '-p:WarningsAsErrors=NU1900%3BNU1905' || exit 2
dotnet package list --project src/PermitSDK.AspNet.sln --vulnerable --include-transitive \
  --format json --no-restore >"$report" || exit 2
node .github/scripts/nuget-audit.ts "$report"
