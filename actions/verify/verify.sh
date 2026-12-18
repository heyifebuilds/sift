#!/usr/bin/env bash
# The Sift verify action's one step. Inputs come in as environment variables
# (never pasted into the script), so a report name can't run as a command.
# Exit 0 every report passed, 1 a figure failed, 2 Sift could not run.
set -uo pipefail

version="${SIFT_VERSION:-}"
if [ -z "$version" ]; then
  version=$(node -p 'require(process.argv[1]).version' "$SIFT_ACTION_PATH/../../packages/siftdata/package.json" 2>/dev/null)
fi
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::Can't tell which Sift version to run. Set the version input."
  exit 2
fi

# Text from a report name or Sift's output, made safe for a workflow command:
# a newline in a file name can't start a command of its own.
esc() { local s="${1//%/%25}"; s="${s//$'\r'/%0D}"; printf '%s' "${s//$'\n'/%0A}"; }
escprop() { local s; s=$(esc "$1"); s="${s//:/%3A}"; printf '%s' "${s//,/%2C}"; }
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
    echo "::error::No report matches $(esc "$line")"
    worst=2
  fi
done <<< "$SIFT_REPORTS"

if [ ${#reports[@]} -eq 0 ] && [ $worst -eq 0 ]; then
  echo "::error::No reports to check. Set reports to one or more files."
  worst=2
fi

echo "## Sift verify" >> "$summary"
for report in "${reports[@]}"; do
  echo "::group::$(esc "$report")"
  text=$("${cmd[@]}" verify "$report" "${args[@]}" 2>&1)
  code=$?
  printf '%s\n' "$text" | sed 's/^::/: :/'
  echo "::endgroup::"
  last=$(printf '%s\n' "$text" | grep -E '^(Result:|Sift could not)' | tail -1)
  # No result line means Sift did not run (npx could not fetch it, say).
  if [ -z "$last" ] || [[ "$last" == "Sift could not"* ]]; then code=2; fi
  name=$(esc "$report")
  case $code in
    0) echo "- pass \`$name\`: ${last#Result: }" >> "$summary" ;;
    1) echo "::error file=$(escprop "$report")::Sift verify failed: $(esc "${last#Result: }")"
       echo "- FAIL \`$name\`: ${last#Result: }" >> "$summary"
       [ $worst -lt 1 ] && worst=1 ;;
    *) echo "::error file=$(escprop "$report")::$(esc "${last:-Sift could not run: no result from siftdata}")"
       echo "- could not run \`$name\`: ${last:-no result from siftdata}" >> "$summary"
       worst=2 ;;
  esac
done

echo "result=$([ $worst -eq 0 ] && echo pass || echo fail)" >> "$output"
exit $worst
