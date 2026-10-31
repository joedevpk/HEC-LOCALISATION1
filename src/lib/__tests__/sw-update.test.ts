import { describe, expect, it, vi } from 'vitest';
import { enableSilentUpdates } from '../sw-update';

function fakeSw(controller: unknown) {
  const handlers: Record<string, () => void> = {};
  const update = vi.fn().mockResolvedValue(undefined);
  const sw = {
    controller,
    addEventListener: (t: string, h: () => void) => { handlers[t] = h; },
    getRegistration: vi.fn().mockResolvedValue({ update }),
  };
  return { sw, handlers, update };
}
function fakeDoc(state: 'visible' | 'hidden' = 'visible') {
  const handlers: Record<string, () => void> = {};
  return { doc: { visibilityState: state, addEventListener: (t: string, h: () => void) => { handlers[t] = h; } } as never, handlers };
}

describe('enableSilentUpdates', () => {
  it('recharge UNE seule fois quand un nouveau service worker prend le contrôle d\'une page déjà contrôlée', () => {
    const { sw, handlers } = fakeSw({});
    const reload = vi.fn();
    enableSilentUpdates({ serviceWorker: sw } as never, fakeDoc().doc, reload);
    handlers.controllerchange(); handlers.controllerchange();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('ne recharge pas au tout premier chargement (aucun contrôleur) : pas de boucle', () => {
    const { sw, handlers } = fakeSw(null);
    const reload = vi.fn();
    enableSilentUpdates({ serviceWorker: sw } as never, fakeDoc().doc, reload);
    handlers.controllerchange();
    expect(reload).not.toHaveBeenCalled();
  });
  it('cherche une nouvelle version au retour sur l\'application, pas quand elle passe en arrière-plan', async () => {
    const { sw, update } = fakeSw({});
    const visible = fakeDoc('visible');
    enableSilentUpdates({ serviceWorker: sw } as never, visible.doc, vi.fn());
    visible.handlers.visibilitychange();
    await Promise.resolve(); await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
    const hidden = fakeDoc('hidden');
    const b = fakeSw({});
    enableSilentUpdates({ serviceWorker: b.sw } as never, hidden.doc, vi.fn());
    hidden.handlers.visibilitychange();
    expect(b.sw.getRegistration).not.toHaveBeenCalled();
  });
  it('navigateur sans service worker : aucune erreur', () => {
    expect(() => enableSilentUpdates({} as never, fakeDoc().doc, vi.fn())).not.toThrow();
  });
});
