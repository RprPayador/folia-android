import { useEffect, useState } from 'react';
import { readStoredString, setStoredString } from '../stores/storagePrimitives';

// src/hooks/useOneTimeHint.ts
// 一次性引导提示：某个 key 第一次被使用时返回 true，并把"已展示"写进 localStorage，
// 之后同一个 key 不再提示。localStorage 不可用时（隐私模式、非浏览器环境）静默降级为不提示，
// 避免每次进入视图都重复打扰。

const hasSeenHint = (key: string): boolean => readStoredString(key, '1') === '1';

export const useOneTimeHint = (key: string): boolean => {
    const [shouldHint] = useState(() => !hasSeenHint(key));

    useEffect(() => {
        if (!shouldHint) return;
        setStoredString(key, '1');
    }, [key, shouldHint]);

    return shouldHint;
};

export default useOneTimeHint;
