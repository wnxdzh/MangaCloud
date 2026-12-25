import React, { useEffect, useState } from 'react';
import {
  Cloud,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DriveAccount, DriveProvider, QrInitResponse } from '../types';
import { connectDriveManual, initQrLogin, isNativeApp, pollQrLogin } from '../services/api';

interface ConnectDriveModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (drive: DriveAccount) => void;
}

const DRIVE_OPTIONS: Array<{
  id: DriveProvider;
  label: string;
  desc: string;
  supportsQr: boolean;
}> = [
  { id: 'quark', label: '夸克网盘', desc: '支持扫码登录与 Cookie 防风控直连', supportsQr: true },
  { id: 'baidu', label: '百度网盘', desc: '支持扫码授权、OpenAPI Token 与 Cookie', supportsQr: true },
  { id: 'gdrive', label: 'Google Drive', desc: '支持 Drive v3 Token 直连或 AList 长期挂载', supportsQr: false },
  { id: 'alist', label: 'AList / OpenList', desc: '统一聚合夸克、百度、Google Drive、阿里、115', supportsQr: false },
  { id: 'webdav', label: 'WebDAV', desc: '兼容 NAS、群晖、极空间、坚果云与网盘桥接', supportsQr: false },
  { id: 'aliyun', label: '阿里云盘', desc: '通过 AList 或 WebDAV 协议稳定接入', supportsQr: false },
  { id: 'drive115', label: '115 网盘', desc: '通过 AList 挂载实现免风控高速读图', supportsQr: false },
];

