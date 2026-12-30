import React from 'react';
import type { Platform } from '../../shared/types';

interface PlatformIconProps {
  platform: Platform;
  className?: string;
}

/**
 * 四大直播平台官方高清图标（斗鱼 / B站 / 虎牙 / 油管）
 */
export const PlatformIcon: React.FC<PlatformIconProps> = ({
  platform,
  className = 'h-6 w-6',
}) => {
  switch (platform) {
    case 'bilibili':
      // 标准 Simple Icons Bilibili 小电视矢量图标（粉底白标，干净无活动字）
      return (
        <span
          className={`inline-flex items-center justify-center rounded-[6px] bg-[#FB7299] p-[3px] shrink-0 ${className}`}
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24" fill="#FFFFFF" className="h-full w-full">
            <path d="M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.574 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.996 2.262-1.52 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386z" />
          </svg>
        </span>
      );

    case 'douyu':
      return (
        <img
          src="./platforms/douyu.png"
          alt="斗鱼"
          className={`rounded-[6px] object-cover shrink-0 ${className}`}
          draggable={false}
        />
      );

    case 'huya':
      return (
        <img
          src="./platforms/huya.png"
          alt="虎牙"
          className={`rounded-[6px] object-cover bg-white shrink-0 ${className}`}
          draggable={false}
        />
      );

    case 'youtube':
      return (
        <img
          src="./platforms/youtube.png"
          alt="油管"
          className={`object-contain shrink-0 ${className}`}
          draggable={false}
        />
      );
  }
};
