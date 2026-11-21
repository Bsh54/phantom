#!/bin/bash
# Récupère la session Baileys 22997426540 depuis le VPS Sell4Me vers ce projet.
# Ensuite, désactive l'agent dans Sell4Me pour éviter le conflit Baileys (un même
# numéro WhatsApp ne peut avoir qu'un seul socket live).
#
# Usage: bash scripts/import-session.sh

set -e
KEY=~/.ssh/ife_backup_key
HOST=root@31.207.35.70
AGENT=e3cf0a70-6986-4451-a949-34f4e28016eb
LOCAL_DIR="$(dirname "$0")/../data/wa-session"

echo "[1/3] Session dir on VPS:"
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "ls /var/lib/docker/volumes/sell4me-wa-sessions/_data/${AGENT} | head -5 && echo ..."

echo "[2/3] Downloading session into ${LOCAL_DIR}"
mkdir -p "$LOCAL_DIR"
scp -i "$KEY" -o StrictHostKeyChecking=no -r \
  "$HOST:/var/lib/docker/volumes/sell4me-wa-sessions/_data/${AGENT}/*" \
  "$LOCAL_DIR/"

echo "[3/3] Disabling Sell4Me agent to free the Baileys slot"
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "docker exec sell4me-prod-postgres psql -U sell4me -d sell4me -c \"UPDATE whatsapp_sessions SET status='disconnected' WHERE agent_id='${AGENT}';\""

# Also tell the Sell4Me worker to disconnect its socket for this agent.
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "docker exec sell4me-prod-redis redis-cli LPUSH wa:commands '{\"cmd\":\"disconnect\",\"agentId\":\"${AGENT}\"}'"

echo ""
echo "Done. Start the perso client:"
echo "  npm start"
echo ""
echo "If you want to roll back the Sell4Me stealth patches now that your"
echo "number lives in this project instead, see scripts/revert-sell4me-patches.sh"
