#!/bin/sh
case "${NODE_OPTIONS:-}" in
  *max[-_]old[-_]space[-_]size*) ;;
  *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=6144" ;;
esac
exec /usr/local/node/bin/node "$@"