export const ConnectDriveModal: React.FC<ConnectDriveModalProps> = ({
  open,
  onClose,
  onConnected,
}) => {
  const [provider, setProvider] = useState<DriveProvider>('quark');
  const [authTab, setAuthTab] = useState<'qr' | 'manual'>('qr');
  const [gdriveMode, setGdriveMode] = useState<'token' | 'alist'>('token');
  const [name, setName] = useState('');
  const [rootPath, setRootPath] = useState('/漫画');
  const [rootFolderId, setRootFolderId] = useState('0');
  const [cookie, setCookie] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const [qrState, setQrState] = useState<QrInitResponse | null>(null);
  const [qrStatusText, setQrStatusText] = useState('');
  const [loadingQr, setLoadingQr] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedMeta = DRIVE_OPTIONS.find((d) => d.id === provider)!;

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (!selectedMeta.supportsQr) {
      setAuthTab('manual');
    }
  }, [open, provider, selectedMeta.supportsQr]);

  const loadQrCode = async (targetProvider: DriveProvider) => {
    setLoadingQr(true);
    setErrorMsg(null);
    setQrState(null);
    try {
      const res = await initQrLogin(targetProvider, rootPath);
      setQrState(res);
      setQrStatusText(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '二维码获取失败');
    } finally {
      setLoadingQr(false);
    }
  };

  useEffect(() => {
    if (!open || authTab !== 'qr' || !selectedMeta.supportsQr) return;
    void loadQrCode(provider);
  }, [open, authTab, provider]);

  // Poll QR code status every 2.5s while pending
  useEffect(() => {
    if (!open || authTab !== 'qr' || !qrState || qrState.status !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const poll = await pollQrLogin(qrState.qrId);
        setQrStatusText(poll.message);
        if (poll.status === 'confirmed' && poll.drive) {
          window.clearInterval(timer);
          onConnected(poll.drive);
          onClose();
        } else if (poll.status === 'expired' || poll.status === 'fallback_needed') {
          window.clearInterval(timer);
          setQrState((prev) => (prev ? { ...prev, status: 'fallback_needed' } : prev));
        }
      } catch {
        // Silent retry on transient poll error
      }
    }, 2500);

    return () => window.clearInterval(timer);
  }, [open, authTab, qrState, onConnected, onClose]);

  if (!open) return null;

  const handleManualConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      // For Aliyun / 115 / Google Drive (AList mode) users who enter an AList URL, route via AList protocol
      const effectiveProvider: DriveProvider =
        ((provider === 'aliyun' || provider === 'drive115') && baseUrl.trim()) ||
        (provider === 'gdrive' && gdriveMode === 'alist')
          ? 'alist'
          : provider;

      const effectiveFolderId =
        provider === 'gdrive'
          ? rootFolderId.trim() && rootFolderId.trim() !== '0'
            ? rootFolderId.trim()
            : 'root'
          : rootFolderId.trim() || '0';

      const { drive } = await connectDriveManual({
        provider: effectiveProvider,
        name: name.trim() || selectedMeta.label,
        rootPath: rootPath.trim() || '/漫画',
        rootFolderId: effectiveFolderId,
        cookie: cookie.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
        baseUrl: effectiveProvider === 'alist' || effectiveProvider === 'webdav' ? baseUrl.trim() || undefined : undefined,
        username: username.trim() || undefined,
        password: password || undefined,
      });
      onConnected(drive);
      onClose();
      setCookie('');
      setAccessToken('');
      setPassword('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连接失败，请检查填写内容');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] shadow-2xl border border-black/5 dark:border-white/10 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag handle (mobile) */}
        <div className="pt-3 pb-1 flex justify-center sm:hidden">
          <div className="w-10 h-1 rounded-full bg-[#D2D2D7] dark:bg-[#48484A]" />
        </div>

        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/6 dark:border-white/8">
          <div>
            <h2 className="text-lg font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              添加云端网盘
            </h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              {isNativeApp()
                ? '手机端直连网盘（零 NAS/服务器）· 凭证仅存本机沙盒，图片纯内存缓存'
                : '零手机存储占用 · 凭据仅保留在内存会话中，不写入本地磁盘'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#86868B] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Provider Grid */}
          <div>
            <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-2.5">
              选择网盘类型
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {DRIVE_OPTIONS.map((opt) => {
                const active = provider === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setProvider(opt.id);
                      setErrorMsg(null);
                      if (opt.supportsQr) setAuthTab('qr');
                      else setAuthTab('manual');
                    }}
                    className={`text-left p-3 rounded-2xl border transition-all min-h-[68px] ${
                      active
                        ? 'border-[#007AFF] bg-[#007AFF]/8 dark:bg-[#0A84FF]/14'
                        : 'border-black/8 dark:border-white/10 hover:bg-black/[0.02] dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                      {opt.label}
                    </div>
                    <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] mt-1 line-clamp-2 leading-snug">
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auth Method Segmented Control (for Quark / Baidu) */}
          {selectedMeta.supportsQr && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
              <button
                type="button"
                onClick={() => setAuthTab('qr')}
                className={`flex items-center justify-center gap-2 min-h-[40px] rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                  authTab === 'qr'
                    ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                <QrCode className="w-4 h-4 shrink-0" />
                <span>扫码登录</span>
              </button>
              <button
                type="button"
                onClick={() => setAuthTab('manual')}
                className={`flex items-center justify-center gap-2 min-h-[40px] rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                  authTab === 'manual'
                    ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                <span>Cookie / Token 直连</span>
              </button>
            </div>
          )}

          {/* QR Code Panel */}
          {authTab === 'qr' && selectedMeta.supportsQr ? (
            <div className="flex flex-col items-center text-center py-4 px-4 rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E]/60">
              <div className="w-52 h-52 rounded-2xl bg-white p-3 shadow-sm flex items-center justify-center overflow-hidden">
                {loadingQr ? (
                  <Loader2 className="w-8 h-8 text-[#007AFF] animate-spin" />
                ) : qrState?.qrDataUrl ? (
                  <img
                    src={qrState.qrDataUrl}
                    alt={`${selectedMeta.label} 扫码登录二维码`}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <QrCode className="w-16 h-16 text-[#86868B]" />
                )}
              </div>

              <p className="mt-4 text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7] max-w-sm leading-relaxed">
                {qrStatusText || `打开手机「${selectedMeta.label} App」扫描二维码`}
              </p>

              <div className="mt-4 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void loadQrCode(provider)}
                  disabled={loadingQr}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl text-xs font-medium bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white border border-black/8 dark:border-white/10 hover:opacity-90 transition-opacity whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingQr ? 'animate-spin' : ''}`} />
                  <span>刷新二维码</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAuthTab('manual')}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl text-xs font-medium bg-[#007AFF] text-white hover:bg-[#0066D6] transition-colors whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>改用 Cookie / Token</span>
                </button>
              </div>
            </div>
          ) : (
            <form id="connect-drive-form" onSubmit={handleManualConnect} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                    书库别名
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={`我的${selectedMeta.label}`}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                    漫画根目录路径（作者上一级）
                  </label>
                  <input
                    type="text"
                    value={rootPath}
                    onChange={(e) => setRootPath(e.target.value)}
                    placeholder="/漫画"
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                  />
                </div>
              </div>

              {provider === 'quark' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      夸克网页端 Cookie（从 pan.quark.cn 开发者工具复制）
                    </label>
                    <textarea
                      rows={3}
                      value={cookie}
                      onChange={(e) => setCookie(e.target.value)}
                      placeholder="__pus=...; __puus=...;"
                      required
                      className="w-full p-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none resize-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      夸克根目录 Folder ID（留 0 代表根目录，或填写漫画目录 fid）
                    </label>
                    <input
                      type="text"
                      value={rootFolderId}
                      onChange={(e) => setRootFolderId(e.target.value)}
                      placeholder="0"
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono text-[#1D1D1F] dark:text-white border border-transparent focus:border-[#007AFF] focus:outline-none"
                    />
                  </div>
                </>
              )}

              {provider === 'baidu' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      百度开放平台 Access Token（推荐，直链最稳）
                    </label>
                    <input
                      type="password"
                      value={accessToken}
                      onChange={(e) => setAccessToken(e.target.value)}
                      placeholder="121.xxxxxxxx..."
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      或填写网页端 Cookie（BDUSS / STOKEN）
                    </label>
                    <textarea
                      rows={2}
                      value={cookie}
                      onChange={(e) => setCookie(e.target.value)}
                      placeholder="BDUSS=...; STOKEN=...;"
                      className="w-full p-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none resize-none"
                    />
                  </div>
                </>
              )}

              {provider === 'gdrive' && (
                <>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                    <button
                      type="button"
                      onClick={() => setGdriveMode('token')}
                      className={`min-h-[38px] rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                        gdriveMode === 'token'
                          ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                          : 'text-[#6E6E73] dark:text-[#98989D]'
                      }`}
                    >
                      Drive v3 Token 直连
                    </button>
                    <button
                      type="button"
                      onClick={() => setGdriveMode('alist')}
                      className={`min-h-[38px] rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                        gdriveMode === 'alist'
                          ? 'bg-white dark:bg-[#3A3A3C] text-[#1D1D1F] dark:text-white shadow-sm'
                          : 'text-[#6E6E73] dark:text-[#98989D]'
                      }`}
                    >
                      AList 长期挂载（推荐）
                    </button>
                  </div>

                  {gdriveMode === 'token' ? (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          Google Drive Access Token（部署后由使用者自行填写，不写入代码库）
                        </label>
                        <input
                          type="password"
                          required
                          value={accessToken}
                          onChange={(e) => setAccessToken(e.target.value)}
                          placeholder="ya29.a0AfH6SM..."
                          className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          漫画根目录 Folder ID（留空或填 root 代表我的云端硬盘根目录）
                        </label>
                        <input
                          type="text"
                          value={rootFolderId === '0' ? '' : rootFolderId}
                          onChange={(e) => setRootFolderId(e.target.value || 'root')}
                          placeholder="root 或链接 folders/ 后面的文件夹 ID"
                          className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          AList / OpenList 服务器地址（后台自动续期 Google Drive，适合 iOS/Android 长期用）
                        </label>
                        <div className="relative">
                          <Server className="w-4 h-4 text-[#8E8E93] absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="url"
                            required
                            value={baseUrl}
                            onChange={(e) => setBaseUrl(e.target.value)}
                            placeholder="https://alist.example.com"
                            className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          AList API Token（公开只读可留空，开启删除功能需填写）
                        </label>
                        <input
                          type="password"
                          value={accessToken}
                          onChange={(e) => setAccessToken(e.target.value)}
                          placeholder="alist-xxxxxxxx..."
                          className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                        />
                      </div>
                    </>
                  )}
                </>
              )}

              {(provider === 'alist' ||
                provider === 'webdav' ||
                provider === 'aliyun' ||
                provider === 'drive115') && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      {provider === 'webdav' ? 'WebDAV 服务器地址' : 'AList / OpenList 服务器地址'}
                    </label>
                    <div className="relative">
                      <Server className="w-4 h-4 text-[#8E8E93] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="url"
                        required
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        placeholder={
                          provider === 'webdav'
                            ? 'https://your-nas.example.com/dav'
                            : 'https://alist.example.com'
                        }
                        className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                      />
                    </div>
                  </div>

                  {provider === 'webdav' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          用户名
                        </label>
                        <input
                          type="text"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder="admin"
                          className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm text-[#1D1D1F] dark:text-white border border-transparent focus:border-[#007AFF] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          密码 / 应用专用密码
                        </label>
                        <input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm text-[#1D1D1F] dark:text-white border border-transparent focus:border-[#007AFF] focus:outline-none"
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                        AList API Token（公开只读可留空，开启删除功能需填写）
                      </label>
                      <input
                        type="password"
                        value={accessToken}
                        onChange={(e) => setAccessToken(e.target.value)}
                        placeholder="alist-xxxxxxxx..."
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                      />
                    </div>
                  )}
                </>
              )}

              <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E]/60 text-xs text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-[#34C759] shrink-0 mt-0.5" />
                <span>
                  防风控已自动开启：服务端内置 2 并发令牌桶限速、随机间隔抖动与 64MB 内存缓存，阅读往返翻页零额外网盘请求。
                </span>
              </div>
            </form>
          )}

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-[#FF3B30]/10 text-[#FF3B30] text-xs font-medium">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        {(authTab === 'manual' || !selectedMeta.supportsQr) && (
          <div className="px-6 py-4 border-t border-black/6 dark:border-white/8 flex items-center justify-end gap-3 bg-white/90 dark:bg-[#1C1C1E]/90 backdrop-blur-md pb-safe">
            <button
              type="button"
              onClick={onClose}
              className="px-4 min-h-[44px] rounded-xl text-sm font-medium text-[#6E6E73] dark:text-[#AEAEB2] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              form="connect-drive-form"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-2 px-6 min-h-[44px] rounded-xl text-sm font-medium bg-[#007AFF] text-white hover:bg-[#0066D6] disabled:opacity-50 transition-all active:scale-[0.98]"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Cloud className="w-4 h-4" />
              )}
              <span>连接并扫描书库</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
