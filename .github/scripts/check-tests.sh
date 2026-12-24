#!/usr/bin/env bash
set -euo pipefail

results=${1:?Usage: check-tests.sh TEST_DIRECTORY}
shopt -s nullglob
if [[ ${GITHUB_EVENT_NAME:-} == pull_request && ! ${COVERAGE_BASE:-} =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Cannot check changed lines without the pull request base."
  exit 1
fi

# Compare the tested merge commit to the PR base. NSwag output is checked by regeneration.
changes="$results/changed-lines.txt"
if [[ -n ${COVERAGE_BASE:-} ]]; then
  git diff --no-prefix --ignore-all-space --unified=0 "$COVERAGE_BASE" -- \
    'src/*.cs' ':!src/Services/PdpService.cs' ':!src/Services/PdpService.Contracts.cs' |
    awk '/^\+\+\+ src\// {sub(/^\+\+\+ src\//, ""); file=$0}
         /^@@ / {
           count=split(substr($3,2),range,",") == 1 ? 1 : range[2]
           for (i=0; i<count; i++) print file ":" (range[1]+i)
         }' >"$changes"
fi

for framework in net8.0 net10.0 net11.0; do
  trx=("$results/$framework/PermitSDK.AspNet.Tests_${framework}_"*.trx)
  if [[ ${#trx[@]} != 1 ]]; then
    echo "::error::Expected one test report for $framework."
    exit 1
  fi
  if ! yq -p=xml -o=json '.TestRun.ResultSummary.Counters' "${trx[0]}" |
    jq -e '(.["+@total"] | tonumber) > 0 and .["+@total"] == .["+@passed"]' >/dev/null; then
    echo "::error::Expected a nonempty, fully passing test run on $framework."
    exit 1
  fi
done

# Coverlet would replace System.Text.Json on .NET 8.
for framework in net10.0 net11.0; do
  xml=("$results/$framework/coverage.cobertura."*.xml)
  if [[ ${#xml[@]} != 1 ]]; then
    echo "::error::Expected one coverage file for $framework."
    exit 1
  fi

  lines="$results/$framework/lines.txt"
  yq -p=xml -o=json '.coverage.packages.package' "${xml[0]}" |
    jq -r '[.] | flatten[] | select(.["+@name"] == "PermitSDK.AspNet")
      | [.classes.class] | flatten[] | .["+@filename"] as $file | [.lines.line] | flatten[]
      | select(. != null) | "\($file):\(.["+@number"]) \(.["+@hits"] | tonumber)"' >"$lines"
  if ! awk '$2 > 0 {covered++} END {exit !covered}' "$lines"; then
    echo "::error::Missing SDK line coverage on $framework."
    exit 1
  fi
  if [[ -s $changes ]]; then
    echo "Changed SDK lines on $framework"
    awk 'NR==FNR {changed[$1]; next}
         $1 in changed {hits[$1]+=$2}
         END {
           for (line in hits) {
             total++
             if (hits[line]>0) covered++
             else print "Missed " line
           }
           printf "%d/%d executable lines covered\n", covered, total
           if (100*covered < 70*total) {
             print "::error::Cover at least 70% of changed SDK lines."
             exit 1
           }
         }' "$changes" "$lines"
  fi
done
