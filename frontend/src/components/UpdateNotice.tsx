import { ArrowUpCircle, Download, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchUpdateCheck, type UpdateCheckResponse } from '../api/system';

const DISMISS_STORAGE_PREFIX = 'triem_ngac_update_dismissed_';

export function getUpdateDismissStorageKey(version: string): string {
  return `${DISMISS_STORAGE_PREFIX}${version}`;
}

export function isUpdateDismissedInSession(version: string): boolean {
  try {
    return sessionStorage.getItem(getUpdateDismissStorageKey(version)) === '1';
  } catch {
    return false;
  }
}

export function setUpdateDismissedInSession(version: string): void {
  try {
    sessionStorage.setItem(getUpdateDismissStorageKey(version), '1');
  } catch {
    /* bỏ qua khi sessionStorage bị chặn */
  }
}

export function clearUpdateDismissedInSession(version: string): void {
  try {
    sessionStorage.removeItem(getUpdateDismissStorageKey(version));
  } catch {
    /* bỏ qua khi sessionStorage bị chặn */
  }
}

export function parseUpdateCheckResponse(value: unknown): UpdateCheckResponse | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  if (typeof data.current_version !== 'string' || typeof data.update_available !== 'boolean') {
    return null;
  }
  return {
    current_version: data.current_version,
    latest_version: typeof data.latest_version === 'string' ? data.latest_version : null,
    update_available: data.update_available,
    release_url: typeof data.release_url === 'string' ? data.release_url : null,
    installer_url: typeof data.installer_url === 'string' ? data.installer_url : null,
    checked_offline: Boolean(data.checked_offline),
  };
}

function safeExternalUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  return trimmed.startsWith('https://') ? trimmed : null;
}

export interface UpdateNoticeProps {
  info?: UpdateCheckResponse | null;
  dismissedVersion?: string | null;
  onDismiss?: (version: string) => void;
}

export function UpdateNotice({ info, dismissedVersion, onDismiss }: UpdateNoticeProps) {
  const isControlled = info !== undefined;
  const [fetchedInfo, setFetchedInfo] = useState<UpdateCheckResponse | null>(null);
  const [localDismissedVersion, setLocalDismissedVersion] = useState<string | null>(null);

  useEffect(() => {
    if (isControlled) return;
    let active = true;
    fetchUpdateCheck()
      .then((raw) => {
        if (!active) return;
        const parsed = parseUpdateCheckResponse(raw);
        if (!parsed) return;
        setFetchedInfo(parsed);
        if (parsed.update_available && parsed.latest_version && isUpdateDismissedInSession(parsed.latest_version)) {
          setLocalDismissedVersion(parsed.latest_version);
        }
      })
      .catch(() => {
        /* bỏ qua im lặng khi offline hoặc endpoint chưa sẵn sàng */
      });
    return () => {
      active = false;
    };
  }, [isControlled]);

  const activeInfo = isControlled ? info : fetchedInfo;
  const latestVersion = activeInfo?.latest_version ?? null;
  if (!activeInfo || !activeInfo.update_available || activeInfo.checked_offline || !latestVersion) {
    return null;
  }

  const isDismissed =
    onDismiss !== undefined
      ? dismissedVersion === latestVersion
      : localDismissedVersion === latestVersion || isUpdateDismissedInSession(latestVersion);
  if (isDismissed) {
    return null;
  }

  const installerUrl = safeExternalUrl(activeInfo.installer_url);
  const releaseUrl = safeExternalUrl(activeInfo.release_url);
  const downloadUrl = installerUrl ?? releaseUrl;

  function handleDismiss(version: string) {
    setUpdateDismissedInSession(version);
    if (onDismiss) {
      onDismiss(version);
    } else {
      setLocalDismissedVersion(version);
    }
  }

  return (
    <aside
      className="update-notice"
      role="status"
      aria-live="polite"
      aria-label="Thông báo cập nhật phiên bản"
    >
      <div className="update-notice-head">
        <span className="update-notice-icon" aria-hidden="true">
          <ArrowUpCircle size={18} strokeWidth={1.9} />
        </span>
        <div className="update-notice-copy">
          <strong className="update-notice-title">Đã có Triếm Ngặc v{latestVersion}</strong>
          <p className="update-notice-sub">Phiên bản hiện tại: v{activeInfo.current_version}</p>
        </div>
        <button
          type="button"
          className="update-notice-close"
          aria-label="Đóng thông báo cập nhật"
          onClick={() => handleDismiss(latestVersion)}
        >
          <X size={16} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      <div className="update-notice-actions">
        {downloadUrl && (
          <a
            className="btn btn-primary btn-sm"
            href={downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Download size={14} strokeWidth={2} aria-hidden="true" />
            Tải bản mới
          </a>
        )}
        {installerUrl && releaseUrl && (
          <a
            className="update-notice-detail"
            href={releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Chi tiết
          </a>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm update-notice-later"
          onClick={() => handleDismiss(latestVersion)}
        >
          Để sau
        </button>
      </div>
    </aside>
  );
}

export default UpdateNotice;
