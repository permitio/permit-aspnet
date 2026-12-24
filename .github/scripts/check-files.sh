#!/usr/bin/env bash
set -euo pipefail

# The digest comes from a job output, so a replaced artifact cannot vouch for itself.
directory=${1:?Usage: check-files.sh DIRECTORY SHA256SUMS_DIGEST}
digest=${2:?Usage: check-files.sh DIRECTORY SHA256SUMS_DIGEST}
cd "$directory"
printf '%s  SHA256SUMS\n' "$digest" | sha256sum --strict --check -
sha256sum --strict --check SHA256SUMS
# sha256sum ignores other files, but the publish job attests every package that it finds here.
listed=$(cut -c 67- SHA256SUMS | LC_ALL=C sort)
found=$(find . ! -type d ! -path ./SHA256SUMS | cut -c 3- | LC_ALL=C sort)
if [[ $found != "$listed" ]]; then
  echo "::error::$directory has files that its hash list does not name."
  exit 1
fi
