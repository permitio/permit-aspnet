#!/usr/bin/env bash
set -euo pipefail

archive=${1:?Pass the path to a PermitSDK.AspNet NuGet package}
version=${2:?Pass the expected package version}
entries=$(unzip -Z1 "$archive")
manifest=$(unzip -p "$archive" PermitSDK.AspNet.nuspec)

for field in '<id>PermitSDK.AspNet</id>' "<version>$version</version>" \
  '<readme>README.md</readme>' '<license type="file">LICENSE</license>' \
  '<projectUrl>https://github.com/permitio/permit-aspnet</projectUrl>' \
  '<repository type="git" url="https://github.com/permitio/permit-aspnet"'; do
  if ! grep -Fq "$field" <<<"$manifest"; then
    echo "$archive is missing expected package metadata $field" >&2
    exit 1
  fi
done

for entry in README.md LICENSE lib/net{8,10,11}.0/PermitSDK.AspNet.{dll,xml}; do
  if ! grep -Fxq "$entry" <<<"$entries" || [[ $(unzip -p "$archive" "$entry" | wc -c) -eq 0 ]]; then
    echo "$archive is missing a nonempty $entry" >&2
    exit 1
  fi
done

while IFS= read -r entry; do
  case "$entry" in
  PermitSDK.AspNet.nuspec | LICENSE | README.md | .signature.p7s) ;;
  _rels/.rels | '[Content_Types].xml' | package/services/metadata/core-properties/*.psmdcp) ;;
  lib/net8.0/PermitSDK.AspNet.dll | lib/net8.0/PermitSDK.AspNet.xml) ;;
  lib/net10.0/PermitSDK.AspNet.dll | lib/net10.0/PermitSDK.AspNet.xml) ;;
  lib/net11.0/PermitSDK.AspNet.dll | lib/net11.0/PermitSDK.AspNet.xml) ;;
  *)
    echo "Unexpected file in $archive ($entry)" >&2
    exit 1
    ;;
  esac
done <<<"$entries"
