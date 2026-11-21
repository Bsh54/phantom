# WhatsApp perso

Client WhatsApp personnel autonome, basé sur Baileys, avec:
- UI web type WhatsApp (chat list + conversation)
- Stealth mode: pas de 2e trait gris chez l'expéditeur (patches Baileys appliqués au `postinstall`)
- Log hiérarchique de tous les messages dans `data/logs/<jid>/YYYY-MM-DD.ndjson`
- SQLite pour recherche rapide (`data/messages.db`)

## Installation

```
cd C:/Users/HP/Downloads/WhatsappPerso
npm install
```

Le `postinstall` applique automatiquement 3 patches à Baileys (`src/patches/apply.cjs`).

## Lancer

Dev (hot reload):
```
npm run dev
```

Prod:
```
npm run build
npm start
```

Puis ouvrir http://127.0.0.1:3300

Au premier lancement, scanner le QR depuis WhatsApp > Appareils liés. Pour appairer par numéro:
```
WA_PAIRING_PHONE=22997426540 npm run dev
```

## Importer une session Baileys existante

Pour reprendre une session déjà liée (ex: depuis Sell4Me sur le VPS), copier le contenu du dossier `.wa-sessions/<agent_id>/` dans `data/wa-session/`:

```
scp -i ~/.ssh/ife_backup_key -r \
  root@31.207.35.70:/var/lib/docker/volumes/sell4me-wa-sessions/_data/e3cf0a70-6986-4451-a949-34f4e28016eb/* \
  ./data/wa-session/
```

Puis lancer `npm run dev`, aucun rescan nécessaire.

## Logs

Chaque message est écrit dans:
1. `data/messages.db` (SQLite, consultable via l'UI)
2. `data/logs/<jid-safe>/YYYY-MM-DD.ndjson` (texte, une ligne JSON par message, grep-able)

Exemple:
```
data/logs/22946995599@s.whatsapp.net/2026-11-17.ndjson
```

## Config

Variables d'environnement:
- `PORT` — port HTTP (défaut 3300)
- `HOST` — interface (défaut 127.0.0.1, mettre 0.0.0.0 pour LAN)
- `WA_PAIRING_PHONE` — numéro pour appairage par code (sinon QR)
