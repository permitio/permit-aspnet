#!/usr/bin/env bash
set -euo pipefail

number='(0|[1-9][0-9]*)'
tag_pattern="^$number\\.$number\\.$number(-[a-z][a-z0-9-]*(\\.$number)?)?$"
if [[ ! $RELEASE_TAG =~ $tag_pattern || $GITHUB_REF != "refs/tags/$RELEASE_TAG" ]]; then
  echo "::error::Release tags must match the published version, such as 1.2.3 or 1.2.3-rc.1."
  exit 1
fi
prerelease=false
if [[ $RELEASE_TAG == *-* ]]; then
  prerelease=true
fi
if [[ $RELEASE_PRERELEASE != "$prerelease" ]]; then
  echo "::error::The release prerelease flag must agree with the version suffix."
  exit 1
fi
if [[ $(git rev-parse HEAD) != "$GITHUB_SHA" ]] ||
  ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main; then
  echo "::error::The release commit must already be on main."
  exit 1
fi
version=$(dotnet msbuild src/PermitSDK.AspNet.csproj -nologo -getProperty:PackageVersion)
if [[ $RELEASE_TAG != "$version" ]]; then
  echo "::error::The tag and the SDK project's PackageVersion must match."
  exit 1
fi
