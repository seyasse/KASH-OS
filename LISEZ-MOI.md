# KASH OS — application Windows

Ce dossier est le projet de l'application. Tu n'as rien à installer : GitHub fabrique l'installateur (.exe) pour toi.

1. Dans ton dépôt GitHub `KASH-OS`, clique sur **Add file > Upload files**.
2. Glisse **le contenu** de ce dossier (pas le ZIP) : `main.js`, `preload.js`, `package.json`, `lib`, `build`, `site`, `.github`.
   Si le dossier `.github` n'apparaît pas après l'envoi, crée-le à la main (voir plus bas).
3. Clique sur **Commit changes**.
4. Va dans **Releases > Create a new release**, tape le tag `v0.9.0`, clique sur **Create new tag**, titre `KASH OS 0.9.0`, puis **Publish release**.
5. Ouvre l'onglet **Actions** : « Build Windows installer » tourne (5 à 10 minutes). Quand il est vert, le fichier `KASH-OS-0.9.0-x64.exe` apparaît dans la release.
6. Envoie ensuite le ZIP du site sur Cloudflare : le bouton « Télécharger pour Windows » s'active.

## Créer `.github` à la main si besoin
**Add file > Create new file**, nom : `.github/workflows/build.yml` (tape les `/` pour créer les dossiers), puis colle le contenu du fichier `build.yml` de ce dossier et **Commit changes**.

## Dans l'application
- Spotify : Client ID dans Paramètres, redirection `http://127.0.0.1:48371/callback`.
- Clips : enregistrés dans Vidéos / Kash OS Clips.
