import React, { useState } from 'react';
import { Download, Share, PlusSquare, X, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all active:scale-[0.98] whitespace-nowrap shrink-0 min-h-[44px] ${
          compact
            ? 'px-3.5 py-2 text-xs bg-[#007AFF] text-white hover:bg-[#0066D6]'
            : 'w-full px-4 py-3 text-sm bg-[#007AFF] text-white hover:bg-[#0066D6]'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{isIOS ? '安装到 iPhone 主屏幕' : isInstallable ? '一键安装 App' : '安装到手机主屏幕'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] p-6 shadow-2xl border border-black/5 dark:border-white/10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-[#D2D2D7] dark:bg-[#48484A] rounded-full mx-auto mb-5 sm:hidden" />
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                安装「漫境」到手机桌面
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="关闭"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#86868B] hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-sm text-[#424245] dark:text-[#AEAEB2] leading-relaxed">
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-[#007AFF]/12 text-[#007AFF] font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                  1
                </span>
                <p>
                  使用 <strong className="text-[#1D1D1F] dark:text-white">Safari 浏览器</strong>（iPhone）或 Chrome（Android）打开本应用链接。
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-[#007AFF]/12 text-[#007AFF] font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                  2
                </span>
                <p className="flex items-center flex-wrap gap-1.5">
                  点击浏览器底部的
                  <span className="inline-flex items-center gap-1 font-medium text-[#1D1D1F] dark:text-white">
                    <Share className="w-4 h-4 text-[#007AFF]" /> 分享
                  </span>
                  图标（或右上角菜单）。
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-[#007AFF]/12 text-[#007AFF] font-semibold text-xs flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                  3
                </span>
                <p className="flex items-center flex-wrap gap-1.5">
                  向下滑动选择
                  <span className="inline-flex items-center gap-1 font-medium text-[#1D1D1F] dark:text-white">
                    <PlusSquare className="w-4 h-4 text-[#007AFF]" /> 添加到主屏幕
                  </span>
                  ，即可全屏无地址栏沉浸看漫。
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-6 w-full min-h-[46px] rounded-2xl bg-[#1D1D1F] dark:bg-[#F5F5F7] text-white dark:text-[#1D1D1F] text-sm font-medium transition-opacity hover:opacity-90"
            >
              知道了
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-2xl bg-[#1D1D1F]/95 dark:bg-[#2C2C2E]/95 backdrop-blur-md px-4 py-2.5 text-xs font-medium text-white shadow-xl border border-white/10">
      <WifiOff className="w-3.5 h-3.5 text-[#FF9F0A] shrink-0" />
      <span>当前已离线，仅可浏览已缓存页面</span>
    </div>
  );
};
