import React from 'react';
import { Code2, CornerDownLeft, Mouse, Undo2, SlidersHorizontal } from 'lucide-react';
import { formatBindingForDisplay } from '../../shared/keybinds';
import type { FsItem, IdeConfig, KeybindAction } from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';

export interface ActionHudProps {
  keybinds: Record<KeybindAction, string[]>;
  selectedItem: FsItem | null;
  currentPath: string;
  currentDisplayName: string;
  activeIde: IdeConfig | undefined;
  shiftEnterTarget: 'focused' | 'current';
  onOpenIde: () => void;
  onOpenFocused: () => void;
  onGoBack: () => void;
  onOpenSettings: () => void;
}

function firstKey(bindings: string[] | undefined, fallback: string): string {
  if (!bindings || bindings.length === 0) return fallback;
  return formatBindingForDisplay(bindings[0]);
}

export const ActionHud: React.FC<ActionHudProps> = ({
  keybinds,
  selectedItem,
  currentPath,
  currentDisplayName,
  activeIde,
  shiftEnterTarget,
  onOpenIde,
  onOpenFocused,
  onGoBack,
  onOpenSettings,
}) => {
  const isFileFocused = selectedItem?.kind === 'file';
  const openActionKey = isFileFocused
    ? firstKey(keybinds.openFile, 'Enter')
    : firstKey(keybinds.openFolder, 'Enter');

  const scrollPrevKey = firstKey(keybinds.scrollPrev, 'Scroll ↑');
  const scrollNextKey = firstKey(keybinds.scrollNext, 'Scroll ↓');
  const ideKey = firstKey(keybinds.openInIde, 'Shift + Enter');
  const backKey = firstKey(keybinds.goBack, 'Backspace');
  const settingsKey = firstKey(keybinds.openSettings, 'Ctrl + ,');

  let ideTargetLabel = '';
  let canOpenIde = false;

  if (shiftEnterTarget === 'current') {
    if (currentPath !== THIS_PC_PATH) {
      ideTargetLabel = currentDisplayName;
      canOpenIde = true;
    }
  } else {
    if (selectedItem && (selectedItem.kind === 'folder' || selectedItem.kind === 'drive')) {
      ideTargetLabel = selectedItem.name;
      canOpenIde = true;
    } else if (currentPath !== THIS_PC_PATH) {
      ideTargetLabel = currentDisplayName;
      canOpenIde = true;
    }
  }

  const ideName = activeIde?.name ?? 'IDE';

  return (
    <footer className="action-hud" aria-label="Active controls">
      <div className="hud-chip">
        <Mouse size={13} />
        <kbd>{scrollPrevKey}</kbd>
        <span className="hud-divider">/</span>
        <kbd>{scrollNextKey}</kbd>
        <span className="hud-label">Scroll</span>
      </div>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onOpenFocused}
        disabled={!selectedItem}
      >
        <CornerDownLeft size={13} />
        <kbd>{openActionKey}</kbd>
        <span className="hud-label">
          {isFileFocused ? 'Open File' : 'Open Folder'}
        </span>
      </button>

      <button
        type="button"
        className={`hud-chip is-interactive is-accent ${!canOpenIde ? 'is-muted' : ''}`}
        onClick={onOpenIde}
        disabled={!canOpenIde}
        title={
          canOpenIde
            ? `Open "${ideTargetLabel}" in ${ideName}`
            : 'Navigate into a drive or folder to open it in your IDE'
        }
      >
        <Code2 size={13} />
        <kbd>{ideKey}</kbd>
        <span className="hud-label">
          {canOpenIde ? (
            <>
              Open <strong>{ideTargetLabel}</strong> in {ideName}
            </>
          ) : (
            `Open in ${ideName}`
          )}
        </span>
      </button>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onGoBack}
        disabled={currentPath === THIS_PC_PATH}
      >
        <Undo2 size={13} />
        <kbd>{backKey}</kbd>
        <span className="hud-label">Back</span>
      </button>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onOpenSettings}
      >
        <SlidersHorizontal size={13} />
        <kbd>{settingsKey}</kbd>
        <span className="hud-label">Settings</span>
      </button>
    </footer>
  );
};
