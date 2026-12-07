import React from 'react';
import { Cloud, HardDrive, Puzzle, Server } from 'lucide-react';

// Crisp, recognizable source icons for the mobile Bravais library toolbar (tablet and desktop retain text labels).

/** Phone Android viewports use icon source tabs; tablets and non-Android desktops keep text labels. */
export const shouldUsePhoneSourceTabIcons = (isAndroid: boolean, isTablet: boolean): boolean => (
    isAndroid && !isTablet
);

/** Monochrome four-block Folia brand mark sized to match 18px Lucide stroke icons. */
const FoliaSourceMark: React.FC = () => (
    <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        data-bravais-source-icon="folia"
    >
        <rect x="4" y="2.5" width="5.5" height="8.5" rx="1.4" fill="currentColor" />
        <rect x="11" y="2.5" width="9" height="4.8" rx="1.4" fill="currentColor" />
        <rect x="4" y="12.5" width="12.5" height="4.5" rx="1.4" fill="currentColor" />
        <rect x="4" y="18.3" width="5.5" height="3.2" rx="1.2" fill="currentColor" opacity="0.88" />
    </svg>
);

export const BravaisSeamSourceIcon: React.FC<{ tabKey: string }> = ({ tabKey }) => {
    switch (tabKey) {
        case 'folia':
            return <FoliaSourceMark />;
        case 'online':
            return <Cloud size={18} strokeWidth={2} aria-hidden="true" data-bravais-source-icon="online" />;
        case 'local':
            return <HardDrive size={18} strokeWidth={2} aria-hidden="true" data-bravais-source-icon="local" />;
        case 'navidrome':
            return <Server size={18} strokeWidth={2} aria-hidden="true" data-bravais-source-icon="navidrome" />;
        default:
            return <Puzzle size={17} strokeWidth={2} aria-hidden="true" data-bravais-source-icon="extra" />;
    }
};
