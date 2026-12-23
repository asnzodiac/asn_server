#!/data/data/com.termux/files/usr/bin/bash
# asn: control the asn server.  asn start | stop | restart | status | logs | test <job> | send "text" | telegram | edit | ip
D=~/asn
alive() { p=$(cat "$D/$1.pid" 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }
start1() { # name, command...
  local n=$1; shift
  if alive "$n"; then echo "• $n already running"; return; fi
  (cd "$D" && setsid nohup "$@" > "$D/$n.out" 2>&1 < /dev/null & echo $! > "$D/$n.pid")
  sleep 1; alive "$n" && echo "✓ $n started" || { echo "✗ $n failed:"; tail -5 "$D/$n.out"; }
}
stop1() { # also ends an older copy that lost its pid file and still holds the port
  local f=$1.mjs; [ "$1" = jobs ] && f=asn.mjs
  alive "$1" && kill "$(cat "$D/$1.pid")" && echo "✓ $1 stopped"; rm -f "$D/$1.pid"
  pkill -f "^node $f\$" 2>/dev/null; true
}
bot() { if grep -Eq '"token": *"[0-9]+:' "$D/config.json"; then start1 host node host.mjs; else echo "• buttons: run  asn telegram  first"; fi; }
movies() { [ -f "$D/movies.off" ] || start1 movies node movies.mjs; }
ip() { command -v termux-wifi-connectioninfo >/dev/null && termux-wifi-connectioninfo 2>/dev/null | grep -o '"ip": "[^"]*' | cut -d'"' -f4; }
case "$1" in
  start)   termux-wake-lock 2>/dev/null; start1 jobs node asn.mjs; movies; bot ;;
  jobs)    stop1 jobs; sleep 1; start1 jobs node asn.mjs ;;   # used by the Telegram buttons
  movies)  stop1 movies; sleep 1; movies; true ;;
  stop)    stop1 jobs; stop1 movies; stop1 host ;;
  restart) bash "$0" stop; sleep 1; bash "$0" start ;;
  host)    case "$2" in
             on)  command -v cloudflared >/dev/null || { echo "First run: pkg install cloudflared"; exit 1; }
                  touch "$D/host.on"; stop1 host; sleep 1; bot ;;
             off) rm -f "$D/host.on"; stop1 host; sleep 1; bot ;;
             *)   echo "asn host on | off" ;;
           esac ;;
  status)  alive host && echo "✓ host (Telegram buttons) running" || echo "✗ host (Telegram buttons) stopped"
           for n in jobs movies; do if [ $n = movies ] && [ -f "$D/movies.off" ]; then echo "○ movies off"; else alive $n && echo "✓ $n running" || echo "✗ $n stopped"; fi; done
           i=$(ip); [ -n "$i" ] && echo "Movies page: http://$i:8090"
           tail -3 "$D/asn.log" 2>/dev/null ;;
  logs)    tail -n "${2:-30}" "$D/asn.log" ;;
  test)    cd "$D" && node asn.mjs test "$2" ;;
  send)    cd "$D" && node asn.mjs send "$2" ;;
  telegram) stop1 host; cd "$D" && node asn.mjs telegram "$2"; bash "$0" restart ;;
  edit)    ${EDITOR:-nano} "$D/config.json" || exit 1
           node -e 'JSON.parse(require("fs").readFileSync(process.argv[1]))' "$D/config.json" 2>/dev/null \
             && bash "$0" restart || echo "✗ config.json has a typo (often a missing comma). Run: asn edit" ;;
  ip)      ip ;;
  *) echo "asn start | stop | restart | status | logs [n] | test <psc|watch|price|morning|reminders|net|heat> | send \"text\" | telegram | edit | host on|off | ip" ;;
esac
