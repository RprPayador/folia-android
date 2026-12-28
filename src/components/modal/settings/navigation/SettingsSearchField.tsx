import React from 'react';
import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isAndroidRuntime } from '../../../../platform/runtime';

// src/components/modal/settings/navigation/SettingsSearchField.tsx
// 设置的搜索框：宽屏时在侧栏顶端，紧凑档时在顶栏的菜单按钮右边，两处共用这一个受控输入框。
// 回车交给调用方（跳到第一条命中）；Escape 先清空查询，只有空的时候才让出去关掉整个弹窗。

type SettingsSearchFieldProps = {
    query: string;
    onQueryChange: (query: string) => void;
    /** 回车：由调用方决定要不要落到第一条命中。 */
    onSubmitQuery: () => void;
    className?: string;
};

export const SettingsSearchField: React.FC<SettingsSearchFieldProps> = ({
    query,
    onQueryChange,
    onSubmitQuery,
    className = '',
}) => {
    const { t } = useTranslation();
    const isAndroid = isAndroidRuntime();

    const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            onSubmitQuery();
            return;
        }
        // The first Escape clears the query; only an empty box lets it through to close the dialog.
        if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange('');
        }
    };

    return (
        <label className={`focus-ring-within flex cursor-text items-center gap-2 bg-[var(--st-fill)] text-[color:var(--st-t3)] transition-colors ${isAndroid ? 'h-11 rounded-xl px-3 ring-1 ring-inset ring-transparent focus-within:ring-[var(--st-line2)]' : 'h-8 rounded-lg border border-transparent px-2.5 focus-within:border-[var(--st-line2)]'} ${className}`}>
            <Search size={isAndroid ? 16 : 14} className="shrink-0" />
            <input
                type="search"
                value={query}
                onChange={event => onQueryChange(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={t('options.settingsSearchPlaceholder')}
                aria-label={t('options.settingsSearchPlaceholder')}
                className={`min-w-0 flex-1 bg-transparent text-[color:var(--st-t1)] placeholder:text-[color:var(--st-t3)] [&::-webkit-search-cancel-button]:hidden ${isAndroid ? 'h-full text-[14px]' : 'text-[13px]'}`}
            />
            {query && (
                <button
                    type="button"
                    onClick={event => {
                        event.preventDefault();
                        onQueryChange('');
                    }}
                    aria-label={t('options.settingsSearchClear')}
                    className={`shrink-0 transition-colors hover:text-[color:var(--st-t1)] ${isAndroid ? '-mr-3 grid h-11 w-11 place-items-center rounded-xl' : ''}`}
                >
                    <X size={isAndroid ? 16 : 14} />
                </button>
            )}
        </label>
    );
};

export default SettingsSearchField;
