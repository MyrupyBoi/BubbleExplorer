import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Wrench } from 'lucide-react';
import type { FileManagerStatus } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { tooltipProps } from './Tooltip';

/** Settings that change how Windows itself behaves. The state is always read back from Windows. */
export const WindowsSettings: React.FC = () => {
  const [status, setStatus] = useState<FileManagerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await bubbleApi.getFileManagerStatus();
      setStatus(next);
      if (next.error) setError(next.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the Windows setting.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const apply = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = await bubbleApi.setFileManagerEnabled(enabled);
      if (!result.ok) setError(result.error ?? 'Windows did not accept the change.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Windows did not accept the change.');
    }
    await refresh();
    setBusy(false);
  };

  const supported = status?.supported ?? false;
  const isOn = status !== null && status.state !== 'off';

  return (
    <section className="settings-section">
      <div className="section-head">
        <div>
          <h3>Default file manager</h3>
          <p>Choose which program opens your folders.</p>
        </div>
      </div>

      <div className="settings-group">
        <label className="setting-row is-toggle">
          <div>
            <div className="setting-title">Open folders in BubbleExplorer</div>
            <div className="setting-desc">
              {status && !supported
                ? 'Available in the installed Windows app.'
                : 'Applies to folders, drives and Win+E, for your account only. Turning it off, or uninstalling, restores your previous settings.'}
            </div>
          </div>
          <input
            type="checkbox"
            checked={isOn}
            disabled={!supported || busy}
            onChange={(e) => void apply(e.target.checked)}
            {...tooltipProps('Default file manager', undefined, 'Open folders, drives and Win+E in BubbleExplorer', 'left')}
          />
        </label>
      </div>

      {status?.state === 'needsRepair' && (
        <div className="conflict-banner" role="status">
          <AlertTriangle size={16} />
          <span>
            Windows is set to open folders in BubbleExplorer, but at an old location. Folders may not
            open until this is repaired.
          </span>
          <button
            type="button"
            className="ghost-btn"
            disabled={busy}
            onClick={() => void apply(true)}
            {...tooltipProps('Repair', undefined, 'Point Windows at this copy of BubbleExplorer', 'left')}
          >
            <Wrench size={14} />
            <span>Repair</span>
          </button>
        </div>
      )}

      {error && (
        <div className="dialog-error-banner" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      <div className="settings-note">
        <strong>What stays with Windows</strong>
        <ul>
          <li>The desktop, taskbar and Start menu</li>
          <li>Open and Save windows inside other programs</li>
          <li>Control Panel and other virtual folders</li>
          <li>“Show in folder” in some programs, which may open the folder without selecting the file</li>
        </ul>
      </div>
    </section>
  );
};
