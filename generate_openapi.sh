#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
dotnet tool run nswag run src/NSwagConfiguration.nswag
for generated in src/Services/PdpService{,.Contracts}.cs; do
  sed 's/[[:blank:]]*$//' "$generated" >"$generated.tmp"
  mv "$generated.tmp" "$generated"
done
