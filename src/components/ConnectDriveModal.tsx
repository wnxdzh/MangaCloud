import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Cloud,
  Folder,
  FolderOpen,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { CloudFolderNode, DriveAccount, DriveProvider, QrInitResponse } from '../types';
import {
  browseDriveFolders,
  connectDriveManual,
  initQrLogin,
  pollQrLogin,
  updateDriveRoot,
} from '../services/api';

interface ConnectDriveModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (drive: DriveAccount) => void;
}

interface Crumb {
  id: string;
  name: string;
  path: string;
}

const DRIVE_OPTIONS: Array<{
  id: DriveProvider;
  label: string;
  desc: string;
  supportsQr: boolean;
}> = [
  { id: 'quark', label: '夸克网盘', desc: '手机直连，支持扫码与 Cookie', supportsQr: true },
  { id: 'baidu', label: '百度网盘', desc: '手机直连，支持扫码、Token 与 Cookie', supportsQr: true },
  { id: 'gdrive', label: 'Google Drive', desc: '手机直连 Drive v3，支持自选根目录', supportsQr: false },
  { id: 'webdav', label: 'WebDAV', desc: '可选兼容坚果云或私有网盘', supportsQr: false },
  { id: 'alist', label: 'AList / OpenList', desc: '可选聚合阿里云盘 / 115 等多网盘', supportsQr: false },
];

