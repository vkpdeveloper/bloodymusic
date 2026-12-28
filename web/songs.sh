#!/bin/sh
# The songs stay out of Git, so each build fetches them. A stalled download is tried again,
# and a missing song fails the build.
# Each name ends in a hash of the file: browsers keep songs for a year, so a changed
# song needs a new name, here and in app/stage.tsx.
set -e
cd "$(dirname "$0")"
curl -fsSL --retry 5 --connect-timeout 10 --speed-limit 20000 --speed-time 8 -Z --fail-early --create-dirs -o "public/audio/#1.m4a" \
  "https://pub-db5cc934f02943a19d855c11f462c1e9.r2.dev/earbleed/audio/{big-dawgs-e06539819c21,elephant-8ba6a02db720,jaan-pehchan-ho-a10b63d4abe0,aruarian-dance-d2bd0776b559,voodoo-child-3d7ce584c271}.m4a"
