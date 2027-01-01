import React from 'react';

// src/components/shared/LiveStatus.tsx
// 轻量级 ARIA 实时区域封装：统一 polite（role="status"）与 assertive（role="alert"）语义、
// aria-atomic 播报边界，以及相同文案连续触发时通过子节点重挂刷新辅助技术识别。

export type LiveStatusPoliteness = 'polite' | 'assertive';

export interface LiveStatusProps {
    id?: string;
    politeness?: LiveStatusPoliteness;
    atomic?: boolean;
    as?: 'div' | 'span' | 'p';
    visuallyHidden?: boolean;
    /** 连续触发相同文案时递增或变化，强制替换内部节点以触发辅助技术重新播报。 */
    announceKey?: string | number;
    className?: string;
    'data-testid'?: string;
    children?: React.ReactNode;
}

export const LiveStatus: React.FC<LiveStatusProps> = ({
    id,
    politeness = 'polite',
    atomic = true,
    as = 'div',
    visuallyHidden = false,
    announceKey,
    className,
    'data-testid': testId,
    children,
}) => {
    const role = politeness === 'assertive' ? 'alert' : 'status';
    const hasContent = children !== null && children !== undefined && children !== false && children !== '';
    const mergedClassName = [visuallyHidden ? 'sr-only' : '', className ?? ''].filter(Boolean).join(' ') || undefined;
    const content = hasContent
        ? (announceKey !== undefined ? <span key={String(announceKey)}>{children}</span> : children)
        : null;

    const props = {
        id,
        role,
        'aria-live': politeness,
        'aria-atomic': atomic ? ('true' as const) : ('false' as const),
        className: mergedClassName,
        'data-testid': testId,
    };

    if (as === 'span') return <span {...props}>{content}</span>;
    if (as === 'p') return <p {...props}>{content}</p>;
    return <div {...props}>{content}</div>;
};
