// KASH OS — configuration publique du site.
// Ne mets JAMAIS de mot de passe ni de clé secrète ici (pas de sb_secret_, service_role ou Client Secret).
window.KASH_OS_CONFIG = {
  supabaseUrl: "https://truadwwzfsdvmgwbqcga.supabase.co",      // https://ton-projet.supabase.co  (obligatoire pour amis + chat)
  supabaseKey: "sb_publishable_GWiPLgB1Ec3u8osAm3jqyg_COgooT1g",      // clé "Publishable" : sb_publishable_...
  spotifyClientId: "",  // facultatif : morceau en cours
  discordClientId: "",  // facultatif : bouton "Lier mon Discord"
  twitchClientId: "",   // facultatif : bouton "Connexion Twitch"
  turnServers: []       // facultatif : relais TURN pour les appels, ex. [{urls:"turn:serveur:443", username:"…", credential:"…"}]
};

// Après avoir publié l'installateur dans une release GitHub,
// remplace les champs entre guillemets, puis redéploie le ZIP Cloudflare.
// Exemple d'assetUrl :
// https://github.com/TON-PSEUDO/KASH-OS/releases/download/v0.8.0/KASH-OS-0.8.0-x64.exe
window.KASH_OS_RELEASE = {
  version: "0.11.3",
  assetUrl: "https://github.com/seyasse/KASH-OS/releases/download/v0.11.3/KASH-OS-0.11.3-x64.exe",
  releaseUrl: "https://github.com/seyasse/KASH-OS/releases"
};
