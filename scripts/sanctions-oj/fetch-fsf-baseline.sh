#!/usr/bin/env bash
# Fetch the apps' archived 16-Dec FSF copy (public Vercel Blob, hash-named) for the
# route-2 coverage baseline. Reads only the STORE ID out of a blob token (never prints
# the token), downloads, and refuses unless the bytes hash to the pinned sha256.
# usage: fetch-fsf-baseline.sh <env-file-with-BLOB_READ_WRITE_TOKEN> [out-file]
set -euo pipefail
SHA=cfe604b9f657756672a38daad9cdcb70ab7e57482eaef5e723faf481ee7de5a7
envfile=${1:?usage: $0 <env-file> [out-file]}
out=${2:-/home/deki/Documents/Projects/provenance/out/fsf-20261216-FULL-1_1.csv}
tok=$(grep -E '^BLOB_READ_WRITE_TOKEN=' "$envfile" | head -1 | cut -d= -f2- | tr -d '"')
[[ $tok =~ ^vercel_blob_rw_([A-Za-z0-9]+)_ ]] || { echo "no vercel_blob_rw_ token in $envfile" >&2; exit 1; }
store=$(printf %s "${BASH_REMATCH[1]}" | tr 'A-Z' 'a-z')
mkdir -p "$(dirname "$out")"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
code=$(curl -sS --max-time 120 -o "$tmp" -w '%{http_code}' "https://$store.public.blob.vercel-storage.com/sanctions-archive/$SHA.csv")
[[ $code == 200 ]] || { echo "HTTP $code from store $store (wrong env file / store?)" >&2; exit 1; }
got=$(sha256sum "$tmp" | cut -d' ' -f1)
[[ $got == "$SHA" ]] || { echo "sha256 mismatch: $got" >&2; exit 1; }
mv "$tmp" "$out"; trap - EXIT
echo "OK $(wc -c <"$out") bytes -> $out"
