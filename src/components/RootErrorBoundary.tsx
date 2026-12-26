import React from 'react';
import { hideAppSplash } from '../utils/appSplash';

// src/components/RootErrorBoundary.tsx
// 根级渲染错误边界：首帧或运行期根组件树抛错时确保移除启动遮罩，并展示带重新加载能力的中文恢复界面。

interface RootErrorBoundaryProps {
    children: React.ReactNode;
    onReload?: () => void;
}

interface RootErrorBoundaryState {
    error: Error | null;
}

export class RootErrorBoundary extends React.Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
    constructor(props: RootErrorBoundaryProps) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
        return {
            error: error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown render error'),
        };
    }

    override componentDidCatch(error: Error, info: React.ErrorInfo): void {
        console.error('[Bootstrap] Root component render failed:', error, info);
        hideAppSplash();
    }

    private readonly handleReload = (): void => {
        if (this.props.onReload) {
            this.props.onReload();
            return;
        }
        if (typeof window !== 'undefined') {
            window.location.reload();
        }
    };

    override render(): React.ReactNode {
        if (!this.state.error) {
            return this.props.children;
        }

        return (
            <div
                role="alert"
                style={{
                    minHeight: '100vh',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '24px',
                    backgroundColor: '#09090b',
                    color: '#f4f4f5',
                    fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
                    boxSizing: 'border-box',
                }}
            >
                <div
                    style={{
                        maxWidth: '420px',
                        width: '100%',
                        padding: '24px',
                        borderRadius: '16px',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        backgroundColor: 'rgba(24, 24, 27, 0.92)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                        textAlign: 'center',
                    }}
                >
                    <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 600, lineHeight: 1.4, color: '#fafafa' }}>
                        应用界面渲染异常
                    </h1>
                    <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.6, color: '#a1a1aa' }}>
                        主界面渲染时遇到未预期错误，请重新加载应用重试。
                    </p>
                    {this.state.error.message ? (
                        <p
                            style={{
                                margin: 0,
                                padding: '8px 12px',
                                borderRadius: '8px',
                                backgroundColor: 'rgba(255, 255, 255, 0.05)',
                                fontSize: '12px',
                                lineHeight: 1.5,
                                color: '#d4d4d8',
                                wordBreak: 'break-word',
                            }}
                        >
                            {this.state.error.message}
                        </p>
                    ) : null}
                    <button
                        type="button"
                        onClick={this.handleReload}
                        style={{
                            marginTop: '8px',
                            padding: '10px 18px',
                            border: 'none',
                            borderRadius: '10px',
                            backgroundColor: '#fafafa',
                            color: '#09090b',
                            fontSize: '14px',
                            fontWeight: 600,
                            cursor: 'pointer',
                        }}
                    >
                        重新加载
                    </button>
                </div>
            </div>
        );
    }
}

export default RootErrorBoundary;
