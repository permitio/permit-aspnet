# shellcheck shell=bash
# Source this file to read what nuget.org has published.
# shellcheck source=.github/scripts/package.sh
source "$(dirname "${BASH_SOURCE[0]}")/package.sh"

# nuget.org usually lists a version after 4 to 15 minutes. With 15 seconds between them, these
# checks take 30 minutes. Everything that a job waits for shares them.
checks_left=120

fail() {
  echo "::error::$1"
  exit 1
}

# Returns 1 if the file does not exist and 2 if there was no clear answer.
fetch() {
  local status
  status=$(curl --silent --show-error --location --proto '=https' --retry 3 --max-time 120 \
    --user-agent "$GITHUB_REPOSITORY" --output "$2" --write-out '%{http_code}' "$1") || return 2
  case $status in
  200) ;;
  404) return 1 ;;
  *) return 2 ;;
  esac
}

# Customers can install a version only once the version list has it.
fetch_package() {
  local version=$1 file=$2 listed id address
  id=$(tr '[:upper:]' '[:lower:]' <<<"$package_id")
  address=https://api.nuget.org/v3-flatcontainer/$id
  fetch "$address/index.json" "$file.versions" || return 2
  listed=$(jq --arg version "$version" 'any(.versions[]; . == $version)' "$file.versions") ||
    return 2
  [[ $listed == true ]] || return 1
  fetch "$address/$version/$id.$version.nupkg" "$file"
}

fetch_symbols() {
  fetch "https://www.nuget.org/api/v2/symbolpackage/$package_id/$1" "$2"
}

# Usage: wait_for fetch_package|fetch_symbols VERSION FILE. Returns 1 when the time is over.
wait_for() {
  until "$@"; do
    checks_left=$((checks_left - 1))
    if ((checks_left <= 0)); then return 1; fi
    sleep 15
  done
}

# nuget.org adds its signature to a package, so the bytes of the archive differ. Every other
# file must be there and the same.
same_contents() {
  local built=$1 published=$2 folder
  if [[ $(contents "$built") != "$(contents "$published")" ]]; then return 1; fi
  folder=$(mktemp -d "$RUNNER_TEMP/compare.XXXXXXXX")
  unzip -q "$built" -d "$folder/built" || return 1
  unzip -q "$published" -d "$folder/published" || return 1
  diff --recursive --brief --exclude=.signature.p7s "$folder/built" "$folder/published"
}

contents() {
  unzip -Z1 "$1" | grep -Fxv .signature.p7s | LC_ALL=C sort
}
