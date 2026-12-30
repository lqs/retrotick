<div lang="fr">

# RetroTick

[English](./README.md) | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a> | <a lang="ja" href="./README.ja.md">日本語</a>

Fait tourner de vieux programmes Windows et DOS dans un onglet de navigateur. Déposez un `.exe` sur la page et il démarre. Il n'y a pas de Windows derrière, et rien à installer.

### [retrotick.com](https://retrotick.com/)

<img src="./docs/screenshots/desktop.webp" width="840" alt="Alerte rouge, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 et Prince of Persia côte à côte" />

Un seul onglet, cinq programmes en même temps : Alerte rouge, Age of Empires: The Rise of Rome, 3D Pinball, Jazz Jackrabbit 2 et Prince of Persia pour DOS.

<img src="./docs/screenshots/pal.webp" width="416" alt="Chinese Paladin, un jeu DOS" /> <img src="./docs/screenshots/3d-maze.webp" width="416" alt="L'écran de veille Labyrinthe 3D" />

Chinese Paladin (DOS) et l'écran de veille Labyrinthe 3D (OpenGL).

## Fonctionnement

Le code x86 est exécuté par [v86](https://github.com/copy/v86), qui le compile à la volée en WebAssembly. D'habitude, v86 démarre un PC complet avec son système d'exploitation. RetroTick n'en utilise que le processeur et répond lui-même aux appels système du programme, en TypeScript.

| Programme | Exécution |
|---|---|
| Win32 (PE) | Anneau 3, un répertoire de pages par processus, threads préemptifs et gestion structurée des exceptions |
| Windows 3.x (NE) | Anneau 3 sur des sélecteurs LDT, avec KERNEL, USER et GDI en 16 bits |
| DOS (MZ, COM) | Mode réel sur un PC nu, services BIOS et DOS fournis par RetroTick |
| Extensions DOS | Les programmes DJGPP chargent le vrai CWSDPMI, qui tourne lui aussi dans l'émulateur |
| Windows CE (ARM) | Un petit interpréteur ARM à part, limité aux programmes simples |

Les fenêtres et les contrôles sont dessinés avec Canvas et HTML. DirectDraw s'affiche dans un canvas, DirectSound est mixé dans Web Audio, OpenGL 1.x est traduit en WebGL2 et Direct3D 6 est dessiné par logiciel. La musique MIDI est jouée par un synthétiseur intégré, compatible General MIDI et GS, dont tous les sons sont calculés par des formules. Les programmes DOS disposent de VGA, Sound Blaster, AdLib, Gravis Ultrasound, du haut-parleur PC, d'EMS et de XMS. Les fichiers, le registre et les réglages INI sont conservés dans IndexedDB : les parties sauvegardées survivent au rechargement de la page.

RetroTick ouvre aussi les fichiers `.hlp` et montre les icônes, dialogues, menus et autres ressources d'un exécutable.

## Ce qui tourne

- Jeux : Alerte rouge, Age of Empires, Uncharted Waters IV, Commandos (testé jusqu'à la première mission), Jazz Jackrabbit 2, 3D Pinball, FreeCell, Solitaire, Démineur, SkiFree, Prince of Persia, Chinese Paladin
- Programmes : Calculatrice, Bloc-notes, Gestionnaire des tâches, Invite de commandes, Magnétophone, Winamp, PuTTY (s'ouvre, mais ne peut pas se connecter), QBasic
- Écrans de veille : Labyrinthe 3D, Tuyaux 3D, Boîte à fleurs, Mystify, Champ d'étoiles, Bézier, Texte défilant

Les petits programmes s'ajoutent depuis la fenêtre d'accueil. Pour les gros jeux, il faut votre propre exemplaire : déposez le dossier entier sur le bureau.

Environ 2 500 fonctions d'API sont enregistrées, dont bon nombre ne font rien. Direct3D s'arrête à la version 6, les connexions réseau manquent et le dessin GDI ignore l'échelle des modes de mappage.

## Développement

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # produit dist/
```

Les tests exécutent les programmes dans Node.js, sans navigateur :

```bash
npx tsx tests/test-v86-kernel-hello.mjs
```

Beaucoup utilisent des programmes du dossier `examples/`, qui n'est pas dans le dépôt.

[`CLAUDE.md`](./CLAUDE.md) décrit l'organisation du code et la marche à suivre pour faire tourner un nouveau programme. L'essentiel du travail consiste à trouver ce que fait réellement Windows, puis à l'implémenter. Une correction doit être juste pour tous les programmes ; merci de ne pas ajouter de cas particulier pour un seul. Les pull requests sont bienvenues, écrites à la main ou avec un outil d'IA.

## Licence

[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Faites-en ce que vous voulez, sans attribution. La première version du code a été entièrement générée par IA.

Les dépendances gardent leur licence : BSD 2-Clause pour v86, MIT pour Preact, fflate et clsx.

`public/dos/cwsdpmi.bin` est CWSDPMI r7, Copyright (C) 1995-2010 Charles W Sandmann, distribué sans modification (compressé avec gzip). Vous avez le droit d'en recevoir le code source et les mises à jour binaires ; les deux se trouvent dans l'[archive DJGPP](http://www.delorie.com/pub/djgpp/current/v2misc/) (`csdpmi7s.zip`, `csdpmi7b.zip`).

[Fusion Pixel Font](https://github.com/TakWolf/fusion-pixel-font), dans `public/fonts/`, est sous licence SIL OFL 1.1. Elle sert à dessiner les petits textes sur les bitmaps.

Les programmes montrés ici, les noms de produits et les marques appartiennent à leurs propriétaires. RetroTick n'est affilié à aucun d'eux. Si vous détenez les droits d'un programme d'exemple et souhaitez son retrait, ouvrez une issue.

</div>
