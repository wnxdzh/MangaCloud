import React, { useState } from 'react';
import { Check, Copy, Github, Image, Smartphone, TabletSmartphone, Vibrate } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

export const MobileDeployPanel: React.FC = () => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyCommand = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const androidCmd = `npm install && npm run build && npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/haptics && npx cap add android && npx cap sync android && cd android && ./gradlew assembleDebug`;
  const iosCmd = `npm install && npm run build && npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/haptics && npx cap add ios && npx cap sync ios && npx cap open ios`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">
          iOS IPA · Android APK · 格式兼容
        </h1>
        <p className="mt-1.5 text-sm text-[#6E6E73] dark:text-[#98989D] max-w-2xl leading-relaxed">
          打包后的 iOS .ipa 与 Android .apk 内置原生网络直连引擎（CapacitorHttp），<strong>纯手机端独立运行，无需 NAS、无需电脑服务端</strong>，直接登录夸克、百度、Google Drive 并可视化选择任意漫画文件夹。
        </p>
      </div>

      {/* Supported Formats & Haptics Summary Card */}
      <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-6 border border-black/6 dark:border-white/8 grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2.5">
          <div className="flex items-center gap-2.5">
            <Image className="w-4 h-4 text-[#007AFF]" />
            <h2 className="text-base font-semibold">纯手机原生直连 · 全格式原图直出</h2>
          </div>
          <p className="text-sm text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
            移动端安装后自动通过 iOS URLSession / Android OkHttp 直连各大网盘（自动跟随夸克 Cookie 续期与防盗链头），零重编码原流加载并支持：
          </p>
          <p className="text-xs font-mono text-[#1D1D1F] dark:text-[#E5E5EA] leading-relaxed pt-1">
            WEBP（静态与动图） · GIF（原帧动图） · JPG / JPEG · PNG · APNG · AVIF · HEIC / HEIF（苹果原图） · JXL · BMP · TIFF · SVG
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center gap-2.5">
            <Vibrate className="w-4 h-4 text-[#34C759]" />
            <h2 className="text-base font-semibold">iPhone Taptic Engine 触觉反馈</h2>
          </div>
          <p className="text-sm text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
            阅读时按住任意图片 0.4 秒即可触发物理震动并弹出光环提示，随即自动进入图片管理模式——支持一键选中同日图片、区间连选、查看图片详情、收藏与云端批量删除。
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
        {/* iOS IPA + PWA Card */}
        <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-6 border border-black/6 dark:border-white/8 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#007AFF]/12 text-[#007AFF] flex items-center justify-center shrink-0">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#1D1D1F] dark:text-white">
                  苹果 iPhone：无签名 IPA 与免签 PWA
                </h2>
                <p className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                  内置 .github/workflows/build-ios-ipa.yml · 含原生震动插件
                </p>
              </div>
            </div>

            <ol className="space-y-2 text-sm text-[#424245] dark:text-[#AEAEB2] leading-relaxed">
              <li>
                <strong className="text-[#1D1D1F] dark:text-white">方案 A（生成原生 IPA）：</strong>
                同步至 GitHub 后，在 Actions 中运行 <strong>Build iOS IPA</strong>，即可下载{' '}
                <code className="font-mono text-xs">MangaCloud-iOS-Unsigned.ipa</code>，通过巨魔商店（TrollStore）、AltStore、SideStore 或自签工具直接安装，完整启用 iPhone Taptic Engine 物理震动。
              </li>
              <li>
                <strong className="text-[#1D1D1F] dark:text-white">方案 B（零电脑即刻安装）：</strong>
                用 Safari 打开应用，点击分享 → 添加到主屏幕，立即全屏运行且永不掉签。
              </li>
            </ol>

            <div className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E] p-3.5">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  Mac / Xcode 本地构建命令
                </span>
                <button
                  type="button"
                  onClick={() => void copyCommand('ios', iosCmd)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#007AFF] hover:opacity-80 min-h-[32px] px-2"
                >
                  {copiedKey === 'ios' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'ios' ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="text-[11px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA] overflow-x-auto whitespace-pre-wrap break-all">
                {iosCmd}
              </pre>
            </div>
          </div>

          <div className="mt-5">
            <PWAInstallButton />
          </div>
        </section>

        {/* Android APK Card */}
        <section className="rounded-3xl bg-white dark:bg-[#1C1C1E] p-6 border border-black/6 dark:border-white/8 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#34C759]/12 text-[#34C759] flex items-center justify-center shrink-0">
                <TabletSmartphone className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#1D1D1F] dark:text-white">
                  安卓手机：云端自动编译 APK
                </h2>
                <p className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                  内置 .github/workflows/build-apk.yml · 含原生震动插件
                </p>
              </div>
            </div>

            <ol className="space-y-2 text-sm text-[#424245] dark:text-[#AEAEB2] leading-relaxed">
              <li>1. 将项目同步到您的 GitHub 仓库。</li>
              <li>2. 进入仓库 <strong>Actions → Build Android APK</strong>，等待约 2 分钟自动完成云端构建。</li>
              <li>3. 在页面底部 Artifacts 中下载 <strong>MangaCloud-Android-APK</strong>，解压即可直接安装到安卓手机。</li>
            </ol>

            <div className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E] p-3.5">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                  本地编译 Android APK 命令
                </span>
                <button
                  type="button"
                  onClick={() => void copyCommand('android', androidCmd)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#007AFF] hover:opacity-80 min-h-[32px] px-2"
                >
                  {copiedKey === 'android' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'android' ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="text-[11px] font-mono text-[#1D1D1F] dark:text-[#E5E5EA] overflow-x-auto whitespace-pre-wrap break-all">
                {androidCmd}
              </pre>
            </div>
          </div>

          <div className="mt-5 flex items-center gap-2.5 text-xs text-[#6E6E73] dark:text-[#98989D] pt-3 border-t border-black/6 dark:border-white/8">
            <Github className="w-4 h-4 shrink-0 text-[#1D1D1F] dark:text-white" />
            <span>准备好上传时，告诉我“同步到 GitHub”即可连接您的仓库自动触发双端打包。</span>
          </div>
        </section>
      </div>
    </div>
  );
};
