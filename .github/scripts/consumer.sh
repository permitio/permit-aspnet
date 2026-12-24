#!/usr/bin/env bash
set -euo pipefail

# Install the package in a new application on .NET 9 and on each .NET version of the package, as a
# customer would, and run it. Usage: consumer.sh [FOLDER]. Without a folder, the package comes
# from nuget.org.
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=.github/scripts/package.sh
source "$scripts/package.sh"
frameworks=$(target_frameworks)
version=$(package_version)
built=$RUNNER_TEMP/nuget/$package_id.$version.nupkg
work=$(mktemp -d "$RUNNER_TEMP/consumer.XXXXXXXX")
# A cache of its own, so that the package can only come from the source.
export NUGET_PACKAGES=$work/packages

source="" mapping=""
if (($#)); then
  # Only the folder may provide the package itself.
  source="<add key=\"tested\" value=\"$1\" />"
  mapping="<packageSource key=\"tested\"><package pattern=\"$package_id\" /></packageSource>"
fi
cat >"$work/nuget.config" <<XML
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    $source
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
    $mapping
  </packageSourceMapping>
</configuration>
XML

for framework in $frameworks net9.0; do
  # An application on .NET 9 gets the library for .NET 8.
  target=${framework/net9.0/net8.0}
  major=${framework#net}
  major=${major%.0}
  mkdir "$work/$framework"
  cd "$work/$framework"
  sdk=$(dotnet --list-sdks | awk -v major="$major" -F '[. ]' '$1 == major {found = $0}
    END {sub(/ .*/, "", found); print found}')
  if [[ -z $sdk ]]; then
    echo "::error::Install the .NET $major SDK to test the package with it."
    exit 1
  fi
  printf '{"sdk": {"version": "%s", "rollForward": "disable"}}\n' "$sdk" >global.json
  dotnet new web --name Consumer --output . --framework "$framework" --no-restore
  cp "$scripts/consumer/Program.cs" Program.cs
  dotnet add package "$package_id" --version "$version"
  dotnet build --configuration Release -warnaserror
  output=bin/Release/$framework
  library=$package_id.dll
  if ! unzip -p "$built" "lib/$target/$library" | cmp - "$output/$library"; then
    echo "::error::The project for $framework did not get the tested library."
    exit 1
  fi
  dotnet "$output/Consumer.dll" "$version" "$major"
done
