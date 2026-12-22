import React from 'react';
import { getSizedCoverUrl } from '../../utils/coverUrl';

// src/components/android/AndroidGalleryCard.tsx
// 触控曲库视图的画廊卡片：方正全出血的封面，信息排在封面下面（眉题一行、标题两行、副信息一行）。
// Folia 歌单、本地专辑与流媒体收藏三处共用这一种卡片语言，与 Bravais 海报墙的画框一致：
// 没有圆角盒子、没有压在封面上的黑底胶囊；选中态是 Lattice 正在播放海报的强调色内描边。

const CARD_COVER_PX = 384;

export interface AndroidGalleryCardProps {
    title: string;
    /** 原始封面地址；没有时画占位图标。 */
    coverUrl?: string;
    /** 眉题左边的来源标记（平台色点）。 */
    eyebrowColor?: string;
    /** 眉题文字（来源 / 类型）。 */
    eyebrowLabel?: string;
    /** 眉题右侧的数量（曲目数）。 */
    countLabel?: string;
    /** 标题下面的一行副信息（歌手 / 创建者 / 简介）。 */
    subtitle?: string;
    isSelected?: boolean;
    testId?: string;
    className?: string;
    fallbackIcon?: React.ReactNode;
    /** 写在按钮上的数据属性（来源、收藏分组等），给探针按来源挑卡片用。 */
    dataAttributes?: Record<string, string>;
    /** 原始数据属性（替代每帧新建 dataAttributes 对象以保持 React.memo 稳定）。 */
    dataSourceId?: string;
    dataCollectionGroup?: string;
    onSelect: () => void;
}

const AndroidGalleryCardInner: React.FC<AndroidGalleryCardProps> = ({
    title,
    coverUrl,
    eyebrowColor,
    eyebrowLabel,
    countLabel,
    subtitle,
    isSelected = false,
    testId,
    className = '',
    fallbackIcon,
    dataAttributes,
    dataSourceId,
    dataCollectionGroup,
    onSelect,
}) => {
    const coverSrc = coverUrl ? getSizedCoverUrl(coverUrl, CARD_COVER_PX) : '';

    return (
        <button
            type="button"
            onClick={onSelect}
            data-testid={testId}
            data-source-id={dataSourceId}
            data-collection-group={dataCollectionGroup}
            {...dataAttributes}
            className={`android-card-item android-gallery-card${isSelected ? ' is-selected' : ''}${className ? ` ${className}` : ''}`}
        >
            <div className="android-gallery-cover">
                {coverSrc ? (
                    <img src={coverSrc} alt={title} loading="lazy" decoding="async" />
                ) : (
                    <div className="android-gallery-empty" aria-hidden="true">{fallbackIcon}</div>
                )}
            </div>
            {(eyebrowLabel || countLabel) && (
                <div className="android-gallery-eyebrow">
                    {eyebrowColor && (
                        <i className="android-gallery-dot" style={{ backgroundColor: eyebrowColor }} aria-hidden="true" />
                    )}
                    {eyebrowLabel && <span data-testid="android-card-source-badge">{eyebrowLabel}</span>}
                    {countLabel && <span className="android-gallery-count">{countLabel}</span>}
                </div>
            )}
            <div className="android-gallery-title">{title}</div>
            {subtitle && <div className="android-gallery-sub">{subtitle}</div>}
        </button>
    );
};

export const AndroidGalleryCard = React.memo(AndroidGalleryCardInner);

export default AndroidGalleryCard;
