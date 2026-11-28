# Babylon Kit — prototype Babylon.js + Havok

Prototype pour comparer avec les jeux three.js (Palmera, Néo Cité) :
**Babylon.js 9** (vrai moteur de jeu) + **Havok** (moteur physique des jeux AAA), en TypeScript avec Vite.

En ligne : `https://<user>.github.io/<repo>/babylon/` (et `.../preview/<branche>/babylon/` pour une branche).

## Ce que montre le prototype

- Un bonhomme Mixamo (Adam) avec la bibliothèque d'animations partagée (`animations.glb`) :
  marche, course, sprint, chute, assis en voiture.
- Le **contrôleur de personnage Havok** : il glisse le long des murs, monte les trottoirs et l'escalier, et pousse les cartons.
- **12 immeubles où l'on entre** : porte vitrée automatique côté route, hall (accueil, canapés, plantes, plafonniers),
  **ascenseur** au fond : on reste dessus 1 s et il monte sur le toit (puis on redescend de la même façon).
- Une **maison où l'on peut entrer** : porte qui s'ouvre toute seule, deux étages, escalier, fenêtres, meubles, lampes.
- Un **garage** avec une voiture dedans.
- Des **voitures physiques** (Citadine, Sportive, Police) : 4 suspensions par rayons, ressorts, amortisseurs,
  barres anti-roulis, pneus avec un angle de glissement (dérapage au frein à main).
- **Combat** : poings (combo de 3 coups), coup de pied, pistolet, fusil d'assaut. On vise par-dessus l'épaule,
  le haut du corps suit la visée, il y a des munitions, le rechargement, un éclair de tir, des traînées, des étincelles et du sang.
- **Personnages qui réagissent** : deux bagarreurs ripostent aux poings, un soldat garde ses distances et tire,
  les passants s'enfuient. Les coups de feu les alertent. Une voiture lancée les renverse.
  Chaque balle **imprime une tache de sang dans la texture** du personnage (vêtements et peau), à l'endroit
  de l'impact, grâce à `MeshUVSpaceRenderer`. Elle suit tous les mouvements, et les blessés perdent des gouttes de sang.
  Les morts tombent (flaque de sang), puis reviennent après 25 s. Le joueur a de la vie, et revient s'il est KO.
