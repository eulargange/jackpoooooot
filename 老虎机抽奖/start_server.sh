#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
port=8099
case "${1:-}" in
    ''|-*) ;;
    *) port=$1; shift ;;
esac
exec python3 "$script_dir/server.py" --port "$port" "$@"
