# Babylon Kit : la liste des prochaines étapes

Ce qui est fait est coché. On garde cette liste à jour à chaque étape.

## Fait
- [x] Mini-carte, grande carte, repères, GPS (doigt et souris)
- [x] Dégâts des voitures (bosses, fumée), lampadaires qui cassent, garage qui répare
- [x] Stade : le match de Fc27 s'ouvre directement (carré jaune)
- [x] PNJ armés : vraie pose au pistolet
- [x] Vélo, trottinette, Ferrari, Concept, véhicules répartis dans la ville
- [x] Position réaliste sur le vélo (pédales qui tournent) et sur la trottinette
- [x] Roue des armes, choix du personnage (5 personnages), menu pause (qualité, son, caméra)
- [x] Dégâts selon la zone (tête), sortir d'un véhicule en marche, chocs qui blessent
- [x] **Showroom auto** (à l'est de la maison) : un exemplaire de chaque véhicule, on monte dans celui qu'on veut
- [x] **Magasin de vêtements** (au nord de la maison) : couleurs du haut / pantalon / chaussures (Adam), casquette, chapeau, lunettes (tous), gardé par personnage
- [x] **Requins** au large (eau profonde) : tournent autour des nageurs, chargent et mordent (bras / jambes), on peut les abattre
- [x] **Silencieux** (modèle du dépôt 3D) à l'armurerie : tir « pfft », seuls les gens tout près entendent
- [x] **Vraie casquette et vrai gilet** (modèles du dépôt 3D)
- [x] **Animations Motifect reciblées** sur Mixamo (`city-kit/scripts/retarget-motifect.mjs`) : ramper blessé, se recroqueviller, se boucher les oreilles, coup au visage
- [x] **Arme visible en visée 1re personne** : l'arme devant les yeux, les deux mains dessus ; cachée dans la lunette / en zoom
- [x] **Passants au caractère différent** : la plupart s'enfuient, certains rendent les coups, quelques-uns sortent un pistolet caché ; face à une arme, les moins courageux fuient
- [x] **Gilet pare-balles et casque** (armurerie, tapis bleus) : arrêtent les balles sur le torse / le crâne (pas le visage ni le cou), s'usent, perdus à la mort
- [x] **Armurerie** (route de la mer) : 8 armes exposées (Glock, AUG, M16, Minigun, Railgun, Katana…), on les prend sur le tapis jaune
- [x] Port : 8 bateaux dont 3 jet-skis (modèles du Drive, les .usdz sont maintenant convertis)
- [x] Armes en grille avec photos (3 par ligne, 2 lignes, on glisse) ; 20 armes : fusils à pompe, snipers (zoom), mitraillettes, lance-flammes, batte, couteau, katana…
- [x] **Véhicules du Drive, étape 1** : 11 voitures (taxi, police US, berline, compacte, classique, muscle car, supercar, camionnette, pick-up, blindé, monster truck) et 4 motos (Sonic, Jawa, Vespa, Hypersport), en ville et dans le showroom agrandi (2 rangées)
- [x] James n'est plus transparent ; vrais coups de katana / batte / couteau ; tirs sur le squelette (tête et cœur tuent, même de dos) ; visée à la première personne (V / « 🎯 Viser », petit carré)
- [x] Corps humain réaliste : os (crâne, vertèbres, côtes, clavicules, bassin, fémur, tibia, humérus…), organes (cerveau, cœur, poumons, foie, rate, reins, intestins), artères (carotide, aorte, fémorale) ; os cassés (on boite, on tombe, on lâche son arme), hémorragies ; ce qui a été touché s'affiche
- [x] Anatomie détaillée : 33 vertèbres (C1-C7, T1-T12, L1-L5, sacrum, coccyx), 24 côtes numérotées, sternum, omoplates, os du crâne et du visage (frontal, pariétal, temporal, occipital, nez, orbites, pommettes, mâchoire), nerfs (moelle, plexus brachial, radial, médian, cubital, sciatique, fémoral, fibulaire), articulations et ligaments (épaule, coude, poignet, hanche, genou, cheville), trachée, diaphragme, vésicule, estomac, pancréas, vessie, veines (jugulaires, veine cave) et artères (sous-clavières, iliaques, poplitée)
- [x] Morts variées : selon l'endroit et le sens du tir (en arrière, en avant, à genoux puis à terre) ; une fois par terre le corps ne bouge plus ; les blessés tiennent leur blessure
- [x] Batte, katana, couteau bien tenus (poing fermé sur le manche, deux mains)
- [x] BMX
- [x] **Véhicules du Drive, étape 2** : yacht (bout du ponton), superyacht de 46 m ancré au large, sous-marin qui plonge jusqu'à 30 m (Maj / « Plonger », Espace / « Monter ») ; la mer devient profonde au large, avec rochers, coraux, algues et une épave avec un coffre 💰
- [x] Hélicoptère : l'hélice tourne ; hélicoptère et avions s'abîment comme les voitures (bosses, fumée grise puis noire ; très abîmé, l'hélicoptère ne vole plus) ; R répare
- [x] Dans l'eau profonde on remonte vite à la surface ; mains fermées sur le manche, gestes du katana / de la batte devant le corps
- [x] Nage : sur place on fait du sur-place la tête hors de l'eau (animation Floating du Drive), on nage en avançant ; on se met à nager plus tôt (à hauteur de poitrine) ; sous-marin : boutons Plonger / Monter sur le téléphone
- [x] Animations du Drive ajoutées : boiter avec une jambe cassée, coups à la tête (léger / fort), Treading Water (sur place dans l'eau), nouvelle nage, sortir de l'eau sur le ponton (Espace / « Saut »), coups de genou (4e coup de poing du combo)
- [x] Sprint dans l'eau : on nage presque deux fois plus vite ; sous-marin : la caméra reste sous l'eau, vue sous-marine (pas de ciel, surface vue d'en dessous, eau trouble)
- [x] Lucia : 6e personnage, modèle d'origine (non allégé, sans trous), squelette Mixamo posé automatiquement (tools/characters/autorig.mjs)
- [x] Tirer sur les véhicules : trous de balles, vitres qui se fendent puis éclatent, pneus crevés (la voiture penche, freine et glisse), moteur touché qui fume puis meurt, réservoir ; trop abîmée : elle prend feu et explose (brûlée, blesse tout le monde autour). Hélicoptères et avions : trous, fumée, détruits ils tombent. Le garage répare (sauf une épave brûlée)
- [x] Zoom en visant (première personne) : x2, x4, x8 (bouton « 🔍 », molette, touche E), la visée devient plus précise
- [x] Tir en visant (première personne) : la balle part de l'œil, exactement où est le petit carré, presque sans dispersion ; une balle dans le crâne tue (sauf mâchoire / pommette)
- [x] Stand de tir à côté de l'armurerie (carré orange dans l'armurerie) : 4 allées, cibles de 10 à 18 m qui cassent et reviennent, points selon le centre
- [x] Piscine 🏊 au nord-ouest : grand bassin, escalier, on saute dedans, Sprint pour nager vite, Espace contre le bord pour sortir
- [x] Police ⭐ : frapper / tirer sur quelqu'un = étoiles ; une voiture de police (gyrophares) par étoile vient, s'arrête près de toi, deux policiers (modèle SWAT du dépôt 3D) sortent : 1 étoile ils t'arrêtent (commissariat 👮), 2 étoiles et plus ils tirent ; s'éloigner de la police fait perdre les étoiles. Les passants ne ripostent plus tous : seuls ceux qu'on attaque (les durs) se défendent
- [x] Choix du personnage : Adam ou Lucia (les autres sont des passants)
- [x] Salle de boxe 🥊 (ouest de la piscine) : vrai ring (dépôt 3D), carré rouge devant = combat contre un ninja (Mixamo), aux poings, le premier KO perd, personne ne meurt, pas d'étoiles
- [x] Commissariat aménagé : accueil, bureaux avec ordinateurs, deux cellules à barreaux, bande bleue, places de parking ; plus de pistolets par terre ; le tremplin orange déplacé au sud
- [x] Garde 🛡️ (mains nues) : poings devant le visage, les coups de face ne font presque rien ; le ninja bloque aussi parfois
- [x] Se mettre à couvert 🧱 derrière une voiture ou un mur (accroupi, animation « Cover To Stand » du dépôt) : les balles touchent l'obstacle ; viser = se relever ; reculer = sortir

## Ensuite
- [x] **Véhicules du Drive, étape 3** : aéroport au nord-ouest (piste, hangar, tour, manche à air), avion Saab SK-60 et petit avion biplan qui volent vraiment (gaz, décollage, virages, atterrissage, crash), blindé lance-roquettes Wolverine
- [ ] Modèles : le dépôt GitHub « 3D » remplace le Drive (plus de limite de 10 Mo).
- [ ] Encore plus de modèles : autres vélos .usdz (VTT…), autres katanas. Les fichiers de plus de 10 Mo (bateau Riva, BMW, Harley…) ne passent pas par mon accès au Drive : il faut les déposer dans le projet ou les découper
- [ ] Plus d'animations du Drive : poses de corps (pack « dead bodies »), coups d'épée, vie quotidienne (motifect)
- [ ] Vêtements : couleurs du haut, du pantalon, des chaussures (boutique), puis vraies pièces (casquette, veste…)
- [ ] Sauvegarde de la partie (personnage, tenue, armes, argent, position)
- [ ] Ville vivante : circulation, piétons, voler une voiture
- [ ] Sons (moteurs, pneus, ville), jour / nuit, pluie
- [ ] Carte plus grande, avec des quartiers et des véhicules différents selon les endroits
- [ ] Missions simples avec le GPS
- [ ] Carte décrite dans un fichier, documentation pour ajouter voitures / armes / personnages
