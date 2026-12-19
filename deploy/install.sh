#!/usr/bin/env bash
# Install the private-tier runner on this box (minipc-1). Idempotent.
#   deploy/install.sh              # clone (read-only until the deploy key is added), units, timer
# The write deploy key is created here but NOT added to GitHub: that is a founder step,
# printed at the end. Until it is added the timer still fetches and commits locally, and the push fails loudly.
set -euo pipefail
DIR="$HOME/.local/share/dekimu-provenance"
KEY="$HOME/.ssh/provenance_deploy"
mkdir -p "$HOME/.ssh" "$HOME/.config/systemd/user" "$HOME/.config/dekimu"
chmod 700 "$HOME/.ssh"
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "provenance-runner@$(hostname)" -f "$KEY"

# Host alias so this key is used for this repo only.
if ! grep -q "^Host github-provenance$" "$HOME/.ssh/config" 2>/dev/null; then
  cat >> "$HOME/.ssh/config" <<C

Host github-provenance
  HostName github.com
  User git
  IdentityFile $KEY
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
C
  chmod 600 "$HOME/.ssh/config"
fi

# Clone over https (public repo: no credential needed to read), push over the deploy key.
[ -d "$DIR/.git" ] || git clone -q https://github.com/dekimuhq/provenance.git "$DIR"
git -C "$DIR" remote set-url --push origin git@github-provenance:dekimuhq/provenance.git
git -C "$DIR" fetch -q origin main && git -C "$DIR" checkout -q main && git -C "$DIR" merge -q --ff-only origin/main

cp "$DIR/deploy/dekimu-provenance.service" "$DIR/deploy/dekimu-provenance.timer" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now dekimu-provenance.timer
loginctl show-user "$USER" -p Linger --value | grep -q yes || echo "WARN: linger is off — user timers stop without a session (loginctl enable-linger $USER)"
echo "installed. Public key to add as a WRITE deploy key on dekimuhq/provenance:"
cat "$KEY.pub"
