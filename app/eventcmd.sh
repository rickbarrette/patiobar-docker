#!/usr/bin/env bash

host="http://127.0.0.1"
port=${PORT:-3000}
baseurl="${host}:${port}"


# Here be dragons! #
# (Don't change anything below) #

stationList="${RUNTIME_DIR:-/run/patiobar}/stationList"
savedStationList=~/.config/pianobar/stationList
currentSong="${RUNTIME_DIR:-/run/patiobar}/currentSong"
# rm ~/log
while read L; do
  # echo $L>>~/log
	k="`echo "$L" | cut -d '=' -f 1`"
	v="`echo "$L" | cut -d '=' -f 2`"
	export "$k=$v"
done < <(grep -e '^\(title\|artist\|album\|stationName\|songStationName\|pRet\|pRetStr\|wRet\|wRetStr\|songDuration\|songPlayed\|rating\|coverArt\|stationCount\|station[0-9]*\)=' /dev/stdin) # don't overwrite $1...




# POST to the web server with the named song fields as URL-encoded query parameters
postsong () {
	url=${baseurl}${1}
	shift
	args=()
	for field in "$@"; do
		args+=(--data-urlencode "${field}=${!field}")
	done
	curl -s -G -X POST "${args[@]}" "$url" >/dev/null 2>&1
}

stationList () {
	if [ -f "$stationList" ]; then
		rm "$stationList"
	fi

	end=`expr $stationCount - 1`
	
	for i in $(eval echo "{0..$end}"); do
		sn=station${i}
		eval sn=\$$sn
		echo "${i}:${sn}" >> "$stationList"
	done

	cmp -s "$stationList" "$savedStationList" || cp $stationList $savedStationList
}


case "$1" in
	songstart)
		echo -n "${artist},,,${title},,,${album},,,${coverArt},,,${rating},,,${stationName},,,${songStationName},,,end" > "$currentSong"
		stationList
		postsong /start/ title artist coverArt album rating stationName songStationName
		;;

#	songfinish)
#		;;

	songlove)
		postsong /lovehate/ rating
		;;

#	songshelf)
#		;;

	songban)
		postsong /lovehate/ rating
		;;

#	songbookmark)
#		;;

#	artistbookmark)
#		;;

esac

