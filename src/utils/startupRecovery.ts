import { hideAppSplash } from './appSplash';

// src/utils/startupRecovery.ts
// 冷启动同步步骤隔离与无 React 依赖的原生 DOM 恢复兜底视图，避免单点初始化异常让启动遮罩永久停留。

const RECOVERY_ROOT_ID = 'folia-startup-recovery';

/** 在统一异常边界内执行单个启动同步步骤，失败时记录带步骤标签的错误日志并继续后续流程。 */
export const runStartupStep = (scope: string, label: string, step: () => void): boolean => {
    try {
        step();
        return true;
    } catch (error) {
        console.error(`[${scope}] Startup step "${label}" failed:`, error);
        return false;
    }
};

export interface StartupRecoveryOptions {
    title?: string;
    description?: string;
    reloadLabel?: string;
    onReload?: () => void;
}

/** 隐藏启动遮罩并在根节点渲染轻量的原生 DOM 启动失败恢复界面。 */
export const renderStartupRecoveryView = (
    error?: unknown,
    options: StartupRecoveryOptions = {},
): void => {
    try {
        hideAppSplash();
    } catch (splashError) {
        console.error('[Startup] Failed to hide app splash during recovery:', splashError);
    }

    if (typeof document === 'undefined') {
        return;
    }

    const container = document.getElementById('root') ?? document.body;
    const titleText = options.title ?? '应用启动失败';
    const descriptionText = options.description ?? '冷启动初始化过程中遇到意外错误，请重新加载应用重试。';
    const reloadLabel = options.reloadLabel ?? '重新加载';
    const handleReload = options.onReload ?? (() => {
        if (typeof window !== 'undefined') {
            window.location.reload();
        }
    });

    const wrapper = document.createElement('div');
    wrapper.id = RECOVERY_ROOT_ID;
    wrapper.setAttribute('role', 'alert');
    wrapper.style.cssText = [
        'min-height:100vh',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'padding:24px',
        'background-color:#09090b',
        'color:#f4f4f5',
        'font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif',
        'box-sizing:border-box',
    ].join(';');

    const card = document.createElement('div');
    card.style.cssText = [
        'max-width:420px',
        'width:100%',
        'padding:24px',
        'border-radius:16px',
        'border:1px solid rgba(255,255,255,0.12)',
        'background-color:rgba(24,24,27,0.92)',
        'display:flex',
        'flex-direction:column',
        'gap:12px',
        'text-align:center',
    ].join(';');

    const heading = document.createElement('h1');
    heading.textContent = titleText;
    heading.style.cssText = 'margin:0;font-size:18px;font-weight:600;line-height:1.4;color:#fafafa;';

    const description = document.createElement('p');
    description.textContent = descriptionText;
    description.style.cssText = 'margin:0;font-size:14px;line-height:1.6;color:#a1a1aa;';

    card.appendChild(heading);
    card.appendChild(description);

    const detailMessage = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    if (detailMessage) {
        const detail = document.createElement('p');
        detail.textContent = detailMessage;
        detail.style.cssText = [
            'margin:0',
            'padding:8px 12px',
            'border-radius:8px',
            'background-color:rgba(255,255,255,0.05)',
            'font-size:12px',
            'line-height:1.5',
            'color:#d4d4d8',
            'word-break:break-word',
        ].join(';');
        card.appendChild(detail);
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = reloadLabel;
    button.style.cssText = [
        'margin-top:8px',
        'padding:10px 18px',
        'border:none',
        'border-radius:10px',
        'background-color:#fafafa',
        'color:#09090b',
        'font-size:14px',
        'font-weight:600',
        'cursor:pointer',
    ].join(';');
    button.addEventListener('click', handleReload);

    card.appendChild(button);
    wrapper.appendChild(card);

    container.replaceChildren(wrapper);
};
