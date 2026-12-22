import React from 'react';
import { MotionConfig } from 'framer-motion';
import { useReducedMotionFor } from '../hooks/useReducedMotionFor';

// src/components/MotionConfigRoot.tsx
// Root Framer Motion configuration subscribed to useMotionSettingsStore so OS reduced-motion
// preferences and Graphics Settings overrides apply uniformly across declarative motion trees.

export const MotionConfigRoot: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const reduceUiMotion = useReducedMotionFor('uiMicroMotion');
    return (
        <MotionConfig reducedMotion={reduceUiMotion ? 'always' : 'never'}>
            {children}
        </MotionConfig>
    );
};
