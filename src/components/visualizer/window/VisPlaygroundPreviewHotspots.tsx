import React from 'react';
import { type Theme } from '../../../types';
import { colorWithAlpha } from '../../../utils/colorMix';

// src/components/visualizer/window/VisPlaygroundPreviewHotspots.tsx
// Transparent click targets that map preview regions to the right-side settings panel.
export type VisPlaygroundEditSection = 'common' | 'background' | 'visualizer' | 'subtitle' | 'global';
export type VisPlaygroundHotspotSection = Exclude<VisPlaygroundEditSection, 'common' | 'global'>;

interface HotspotConfig {
    section: VisPlaygroundHotspotSection;
    label: string;
    className: string;
    labelClassName: string;
}

interface VisPlaygroundPreviewHotspotsProps {
    activeSection: VisPlaygroundEditSection;
    onSectionChange: (section: VisPlaygroundEditSection) => void;
    theme: Theme;
    labels: Record<VisPlaygroundHotspotSection, string>;
}

const VisPlaygroundPreviewHotspots: React.FC<VisPlaygroundPreviewHotspotsProps> = ({
    activeSection,
    onSectionChange,
    theme,
    labels,
}) => {
    const [visibleSection, setVisibleSection] = React.useState<VisPlaygroundEditSection | null>(null);
    const hotspots: HotspotConfig[] = [
        {
            section: 'background',
            label: labels.background,
            className: 'left-3 right-3 top-2 min-h-[44px] h-[20%] sm:left-4 sm:right-4 sm:top-4',
            labelClassName: 'left-3 top-2 sm:left-4 sm:top-3',
        },
        {
            section: 'visualizer',
            label: labels.visualizer,
            className: 'left-[10%] right-[10%] top-[30%] min-h-[44px] h-[42%] sm:top-[28%] sm:h-[48%]',
            labelClassName: 'left-3 top-2.5 sm:left-4 sm:top-3.5',
        },
        {
            section: 'subtitle',
            label: labels.subtitle,
            className: 'left-3 right-3 bottom-2 min-h-[44px] h-[18%] sm:left-4 sm:right-4 sm:bottom-6',
            labelClassName: 'left-1/2 bottom-2 -translate-x-1/2 sm:bottom-3',
        },
    ];

    return (
        <div className="absolute inset-0 z-30 pointer-events-none">
            {hotspots.map(hotspot => {
                const isActive = activeSection === hotspot.section;
                const isVisible = visibleSection === hotspot.section;
                const labelBorderColor = isActive
                    ? colorWithAlpha(theme.accentColor, 0.72)
                    : colorWithAlpha(theme.secondaryColor, 0.28);
                const labelBackground = isActive
                    ? colorWithAlpha(theme.accentColor, 0.24)
                    : colorWithAlpha(theme.backgroundColor, 0.82);

                return (
                    <button
                        key={hotspot.section}
                        type="button"
                        aria-pressed={isActive}
                        onClick={(event) => {
                            event.stopPropagation();
                            onSectionChange(hotspot.section);
                        }}
                        onMouseEnter={() => setVisibleSection(hotspot.section)}
                        onMouseLeave={() => setVisibleSection(previous => previous === hotspot.section ? null : previous)}
                        onFocus={() => setVisibleSection(hotspot.section)}
                        onBlur={() => setVisibleSection(previous => previous === hotspot.section ? null : previous)}
                        className={`group absolute rounded-xl text-left transition-colors duration-200 pointer-events-auto ${hotspot.className}`}
                        style={{
                            backgroundColor: isVisible && isActive
                                ? colorWithAlpha(theme.accentColor, 0.06)
                                : 'transparent',
                        }}
                    >
                        <span
                            data-hotspot-badge={hotspot.section}
                            className={`absolute max-w-[calc(100%-16px)] truncate whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-4 backdrop-blur-md transition-opacity sm:px-3 sm:py-1 sm:text-xs ${isVisible ? 'opacity-100' : 'opacity-0'} ${hotspot.labelClassName}`}
                            style={{
                                color: isActive ? theme.primaryColor : theme.secondaryColor,
                                borderColor: labelBorderColor,
                                backgroundColor: labelBackground,
                            }}
                        >
                            {hotspot.label}
                        </span>
                    </button>
                );
            })}
        </div>
    );
};

export default VisPlaygroundPreviewHotspots;
