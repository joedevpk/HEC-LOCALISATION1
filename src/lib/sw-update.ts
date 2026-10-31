/**
 * Mises à jour silencieuses de l'application installée (PWA).
 *
 * Le service worker se met déjà à jour tout seul (registerType: 'autoUpdate'), mais une page DÉJÀ OUVERTE
 * continue d'exécuter l'ancien JavaScript jusqu'au prochain rechargement : sur un téléphone, un onglet ou une
 * PWA peut rester des jours sur une ancienne version après un déploiement. Ici :
 *  - au retour sur l'application (page redevenue visible), on demande au navigateur de chercher une nouvelle version ;
 *  - quand un nouveau service worker prend le contrôle d'une page qui en avait déjà un, on recharge UNE fois.
 * Premier chargement (aucun contrôleur) : aucun rechargement, donc pas de boucle. L'itinéraire en cours est
 * restauré au rechargement (voir MapPage : destination mémorisée pour la session).
 */
export function enableSilentUpdates(
  nav: Pick<Navigator, 'serviceWorker'> = navigator,
  doc: Pick<Document, 'addEventListener' | 'visibilityState'> = document,
  reload: () => void = () => window.location.reload(),
): void {
  const sw = nav.serviceWorker;
  if (!sw) return;
  const hadController = !!sw.controller;
  let reloading = false;
  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    reload();
  });
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    sw.getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {
        /* hors-ligne ou navigateur sans support : sans conséquence */
      });
  });
}
