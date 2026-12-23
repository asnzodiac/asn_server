#!/data/data/com.termux/files/usr/bin/bash
# ASN Server setup: run inside Termux on the old phone.
#   curl -fsSL https://asnzodiac.github.io/asn_server/server/kit/setup.sh | bash
# Safe to run again (it never overwrites your config.json).
set -e
BASE="${ASN_BASE:-https://asnzodiac.github.io/asn_server/server/kit}"
echo "== ASN Server setup =="
echo "1/4 Installing Node.js and Termux:API tools (a few minutes the first time)…"
pkg update -y >/dev/null 2>&1 || true
pkg install -y nodejs termux-api >/dev/null
echo "2/4 Downloading the asn server files…"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]:-/nonexistent/x}")" 2>/dev/null && pwd || true)"
mkdir -p ~/asn ~/media
cd ~/asn
# run from the unzipped folder (bash setup.sh) to use those files; otherwise download them
for f in asn.mjs movies.mjs host.mjs asn.sh config.example.json; do
  if [ -f "$SRC/$f" ]; then [ "$SRC" -ef . ] || cp "$SRC/$f" "$f"; else curl -fsSL "$BASE/$f" -o "$f"; fi
done
chmod +x asn.sh
# moving from the old "kutti" install: stop it, keep its settings, remove its autostart
if [ -d ~/kutti ]; then
  bash ~/kutti/kutti.sh stop >/dev/null 2>&1 || true
  for f in config.json state.json host-state.json; do [ -f ~/kutti/$f ] && [ ! -f $f ] && cp ~/kutti/$f $f; done
  sed -i '/# kutti autostart/d; /^kutti start/d' ~/.bashrc 2>/dev/null || true
  rm -f ~/.termux/boot/kutti.sh "$PREFIX/bin/kutti"
fi
[ -f config.json ] || cp config.example.json config.json
ln -sf ~/asn/asn.sh "$PREFIX/bin/asn"
echo "3/4 Start automatically when Termux opens (and after a reboot if Termux:Boot is installed)…"
grep -q "asn autostart" ~/.bashrc 2>/dev/null || cat >> ~/.bashrc <<'EOF'

# asn autostart: opening Termux starts the asn server if it isn't running
asn start >/dev/null 2>&1
EOF
mkdir -p ~/.termux/boot
printf '#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nasn start\n' > ~/.termux/boot/asn.sh
chmod +x ~/.termux/boot/asn.sh
echo "4/4 Starting…"
asn restart
echo
echo "Done! Next:"
echo "  • Telegram: run  asn telegram  and paste your bot token from @BotFather"
echo "  • Test:     asn test psc   |   asn send \"hello\""
echo "  • Movies:   copy videos into ~/media, open http://<phone-ip>:8090 on the TV"
echo "  • Keep it alive: Termux notification → 'Acquire wakelock'; Settings → Battery → Termux → no restrictions"
