#!/usr/bin/env bash
set -euo pipefail

archive=${1:?Pass the path to a PermitSDK.AspNet NuGet package}
version=${2:?Pass the expected package version}
# shellcheck source=.github/scripts/package.sh
source "$(dirname "${BASH_SOURCE[0]}")/../.github/scripts/package.sh"
frameworks=$(target_frameworks)
entries=$(unzip -Z1 "$archive")
manifest=$(unzip -p "$archive" "$package_id.nuspec")

for field in "<id>$package_id</id>" "<version>$version</version>" \
  '<readme>README.md</readme>' '<license type="file">LICENSE</license>' \
  '<projectUrl>https://github.com/permitio/permit-aspnet</projectUrl>' \
  '<repository type="git" url="https://github.com/permitio/permit-aspnet"'; do
  if ! grep -Fq "$field" <<<"$manifest"; then
    echo "$archive is missing expected package metadata $field" >&2
    exit 1
  fi
done

# The help texts in the .xml files appear in the customer's editor.
required=$(
  printf '%s\n' README.md LICENSE
  while IFS= read -r framework; do
    printf '%s\n' "lib/$framework/$package_id.dll" "lib/$framework/$package_id.xml"
  done <<<"$frameworks"
)
while IFS= read -r entry; do
  if ! grep -Fxq "$entry" <<<"$entries" ||
    [[ $(unzip -p "$archive" "$entry" | wc -c) -eq 0 ]]; then
    echo "$archive is missing a nonempty $entry" >&2
    exit 1
  fi
done <<<"$required"

while IFS= read -r entry; do
  case "$entry" in
  "$package_id.nuspec" | _rels/.rels | '[Content_Types].xml' | .signature.p7s) ;;
  package/services/metadata/core-properties/*.psmdcp) ;;
  *)
    if ! grep -Fxq "$entry" <<<"$required"; then
      echo "Unexpected file in $archive ($entry)" >&2
      exit 1
    fi
    ;;
  esac
done <<<"$entries"