- **Moto** (Superbike) : même physique que les voitures, tenue droite par la physique, elle penche dans les virages.
- **Hélicoptère** (sur l'hélisurface « H ») : les rotors démarrent, il décolle, avance en penchant le nez, tourne,
  et redescend tout seul quand on le quitte. Espace pour monter, Maj pour descendre.
- **Mer, plage et ponton** à l'est (x > 110) : eau animée qui reflète le ciel. **Vedette** construite en code :
  elle flotte vraiment (poussée d'Archimède en 8 points), tangue, tourne et peut s'échouer. Si on tombe à l'eau, **on nage**.
- Une ville : routes, trottoirs, immeubles, lampadaires, arbres, une rampe de saut et une pyramide de caisses.
- Ombres en cascade, reflets (éclairage par image), ciel, brume, bloom, tone mapping ACES.

## Commandes

| Clavier / souris | Action |
|---|---|
| ZQSD (AZERTY) / WASD / flèches | marcher, conduire |
| Clic puis souris | tourner la caméra |
| Maj | sprinter |
| Espace | sauter, frein à main |
| Clic gauche | frapper / tirer |
| Clic droit | viser |
| C | coup de pied |
| 1 2 3 / X | poings, pistolet, fusil / arme suivante |
| R | recharger / remettre la voiture sur ses roues |
| F | monter / descendre (voitures, Ferrari, Concept, moto, vélo, trottinette, hélico, bateau) |
| Molette | zoom |
| Maj (en voiture / moto) | nitro |
| Stade (⚽ sur la carte) | entrer dans le carré jaune lance directement un match de Fc27 (copie dans public/fc27, sans menus ni multijoueur ; « Retour à la ville » à la fin ou dans la pause) (bouton « Retour à la ville ») |
| Showroom (🚗) / Armurerie (🔫) | choisir un véhicule / prendre une arme : devant le mur (bande jaune) ou au comptoir (grille). Les armes prises sont gardées |
| Garage (G sur la carte) | s'y arrêter répare la voiture (bosses, fumée) |
| Tab / « Arme » (garder) | tes armes en grille (photos), on glisse pour voir les autres |
| Échap / P / ❚❚ | menu pause : personnage, qualité, son, caméra |
| M / toucher la mini-carte | grande carte : toucher pour poser un repère, le GPS trace la route |

`?quality=low` : sans ombres ni post-traitement (PC faibles).

## Démarrer

```bash
cd babylon-kit
npm install
npm run dev      # http://localhost:5173
npm run build    # site statique dans dist/
npm run check    # vérification TypeScript
```

## Structure

```
src/config.ts    TOUS les réglages (vitesses, voitures, suspensions, positions de départ)
src/main.ts      moteur, lumières, ciel, ombres, post-traitement, boucle de jeu (physique à 60 Hz fixe)
src/world.ts     la carte (et MAP : ce que dessine la mini-carte) : routes, immeubles, maison avec intérieur, garage, porte, escalier
src/character.ts base commune joueur + PNJ : chargement, animations, contrôleur Havok, vie, actions
src/player.ts    joueur : déplacement, armes, coups, visée
src/npc.ts       PNJ : promenade, fuite, combat aux poings, tir
src/combat.ts    tirs (rayon + capsules), coups, effets, sons synthétisés
src/weapons.ts   armes dans la main (taille réelle, orientées vers la visée)
src/vehicle.ts   voitures et moto (suspensions par rayons) + interface commune Vehicle + « bouclier » anti-traversée
src/heli.ts      hélicoptère (vol arcade sur un corps Havok)
src/boat.ts      vedette construite en code, flottaison
src/camera.ts    caméra 3e personne qui ne traverse pas les murs
src/input.ts     clavier, souris, tactile
src/menus.ts     menu pause (réglages enregistrés), choix du personnage, grille des armes (et armurerie)
tools/thumbs.html  photos des armes pour la grille : npm run dev, ouvrir /tools/thumbs.html, window.thumbs()
src/minigame.ts  mini-jeux plein écran par-dessus la ville (Fc27 au stade), ville en pause
src/minimap.ts   mini-carte, grande carte (doigt / souris), repère, GPS (plus court chemin sur MAP.lanes)
public/          modèles .glb, textures, environnement, décodeur meshopt (tout est local)
```

## Pièges connus (à retenir)

- **Havok : l'inertie se donne par kilo** dans `setMassProperties` (il la multiplie par la masse).
  Avec l'inertie totale, la voiture était 1 000 fois trop dure à faire tourner.
- `getObjectCenterWorld()` renvoie la position du nœud, pas le centre de masse : le calculer soi-même.
- Escaliers : les marches sont seulement visuelles, les pieds marchent sur une **rampe invisible**
  (comme dans les vrais jeux) : plus de bonhomme bloqué sur une marche.
- Les capsules des personnages sont dans un groupe de collision à part (`CHAR_GROUP`) : les rayons
  (balles, caméra, roues) les ignorent, et les balles testent les capsules par le calcul. La voiture les traverse,
  et c'est `main.ts` qui gère le choc (le PNJ est renversé). Pour que les personnages ne traversent pas
  les voitures, chaque voiture a un « bouclier » invisible (corps `ANIMATED`, groupe `CAR_BLOCKER_GROUP`)
  qui la suit et ne touche que les personnages.
- Portes, portes coulissantes et ascenseurs : corps `ANIMATED` déplacés avec `body.setTargetTransform(...)` à chaque pas.
  Le corps y va avec une vitesse : il pousse ce qu'il touche, et le contrôleur de personnage « monte » dessus.
  (Bouger seulement le mesh ne bouge PAS le corps physique.)
