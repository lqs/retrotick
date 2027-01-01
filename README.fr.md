<div lang="fr">

# RetroTick

<a lang="en" href="./README.md">English</a> | <b>Français</b> | <a lang="zh-Hans" href="./README.zh-Hans.md">简体中文</a> | <a lang="ja" href="./README.ja.md">日本語</a>

<img src="./docs/screenshots/desktop.webp" width="100%" alt="Half-Life, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 et Prince of Persia en même temps dans un seul onglet" />

**Ce sont les programmes d'origine.** Half-Life, Age of Empires, 3D Pinball, Jazz Jackrabbit 2 et Prince of Persia tournent en même temps dans un seul onglet de navigateur, chacun à partir de son `.exe` des années 1990, sans modification.

RetroTick exécute le code machine x86 contenu dans le `.exe` et implémente les API Windows et DOS que le programme appelle. Le Démineur qui y tourne est `winmine.exe`, pas une version JavaScript. Déposez votre propre `.exe` sur la page pour le lancer. Il n'y a pas besoin de Windows, ni de rien installer.

### [Jouer aux cinq sur retrotick.com →](https://retrotick.com/)

<table>
  <tr>
    <td width="33%"><img src="./docs/screenshots/red-alert.webp" alt="Alerte rouge" /><br /><b>Alerte rouge</b> · DirectDraw</td>
    <td width="33%"><img src="./docs/screenshots/word.webp" alt="Word 95" /><br /><b>Word 95</b> · Win32</td>
    <td width="33%"><img src="./docs/screenshots/doom2.webp" alt="DOOM II" /><br /><b>DOOM II</b> · DOS</td>
  </tr>
  <tr>
    <td width="33%"><img src="./docs/screenshots/chess.webp" alt="Chess" /><br /><b>Chess</b> · Windows 3.x</td>
    <td width="33%"><img src="./docs/screenshots/3d-maze.webp" alt="Labyrinthe 3D" /><br /><b>Labyrinthe 3D</b> · OpenGL</td>
    <td width="33%"><img src="./docs/screenshots/pal.webp" alt="Chinese Paladin" /><br /><b>Chinese Paladin</b> · DOS</td>
  </tr>
</table>

## Fonctionnement

Quand `winmine.exe` dessine une case du champ de mines :

1. Son code machine x86 s'exécute sur [v86](https://github.com/copy/v86), qui le traduit en WebAssembly à l'exécution.
2. Ce code appelle `BitBlt` par la table d'importation de l'exécutable. Le chargeur de RetroTick a fait pointer cette entrée vers un stub, qui exécute `int 0x2E`.
3. L'interruption passe le contrôle à JavaScript, et l'implémentation de `BitBlt` en TypeScript copie les pixels dans un canvas.

v86 sert d'habitude à démarrer un PC complet à partir d'une image disque contenant un système d'exploitation. RetroTick n'utilise que son émulation du processeur et implémente lui-même les interfaces de Windows et de DOS :

| Programme | Exécution |
|---|---|
| Win32 (PE) | Anneau 3, un répertoire de pages par processus, threads préemptifs et gestion structurée des exceptions |
| Windows 3.x (NE) | Anneau 3 sur des sélecteurs LDT, avec KERNEL, USER et GDI en 16 bits |
| DOS (MZ, COM) | Mode réel sur un PC nu, services BIOS et DOS fournis par RetroTick |
| Extensions DOS | Les programmes DJGPP chargent le vrai CWSDPMI, qui tourne lui aussi dans l'émulateur |
| Windows CE (ARM) | Un petit interpréteur ARM à part, limité aux programmes simples |

### Contrôles en HTML et CSS

Les contrôles standard sont des éléments DOM, placés en position absolue au-dessus du canvas de leur fenêtre. Quand un programme crée une fenêtre enfant d'une classe intégrée, RetroTick lit sa classe, sa position, ses bits de style, son texte et son état, puis affiche le composant Preact correspondant :

| Classe de fenêtre | Rendu |
|---|---|
| `BUTTON` | `<button>`, ou `<input>` pour les cases à cocher et les boutons radio. Le relief est fait avec `border-color` et un `box-shadow` interne |
| `EDIT` | `<input>`, ou `<textarea>` avec `ES_MULTILINE`. La sélection de texte et les méthodes de saisie sont celles du navigateur |
| `RICHEDIT` | Un élément `contenteditable` |
| `LISTBOX`, `COMBOBOX`, `SysListView32`, `SysTreeView32`, `SysTabControl32`, `msctls_progress32`, barres de défilement | Des composants de [`src/components/win2k/`](./src/components/win2k), avec les couleurs et les dimensions de Windows 2000 |

- **Entrée :** les événements DOM deviennent des messages de fenêtre. Un clic sur un `<button>` envoie `WM_COMMAND` à la fenêtre parente ; une saisie dans un `<input>` met à jour le texte de la fenêtre et envoie `EN_CHANGE`. La boucle de messages du programme les traite.
- **Sortie :** quand le programme modifie un contrôle, par exemple avec `SetWindowText`, le composant est rendu de nouveau.
- **Dessin par le programme :** un bouton owner-draw est un `<canvas>` que le programme peint en traitant `WM_DRAWITEM`. Les autres boutons sont recouverts d'un `<canvas>` transparent, pour les programmes qui dessinent par-dessus.

### Périphériques et stockage

- **Graphismes :** les surfaces DirectDraw sont affichées dans un canvas. Les appels OpenGL 1.x et Direct3D 9 sont traduits en WebGL2. Direct3D jusqu'à la version 6 utilise une rastérisation logicielle. Pour les programmes DOS, le VGA est émulé.
- **Son :** les tampons DirectSound sont mixés et joués par Web Audio. Pour les programmes DOS, Sound Blaster, AdLib, Gravis Ultrasound et le haut-parleur PC sont émulés.
- **MIDI :** un synthétiseur intégré, compatible General MIDI et GS, sans échantillons. Les notes sont calculées par synthèse additive à partir de 100 Ko de mesures spectrales d'instruments réels, et par des formules pour les autres sons.
- **Stockage :** les fichiers, le registre et les réglages INI sont conservés dans IndexedDB ; les parties sauvegardées survivent au rechargement de la page.

RetroTick ouvre aussi les fichiers `.hlp` et les images `.iso`, et montre les icônes, dialogues, menus et autres ressources d'un exécutable.

## Ce qui tourne

**Depuis la fenêtre d'accueil :** Half-Life: Uplink, Age of Empires (version d'essai), Jazz Jackrabbit 2 Shareware, la démo de Prince of Persia, 3D Pinball, Démineur, Solitaire, FreeCell, SkiFree, Reversi, 28 jeux du Microsoft Entertainment Pack, Labyrinthe 3D, Tuyaux 3D, Boîte à fleurs, QBasic, Invite de commandes.

**Avec votre propre exemplaire**, en déposant le dossier entier sur le bureau : Alerte rouge, DOOM II, Age of Empires: The Rise of Rome, Uncharted Waters IV, Commandos (testé jusqu'à la première mission), Chinese Paladin, Word, Excel et PowerPoint 95, Winamp, PuTTY (s'ouvre, mais ne peut pas se connecter).

**Ce qui manque :** environ 2 500 fonctions d'API sont enregistrées, dont beaucoup sont des stubs. Il n'y a ni connexions réseau, ni Direct3D 7 ou 8.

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
