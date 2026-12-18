#!/usr/bin/env bash
# The Sift verify action's one step. Inputs come in as environment variables
# (never pasted into the script), so a report name can't run as a command.
# Exit 0 every report passed, 1 a figure failed, 2 Sift could not run.
set -uo pipefail

version="${SIFT_VERSION:-}"
if [ -z "$version" ]; then
  version=$(node -p 'require(process.argv[1]).version' "$SIFT_ACTION_PATH/../../packages/siftdata/package.json")
fi
# SIFT_CMD lets the action's own tests run a local build instead of npm.
read -r -a cmd <<< "${SIFT_CMD:-npx -y @heyife/siftdata@$version}"

args=(--ledger "$SIFT_LEDGER_FILE")
[ -n "${SIFT_RULES:-}" ] && args+=(--rules "$SIFT_RULES")
[ -n "${SIFT_AS_OF:-}" ] && args+=(--as-of "$SIFT_AS_OF")
[ "${SIFT_DATA_HERE:-false}" != "true" ] && args+=(--no-data)
[ "${SIFT_REQUIRE_FIGURES:-true}" = "true" ] && args+=(--require-figures)

summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
output="${GITHUB_OUTPUT:-/dev/null}"
worst=0
reports=()
shopt -s nullglob globstar
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"; line="${line%"${line##*[![:space:]]}"}"
  [ -z "$line" ] && continue
  # One line is one path or glob: expanded, never split on spaces.
  if [ -e "$line" ]; then matched=("$line"); else IFS=$'\n'; matched=($line); IFS=$' \t\n'; fi
  found=0
  for m in "${matched[@]}"; do
    if [ -f "$m" ]; then reports+=("$m"); found=1; fi
  done
  if [ $found -eq 0 ]; then
    echo "::error::No report matches $line"
    worst=2
  fi
done <<< "$SIFT_REPORTS"

if [ ${#reports[@]} -eq 0 ] && [ $worst -eq 0 ]; then
  echo "::error::No reports to check. Set reports to one or more files."
  worst=2
fi

echo "## Sift verify" >> "$summary"
for report in "${reports[@]}"; do
  echo "::group::$report"
  text=$("${cmd[@]}" verify "$report" "${args[@]}" 2>&1)
  code=$?
  echo "$text"
  echo "::endgroup::"
  last=$(printf '%s\n' "$text" | grep -E '^(Result:|Sift could not)' | tail -1)
  case $code in
    0) echo "- pass \`$report\`: ${last#Result: }" >> "$summary" ;;
    1) echo "::error file=$report::Sift verify failed: ${last#Result: }"
       echo "- FAIL \`$report\`: ${last#Result: }" >> "$summary"
       [ $worst -lt 1 ] && worst=1 ;;
    *) echo "::error file=$report::${last:-Sift could not run}"
       echo "- could not run \`$report\`: ${last:-Sift could not run}" >> "$summary"
       worst=2 ;;
  esac
done

echo "result=$([ $worst -eq 0 ] && echo pass || echo fail)" >> "$output"
exit $worst
