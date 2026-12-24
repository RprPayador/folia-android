import React from 'react';
import type { DualTheme } from '../../types';
import SceneHost from '../scenes/engine/SceneHost';
import { useVisualizerRendererModel, type VisualizerRendererModelDeps } from './useVisualizerRendererModel';

// src/components/visualizer/VisualizerHost.tsx
// Mounts the visualizer subscription boundary only when the visualizer surface is active so App
// never subscribes to currentLineIndex or runs useVisualizerRendererModel while unmounted.

export interface VisualizerHostProps extends VisualizerRendererModelDeps {
    songThemePair?: DualTheme;
    animateStyleSwitch?: boolean;
}

const VisualizerHost: React.FC<VisualizerHostProps> = ({
    songThemePair,
    animateStyleSwitch,
    ...modelDeps
}) => {
    const visualizerRendererModel = useVisualizerRendererModel(modelDeps);
    return (
        <SceneHost
            {...visualizerRendererModel}
            songThemePair={songThemePair}
            animateStyleSwitch={animateStyleSwitch}
        />
    );
};

export default React.memo(VisualizerHost);
