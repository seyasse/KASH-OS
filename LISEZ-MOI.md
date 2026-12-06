# KASH OS 0.10 — application Windows

## Mettre à jour GitHub
1. Dans ton dépôt `KASH-OS` : **Add file > Upload files**.
2. Glisse **le contenu** du dossier extrait (pas le ZIP). GitHub remplace les fichiers qui ont le même nom.
3. **Commit changes**.
4. **Releases > Create a new release**, nouveau tag `v0.11.3`, titre `KASH OS 0.11.3`, **Publish release**.
5. Onglet **Actions** : attends le rond vert (5 à 10 min). `KASH-OS-0.11.3-x64.exe` apparaît dans la release.
6. Ensuite seulement, envoie le ZIP du site sur Cloudflare.

## Nouveautés
- Taille des icônes de la bibliothèque réglable (très grandes, grandes, moyennes, petites, liste ; Ctrl + molette). Par défaut : moyennes, bien plus petites qu'avant.
- Mode flottant : petite fenêtre toujours au premier plan en bas à droite (bouton ⧉), épingle 📌 pour garder la fenêtre au premier plan, et icône dans la zone de notification de Windows (clic = afficher/masquer).
- Spotify : vrai curseur de volume (0 à 100 %) qui règle le volume de KASH OS dans Windows, en plus du bouton muet et du lien vers le mélangeur.
- Montage intégré (bouton « Éditer » sur chaque clip) : découpe début/fin, format vertical 9:16 pour TikTok, sans son, export en MP4 (l'original est gardé), suppression. Le moteur de montage (ffmpeg) est embarqué dans l'installateur.
- Replay à durée exacte (5 s à 20 min, durée personnalisée possible) : la fin du replay est découpée pile à la durée choisie.
- Replay instantané (Studio clips) : 15 s, 30 s, 1 min ou 3 min max. L'app filme en continu ; la touche F7 (réglable) sauvegarde les derniers instants (durée réelle entre N et 2N secondes).
- Spotify : bouton « Couper le son » et bouton « Volume Windows » (ouvre le mélangeur pour baisser KASH OS). Les clips ne s'écrasent plus s'ils démarrent dans la même milliseconde.
- Ping automatique de Supabase 2 fois par semaine (évite la mise en pause du plan gratuit) ; support facultatif d'un serveur relais TURN pour les appels (config.js › turnServers).
- Appels vocaux entre amis (bouton « Appeler » dans le chat) : voix directe d'un PC à l'autre, ping affiché pendant l'appel. IMPORTANT : relance le fichier `supabase.sql` dans Supabase (SQL Editor) avant de publier.
- Pochettes trouvées automatiquement sur internet (recherche par nom sur Steam) pour les jeux Epic / manuels.
- Mises à jour automatiques : à partir de la 0.11.3, l'app se met à jour toute seule à chaque nouvelle release (la 0.11.3 elle-même doit être installée à la main une fois).
- Playlists Spotify par lien, sans Client ID : colle un lien, lance, choisis le morceau dans le lecteur.
- Vidéos en MP4 (WebM en option), captures d'écran en PNG ou JPEG.
- Raccourci clavier global pour démarrer / arrêter un clip (F9 par défaut, réglable dans Paramètres).
- Liaison de comptes guidée (Steam, Epic, Riot, Twitch, YouTube, TikTok, Roblox, Discord, Spotify).
- Pochettes des jeux (Steam automatiques, icône des autres jeux, image personnalisable avec le bouton 🖼).
- Photo de profil (Amis & chat > Mon profil).
