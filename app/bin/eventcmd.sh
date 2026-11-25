#!/bin/sh
# pianobar's event_command: forwards each event and its key=value lines to the web server.
exec curl -s -m 5 -X POST --data-binary @- "http://127.0.0.1:${PORT:-3000}/event/$1" > /dev/null 2>&1
