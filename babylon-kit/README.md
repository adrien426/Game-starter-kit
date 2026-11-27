# Babylon Kit — prototype Babylon.js + Havok

Prototype pour comparer avec les jeux three.js (Palmera, Néo Cité) :
**Babylon.js 9** (vrai moteur de jeu) + **Havok** (moteur physique des jeux AAA), en TypeScript avec Vite.

En ligne : `https://<user>.github.io/<repo>/babylon/` (et `.../preview/<branche>/babylon/` pour une branche).

## Ce que montre le prototype

- Un bonhomme Mixamo (Adam) avec la bibliothèque d'animations partagée (`animations.glb`) :
  marche, course, sprint, chute, assis en voiture.
- Le **contrôleur de personnage Havok** : il glisse le long des murs, monte les trottoirs et l'escalier, et pousse les cartons.
- Une **maison où l'on peut entrer** : porte qui s'ouvre toute seule, deux étages, escalier, fenêtres, meubles, lampes.
- Un **garage** avec une voiture dedans.
- Des **voitures physiques** (Citadine, Sportive, Police) : 4 suspensions par rayons, ressorts, amortisseurs,
  barres anti-roulis, pneus avec un angle de glissement (dérapage au frein à main).
- Une ville : routes, trottoirs, immeubles, lampadaires, arbres, une rampe de saut et une pyramide de caisses.
- Ombres en cascade, reflets (éclairage par image), ciel, brume, bloom, tone mapping ACES.

## Commandes

| Clavier / souris | Action |
|---|---|
| ZQSD (AZERTY) / WASD / flèches | marcher, conduire |
| Clic puis souris | tourner la caméra |
| Maj | sprinter |
| Espace | sauter, frein à main |
| F | monter / descendre de voiture |
| R | remettre la voiture sur ses roues |
| Molette | zoom |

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
src/world.ts     la carte : routes, immeubles, maison avec intérieur, garage, porte, escalier
src/player.ts    bonhomme : chargement, animations, contrôleur de personnage Havok
src/vehicle.ts   voiture à suspensions par rayons sur un corps Havok
src/camera.ts    caméra 3e personne qui ne traverse pas les murs
src/input.ts     clavier, souris, tactile
public/          modèles .glb, textures, environnement, décodeur meshopt (tout est local)
```

## Pièges connus (à retenir)

- **Havok : l'inertie se donne par kilo** dans `setMassProperties` (il la multiplie par la masse).
  Avec l'inertie totale, la voiture était 1 000 fois trop dure à faire tourner.
- `getObjectCenterWorld()` renvoie la position du nœud, pas le centre de masse : le calculer soi-même.
- Escaliers : les marches sont seulement visuelles, les pieds marchent sur une **rampe invisible**
  (comme dans les vrais jeux) : plus de bonhomme bloqué sur une marche.
- Porte : corps `ANIMATED` + `disablePreStep = false`, puis on bouge le mesh. Le corps suit et pousse ce qu'il touche.
