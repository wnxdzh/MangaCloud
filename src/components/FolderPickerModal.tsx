import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { CloudFolderNode, DriveAccount } from '../types';
import { browseDriveFolders, updateDriveRoot } from '../services/api';

interface FolderPickerModalProps {
  open: boolean;
  drive: DriveAccount | null;
  initialBrowse?: {
    currentPath: string;
    currentFolderId: string;
    folders: CloudFolderNode[];
  } | null;
  onClose: () => void;
  onSelected: (updatedDrive: DriveAccount) => void;
}

interface Crumb {
  id: string;
  name: string;
  path: string;
}

function rootIdForProvider(provider: DriveAccount['provider']): string {
  return provider === 'gdrive' ? 'root' : '0';
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  open,
  drive,
  initialBrowse,
  onClose,
  onSelected,
}) => {
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [folders, setFolders] = useState<CloudFolderNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFolder = useCallback(
    async (targetDrive: DriveAccount, folderId: string, path: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await browseDriveFolders(targetDrive.id, { folderId, path });
        setFolders(res.folders);
      } catch (err) {
        setFolders([]);
        setErrorMsg(err instanceof Error ? err.message : '目录加载失败，请重试');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!open || !drive) return;
    const rootId = rootIdForProvider(drive.provider);
    const rootCrumb: Crumb = { id: rootId, name: '全部文件', path: '/' };
    setCrumbs([rootCrumb]);
    setErrorMsg(null);

    if (initialBrowse && initialBrowse.currentPath === '/') {
      setFolders(initialBrowse.folders);
      setLoading(false);
    } else {
      void loadFolder(drive, rootId, '/');
    }
  }, [open, drive, initialBrowse, loadFolder]);

  if (!open || !drive) return null;

  const currentCrumb = crumbs[crumbs.length - 1] ?? {
    id: rootIdForProvider(drive.provider),
    name: '全部文件',
    path: '/',
  };

  const handleEnterFolder = (folder: CloudFolderNode) => {
    const nextCrumb: Crumb = {
      id: folder.id,
      name: folder.name,
      path: folder.path,
    };
    setCrumbs((prev) => [...prev, nextCrumb]);
    void loadFolder(drive, folder.id, folder.path);
  };

  const handleJumpCrumb = (idx: number) => {
    if (idx === crumbs.length - 1) return;
    const target = crumbs[idx];
    if (!target) return;
    setCrumbs((prev) => prev.slice(0, idx + 1));
    void loadFolder(drive, target.id, target.path);
  };

  const handleGoUp = () => {
    if (crumbs.length <= 1) return;
    handleJumpCrumb(crumbs.length - 2);
  };

  const handleConfirm = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const { drive: updated } = await updateDriveRoot(drive.id, {
        rootPath: currentCrumb.path,
        rootFolderId: currentCrumb.id,
      });
      onSelected(updated);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '目录保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] shadow-2xl border border-black/5 dark:border-white/10 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pt-3 pb-1 flex justify-center sm:hidden">
          <div className="w-10 h-1 rounded-full bg-[#D2D2D7] dark:bg-[#48484A]" />
        </div>

        <div className="flex items-center justify-between px-5 py-4 border-b border-black/6 dark:border-white/8">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
              选择漫画根目录 · {drive.name}
            </h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              进入存放「作者文件夹」的目录后点击底部确认（或直接使用根目录 /）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭目录选择"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-[#86868B] hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Breadcrumb Bar */}
        <div className="px-5 py-2.5 bg-[#F5F5F7] dark:bg-[#2C2C2E]/70 border-b border-black/6 dark:border-white/8 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto min-w-0 text-xs">
            {crumbs.length > 1 && (
              <button
                type="button"
                onClick={handleGoUp}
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
                  onClick={() => handleJumpCrumb(idx)}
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
            onClick={() => void loadFolder(drive, currentCrumb.id, currentCrumb.path)}
            disabled={loading}
            aria-label="刷新目录"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-[#6E6E73] dark:text-[#AEAEB2] shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Folder List */}
        <div className="flex-1 overflow-y-auto px-4 py-3 min-h-[260px]">
          {loading ? (
            <div className="h-56 flex flex-col items-center justify-center gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
              <Loader2 className="w-6 h-6 text-[#007AFF] animate-spin" />
              <span>正在读取网盘目录…</span>
            </div>
          ) : errorMsg ? (
            <div className="p-4 rounded-2xl bg-[#FF3B30]/10 text-[#FF3B30] text-xs leading-relaxed space-y-3">
              <p>{errorMsg}</p>
              <button
                type="button"
                onClick={() => void loadFolder(drive, currentCrumb.id, currentCrumb.path)}
                className="px-3.5 min-h-[36px] rounded-xl bg-[#FF3B30] text-white font-medium"
              >
                重新加载
              </button>
            </div>
          ) : folders.length === 0 ? (
            <div className="h-52 flex flex-col items-center justify-center text-center px-4 text-[#6E6E73] dark:text-[#98989D]">
              <FolderOpen className="w-8 h-8 opacity-50 mb-2" />
              <p className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                当前目录下没有子文件夹
              </p>
              <p className="text-xs mt-1">
                如果这就是存放漫画图片的目录，可直接点击下方按钮设为漫画根目录。
              </p>
            </div>
          ) : (
            <div className="rounded-2xl bg-[#F5F5F7] dark:bg-[#2C2C2E]/60 divide-y divide-black/5 dark:divide-white/6 overflow-hidden">
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => handleEnterFolder(folder)}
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

        {/* Sticky Confirm Footer */}
        <div className="px-5 py-4 border-t border-black/6 dark:border-white/8 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-md pb-safe space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
            <span className="shrink-0">当前选中路径</span>
            <span className="font-mono text-[#1D1D1F] dark:text-white truncate">
              {currentCrumb.path}
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 min-h-[44px] rounded-xl text-sm font-medium text-[#6E6E73] dark:text-[#AEAEB2] bg-[#F2F2F7] dark:bg-[#2C2C2E] whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleConfirm()}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-[#007AFF] text-white text-sm font-semibold hover:bg-[#0066D6] disabled:opacity-50 transition-all active:scale-[0.98]"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              <span>将当前目录设为漫画根目录</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
