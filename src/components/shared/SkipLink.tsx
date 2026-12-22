import React from 'react';
import { useTranslation } from 'react-i18next';

// src/components/shared/SkipLink.tsx
// Visually hidden until focused via keyboard; jumps focus directly to the active main content landmark.

type SkipLinkProps = {
    targetId?: string;
};

export const SkipLink: React.FC<SkipLinkProps> = ({ targetId = 'main-content' }) => {
    const { t } = useTranslation();

    const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
        const candidates = Array.from(document.querySelectorAll<HTMLElement>(`[id="${targetId}"], main, [role="main"]`));
        const target = candidates.find(element => (
            element.id === targetId
            && !element.closest('[inert], [aria-hidden="true"]')
        )) ?? candidates.find(element => !element.closest('[inert], [aria-hidden="true"]')) ?? document.getElementById(targetId);
        if (!target) {
            return;
        }
        event.preventDefault();
        if (!target.hasAttribute('tabindex')) {
            target.setAttribute('tabindex', '-1');
        }
        target.focus({ preventScroll: true });
        target.scrollIntoView?.({ block: 'nearest' });
    };

    return (
        <a
            href={`#${targetId}`}
            onClick={handleClick}
            data-testid="skip-to-main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[10000] focus:rounded-xl focus:border focus:border-white/20 focus:bg-zinc-950/95 focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-white focus:shadow-2xl"
        >
            {t('a11y.skipToContent', { defaultValue: 'Skip to main content' })}
        </a>
    );
};

export default SkipLink;
