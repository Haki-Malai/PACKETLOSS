import { startTransition } from 'react';
import type { MenuMotion } from '../infrastructure/adapters/LocalProfileStore';

/** Returns the system preference when the player delegates motion to their device. */
function systemPreference(motion: MenuMotion): MediaQueryList | undefined {
    return motion === 'system' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
}

/** Uses the current visibility and motion settings at the moment an animation would run. */
function allowsMenuMotion(motion: MenuMotion, preference: MediaQueryList | undefined): boolean {
    return motion !== 'reduced' && !document.hidden && !preference?.matches;
}

/** Allows React to crossfade a screen change when the browser and the player's preference permit it. */
export function transitionMenu(motion: MenuMotion, change: () => void): void {
    if (typeof document.startViewTransition === 'function' && allowsMenuMotion(motion, systemPreference(motion))) {
        startTransition(change);
    } else {
        change();
    }
}

/** Shared motion/visibility policy for menu previews, independent of gameplay time. */
export function observeMenuMotion(
    motion: MenuMotion,
    onChange: (active: boolean) => void
): () => void {
    const preference = systemPreference(motion);
    const synchronize = (): void => {
        onChange(allowsMenuMotion(motion, preference));
    };
    document.addEventListener('visibilitychange', synchronize);
    preference?.addEventListener('change', synchronize);
    synchronize();
    return () => {
        document.removeEventListener('visibilitychange', synchronize);
        preference?.removeEventListener('change', synchronize);
    };
}
