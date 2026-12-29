import { useEffect } from 'react';
import { hasBlockingWindow } from '../../../../utils/keyboardTargets';
import type { HexGridCoord } from './hexViewport';
import { isHexArrowDirection, resolveHexArrowNavigationIndex } from './hexViewportInteraction';

// Handles active-guarded Escape, Enter, and four-way arrow spatial navigation for hex grid views.
export interface UseHexKeyboardNavigationOptions {
    isActive: boolean;
    baseCoords: readonly Pick<HexGridCoord, 'baseX' | 'baseY'>[];
    itemCount: number;
    focusedIndex: number;
    canNavigateArrows?: boolean;
    onNavigate: (nextIndex: number) => void;
    onEnter?: (event: KeyboardEvent, focusedIndex: number) => void;
    onEscape?: (event: KeyboardEvent) => void;
    stopEscapePropagation?: boolean;
}

const isEditableTextTarget = (target: EventTarget | null): boolean => (
    target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && target.isContentEditable)
);

const isInteractiveControlTarget = (target: EventTarget | null): boolean => (
    target instanceof HTMLElement
    && (target.isContentEditable || Boolean(target.closest('button, input, select, textarea, a[href]')))
);

export const useHexKeyboardNavigation = ({
    isActive,
    baseCoords,
    itemCount,
    focusedIndex,
    canNavigateArrows = true,
    onNavigate,
    onEnter,
    onEscape,
    stopEscapePropagation = false,
}: UseHexKeyboardNavigationOptions): void => {
    useEffect(() => {
        if (!isActive) return;

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                if (!onEscape || isEditableTextTarget(event.target) || event.repeat || hasBlockingWindow()) {
                    return;
                }
                event.preventDefault();
                if (stopEscapePropagation) {
                    event.stopPropagation();
                }
                onEscape(event);
                return;
            }

            if (isInteractiveControlTarget(event.target)) {
                return;
            }

            if (event.key === 'Enter') {
                if (!event.repeat && onEnter) {
                    onEnter(event, focusedIndex);
                }
                return;
            }

            if (isHexArrowDirection(event.key)) {
                event.preventDefault();
                if (!canNavigateArrows || itemCount === 0) return;

                const nextIndex = resolveHexArrowNavigationIndex(baseCoords, focusedIndex, event.key);
                if (nextIndex !== focusedIndex) {
                    onNavigate(nextIndex);
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        baseCoords,
        canNavigateArrows,
        focusedIndex,
        isActive,
        itemCount,
        onEnter,
        onEscape,
        onNavigate,
        stopEscapePropagation,
    ]);
};
