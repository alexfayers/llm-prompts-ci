#!/bin/sh
# Checks that each tool in the registry $1 is installed in the Python $2 at its latest release:
# the tag in $LATEST from before the install, or the latest tag of $OWNER/<repo> now.
set -eu
fail() { printf '%s%s\n' "${GITHUB_ACTIONS:+::error::}" "upgrade-smoke: $*" >&2; exit 1; }
list="$(jq -r '.repos[] | "\(.package) \(.repo)"' "$1")"
printf '%s\n' "$list" | while read -r tool repo; do
    tag="$(printf '%s' "$LATEST" | jq -r --arg tool "$tool" '.[$tool]')"
    version="$("$2" -c 'import sys; from importlib.metadata import version; print(version(sys.argv[1]))' "$tool")"
    if [ "v$version" != "$tag" ]; then
        tag="$(gh release view -R "$OWNER/$repo" --json tagName -q .tagName)" || tag=""
        [ -n "$tag" ] || fail "could not read the latest release of $OWNER/$repo for $tool, installed at $version"
    fi
    echo "$tool: installed $version, latest release $tag"
    [ "v$version" = "$tag" ] || fail "$tool is installed at $version, not its latest release $tag"
done