export const ConnectDriveModal: React.FC<ConnectDriveModalProps> = ({
  open,
  onClose,
  onConnected,
}) => {
  const [step, setStep] = useState<'credentials' | 'pick_folder'>('credentials');
  const [provider, setProvider] = useState<DriveProvider>('quark');
  const [authTab, setAuthTab] = useState<'qr' | 'manual'>('qr');
  const [name, setName] = useState('');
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

  // Step 2: Visual folder picker state right after verifying credentials
  const [connectedDrive, setConnectedDrive] = useState<DriveAccount | null>(null);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [folders, setFolders] = useState<CloudFolderNode[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [savingRoot, setSavingRoot] = useState(false);

  const selectedMeta = DRIVE_OPTIONS.find((d) => d.id === provider) ?? DRIVE_OPTIONS[0];

  const resetModal = useCallback(() => {
    setStep('credentials');
    setConnectedDrive(null);
    setCrumbs([]);
    setFolders([]);
    setErrorMsg(null);
    setQrState(null);
    setQrStatusText('');
    setCookie('');
    setAccessToken('');
    setPassword('');
  }, []);

  const handleClose = useCallback(() => {
    resetModal();
    onClose();
  }, [onClose, resetModal]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (!selectedMeta.supportsQr) {
      setAuthTab('manual');
    }
  }, [open, provider, selectedMeta.supportsQr]);

  const loadFolder = useCallback(async (drive: DriveAccount, folderId: string, path: string) => {
    setLoadingFolders(true);
    setErrorMsg(null);
    try {
      const res = await browseDriveFolders(drive.id, { folderId, path });
      setFolders(res.folders);
    } catch (err) {
      setFolders([]);
      setErrorMsg(err instanceof Error ? err.message : '目录加载失败，请重试');
    } finally {
      setLoadingFolders(false);
    }
  }, []);

  const enterFolderPickerStep = useCallback(
    (
      drive: DriveAccount,
      prefetched?: { currentPath: string; currentFolderId: string; folders: CloudFolderNode[] }
    ) => {
      const rootId = drive.provider === 'gdrive' ? 'root' : '0';
      setConnectedDrive(drive);
      setCrumbs([{ id: rootId, name: '全部文件', path: '/' }]);
      setErrorMsg(null);
      setStep('pick_folder');
      if (prefetched) {
        setFolders(prefetched.folders);
      } else {
        void loadFolder(drive, rootId, '/');
      }
    },
    [loadFolder]
  );

  const loadQrCode = useCallback(async (targetProvider: DriveProvider) => {
    setLoadingQr(true);
    setErrorMsg(null);
    setQrState(null);
    try {
      const res = await initQrLogin(targetProvider, '/');
      setQrState(res);
      setQrStatusText(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '二维码获取失败');
    } finally {
      setLoadingQr(false);
    }
  }, []);

  useEffect(() => {
    if (!open || step !== 'credentials' || authTab !== 'qr' || !selectedMeta.supportsQr) return;
    void loadQrCode(provider);
  }, [open, step, authTab, provider, selectedMeta.supportsQr, loadQrCode]);

  // Poll QR code status every 2.5s while pending
  useEffect(() => {
    if (
      !open ||
      step !== 'credentials' ||
      authTab !== 'qr' ||
      !qrState ||
      qrState.status !== 'pending'
    ) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const poll = await pollQrLogin(qrState.qrId);
        setQrStatusText(poll.message);
        if (poll.status === 'confirmed' && poll.drive) {
          window.clearInterval(timer);
          enterFolderPickerStep(poll.drive);
        } else if (poll.status === 'expired' || poll.status === 'fallback_needed') {
          window.clearInterval(timer);
          setQrState((prev) => (prev ? { ...prev, status: 'fallback_needed' } : prev));
        }
      } catch {
        // Silent retry on transient poll error
      }
    }, 2500);

    return () => window.clearInterval(timer);
  }, [open, step, authTab, qrState, enterFolderPickerStep]);

  if (!open) return null;

  const handleManualConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const { drive, rootBrowse } = await connectDriveManual({
        provider,
        name: name.trim() || selectedMeta.label,
        rootPath: '/',
        rootFolderId: provider === 'gdrive' ? 'root' : '0',
        cookie: cookie.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
        baseUrl:
          provider === 'alist' || provider === 'webdav' ? baseUrl.trim() || undefined : undefined,
        username: username.trim() || undefined,
        password: password || undefined,
      });
      setCookie('');
      setAccessToken('');
      setPassword('');
      enterFolderPickerStep(drive, rootBrowse);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连接验证失败，请检查填写内容');
    } finally {
      setSubmitting(false);
    }
  };

  const currentCrumb = crumbs[crumbs.length - 1] ?? {
    id: connectedDrive?.provider === 'gdrive' ? 'root' : '0',
    name: '全部文件',
    path: '/',
  };

  const handleConfirmFolder = async () => {
    if (!connectedDrive) return;
    setSavingRoot(true);
    setErrorMsg(null);
    try {
      const { drive: updated } = await updateDriveRoot(connectedDrive.id, {
        rootPath: currentCrumb.path,
        rootFolderId: currentCrumb.id,
      });
      onConnected(updated);
      resetModal();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存目录失败');
    } finally {
      setSavingRoot(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm"
      onClick={handleClose}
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
              {step === 'credentials' ? '添加云端网盘' : `选择漫画根目录 · ${connectedDrive?.name ?? ''}`}
            </h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              {step === 'credentials'
                ? '纯手机直连，不依赖 NAS · 登录成功后可可视化点选任意网盘文件夹'
                : '点选进入存放「作者文件夹」的目录，或直接确认使用当前目录'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭弹窗"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[#86868B] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {step === 'pick_folder' && connectedDrive ? (
          <>
            {/* Breadcrumb Bar */}
            <div className="px-5 py-2.5 bg-[#F5F5F7] dark:bg-[#2C2C2E]/70 border-b border-black/6 dark:border-white/8 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 overflow-x-auto min-w-0 text-xs">
                {crumbs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const prevIdx = crumbs.length - 2;
                      const target = crumbs[prevIdx];
                      if (!target) return;
                      setCrumbs((prev) => prev.slice(0, prevIdx + 1));
                      void loadFolder(connectedDrive, target.id, target.path);
                    }}
                    aria-label="返回上一级"
                    className="min-h-[32px] min-w-[32px] mr-1 flex items-center justify-center rounded-lg bg-white dark:bg-[#3A3A3C] text-[#007AFF] shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                )}
                {crumbs.map((c, idx) => (
                  <React.Fragment key={`${c.id}-${idx}`}>
                    {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-[#8E8E93] shrink-0" />}
                    <button
                      type="button"
                      onClick={() => {
                        if (idx === crumbs.length - 1) return;
                        setCrumbs((prev) => prev.slice(0, idx + 1));
                        void loadFolder(connectedDrive, c.id, c.path);
                      }}
                      className={`px-2 py-1 rounded-lg whitespace-nowrap transition-colors ${
                        idx === crumbs.length - 1
                          ? 'font-semibold text-[#1D1D1F] dark:text-white'
                          : 'text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#007AFF]'
                      }`}
                    >
                      {c.name}
                    </button>
                  </React.Fragment>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void loadFolder(connectedDrive, currentCrumb.id, currentCrumb.path)}
                disabled={loadingFolders}
                aria-label="刷新目录"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-[#6E6E73] dark:text-[#AEAEB2] shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingFolders ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Folder Tree */}
            <div className="flex-1 overflow-y-auto px-5 py-4 min-h-[260px]">
              {loadingFolders ? (
                <div className="h-52 flex flex-col items-center justify-center gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                  <Loader2 className="w-6 h-6 text-[#007AFF] animate-spin" />
                  <span>正在读取云端目录…</span>
                </div>
              ) : errorMsg ? (
                <div className="p-4 rounded-2xl bg-[#FF3B30]/10 text-[#FF3B30] text-xs leading-relaxed">
                  {errorMsg}
                </div>
              ) : folders.length === 0 ? (
                <div className="h-52 flex flex-col items-center justify-center text-center px-4 text-[#6E6E73] dark:text-[#98989D]">
                  <FolderOpen className="w-8 h-8 opacity-50 mb-2" />
                  <p className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    当前目录下没有更多子文件夹
                  </p>
                  <p className="text-xs mt-1">
                    可直接点击下方按钮将当前目录设为漫画根目录。
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E]/60 divide-y divide-black/5 dark:divide-white/6 overflow-hidden">
                  {folders.map((folder) => (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => {
                        setCrumbs((prev) => [
                          ...prev,
                          { id: folder.id, name: folder.name, path: folder.path },
                        ]);
                        void loadFolder(connectedDrive, folder.id, folder.path);
                      }}
                      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Folder className="w-5 h-5 text-[#007AFF] shrink-0" />
                        <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {folder.name}
                        </span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#8E8E93] shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Step 2 Footer */}
            <div className="px-6 py-4 border-t border-black/6 dark:border-white/8 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-md pb-safe space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                <span className="shrink-0">已选漫画根目录</span>
                <span className="font-mono text-[#1D1D1F] dark:text-white truncate">
                  {currentCrumb.path}
                </span>
              </div>
              <button
                type="button"
                disabled={savingRoot}
                onClick={() => void handleConfirmFolder()}
                className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-6 rounded-xl text-sm font-semibold bg-[#007AFF] text-white hover:bg-[#0066D6] disabled:opacity-50 transition-all active:scale-[0.98]"
              >
                {savingRoot ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>确认目录并扫描书库</span>
              </button>
            </div>
          </>
        ) : (
          <>
            {/* Scrollable Step 1 Content */}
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
                    <span>扫码登录（推荐）</span>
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
                  <p className="mt-1 text-xs text-[#6E6E73] dark:text-[#98989D]">
                    扫码确认后将自动打开目录树，供您自由点选漫画根目录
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
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                      书库别名（可选）
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={`我的${selectedMeta.label}`}
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-sm text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                    />
                  </div>

                  {provider === 'quark' && (
                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                        夸克网页端完整 Cookie（需包含 __puus）
                      </label>
                      <textarea
                        rows={3}
                        value={cookie}
                        onChange={(e) => setCookie(e.target.value)}
                        placeholder="__pus=...; __puus=...; __kp=...;"
                        required
                        className="w-full p-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none resize-none"
                      />
                      <p className="text-[11px] text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                        获取方式：登录 pan.quark.cn → 按 F12 打开「网络 (Network)」→ 筛选 <code className="font-mono">sort</code> 请求 → 复制 Request Headers 中的完整 <code className="font-mono">Cookie</code>（切勿使用 <code className="font-mono">document.cookie</code>，否则缺少 HttpOnly 的 <code className="font-mono">__puus</code> 会报 401）。
                      </p>
                    </div>
                  )}

                  {provider === 'baidu' && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          百度开放平台 Access Token（可选，与下方 Cookie 二选一）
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
                          或网页端 Cookie（需包含 BDUSS 与 STOKEN）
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
                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                        Google Drive Access Token（Drive v3 直连，不绑定外部浏览器）
                      </label>
                      <input
                        type="password"
                        required
                        value={accessToken}
                        onChange={(e) => setAccessToken(e.target.value)}
                        placeholder="ya29.a0AfH6SM..."
                        className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F5F5F7] dark:bg-[#2C2C2E] text-xs font-mono text-[#1D1D1F] dark:text-white placeholder:text-[#8E8E93] border border-transparent focus:border-[#007AFF] focus:outline-none"
                      />
                      <p className="text-[11px] text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                        验证通过后将自动列出您的「我的云端硬盘」目录树，直接点选任意漫画文件夹即可，无需手填 Folder ID。
                      </p>
                    </div>
                  )}

                  {(provider === 'alist' || provider === 'webdav') && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-[#6E6E73] dark:text-[#98989D] mb-1.5">
                          {provider === 'webdav' ? 'WebDAV 地址' : 'AList / OpenList 地址'}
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
                                ? 'https://dav.jianguoyun.com/dav'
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
                              placeholder="account@example.com"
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
                      凭据仅保存在当前内存会话中，不写入本地磁盘；验证通过后立即进入网盘目录树，自由选择任意漫画文件夹。
                    </span>
                  </div>
                </form>
              )}

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-[#FF3B30]/10 text-[#FF3B30] text-xs font-medium leading-relaxed">
                  {errorMsg}
                </div>
              )}
            </div>

            {/* Sticky Step 1 Footer */}
            {(authTab === 'manual' || !selectedMeta.supportsQr) && (
              <div className="px-6 py-4 border-t border-black/6 dark:border-white/8 flex items-center justify-end gap-3 bg-white/90 dark:bg-[#1C1C1E]/90 backdrop-blur-md pb-safe">
                <button
                  type="button"
                  onClick={handleClose}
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
                  <span>验证并选择目录</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
