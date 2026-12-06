#!/bin/zsh
# The case the old 30-minute watcher deadline silently dropped: a window far
# enough out that the schedule outlives it.
cd /Users/sakshamgarg/Desktop/hush
sleep 240
pnpm ask 201 "$(date -v+40M +%H:%M)" "$(date -v+46M +%H:%M)" 2>&1 | tail -4
