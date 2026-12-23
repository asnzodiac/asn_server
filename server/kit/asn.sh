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
stop1() { alive "$1" && kill "$(cat "$D/$1.pid")" && echo "✓ $1 stopped"; rm -f "$D/$1.pid"; }
ip() { command -v termux-wifi-connectioninfo >/dev/null && termux-wifi-connectioninfo 2>/dev/null | grep -o '"ip": "[^"]*' | cut -d'"' -f4; }
case "$1" in
  start)   termux-wake-lock 2>/dev/null; start1 jobs node asn.mjs; start1 movies node movies.mjs; [ -f "$D/host.on" ] && start1 host node host.mjs; true ;;
  stop)    stop1 jobs; stop1 movies; stop1 host ;;
  restart) "$0" stop; sleep 1; "$0" start ;;
  host)    case "$2" in
             on)  command -v cloudflared >/dev/null || { echo "First run: pkg install cloudflared"; exit 1; }
                  touch "$D/host.on"; start1 host node host.mjs ;;
             off) rm -f "$D/host.on"; stop1 host ;;
             *)   echo "asn host on | off" ;;
           esac ;;
  status)  [ -f "$D/host.on" ] && { alive host && echo "✓ host running" || echo "✗ host stopped"; }
           for n in jobs movies; do alive $n && echo "✓ $n running" || echo "✗ $n stopped"; done
           i=$(ip); [ -n "$i" ] && echo "Movies page: http://$i:8090"
           tail -3 "$D/asn.log" 2>/dev/null ;;
  logs)    tail -n "${2:-30}" "$D/asn.log" ;;
  test)    cd "$D" && node asn.mjs test "$2" ;;
  send)    cd "$D" && node asn.mjs send "$2" ;;
  telegram) stop1 host; cd "$D" && node asn.mjs telegram "$2"; "$0" restart ;;
  edit)    ${EDITOR:-nano} "$D/config.json" || exit 1
           node -e 'JSON.parse(require("fs").readFileSync(process.argv[1]))' "$D/config.json" 2>/dev/null \
             && "$0" restart || echo "✗ config.json has a typo (often a missing comma). Run: asn edit" ;;
  ip)      ip ;;
  *) echo "asn start | stop | restart | status | logs [n] | test <psc|watch|price|morning|reminders|net|heat> | send \"text\" | telegram | edit | host on|off | ip" ;;
esac
