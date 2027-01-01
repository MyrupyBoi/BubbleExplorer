import React from 'react';
import {
  ArrowUpDown,
  Code2,
  CornerDownLeft,
  FolderPlus,
  Mouse,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react';
import { formatBindingForDisplay } from '../../shared/keybinds';
import type { FsItem, IdeConfig, KeybindAction, ViewMode } from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';
import { tooltipProps } from './Tooltip';

export interface ActionHudProps {
  keybinds: Record<KeybindAction, string[]>;
  viewMode: ViewMode;
  selectedItem: FsItem | null;
  currentPath: string;
  currentDisplayName: string;
  activeIde: IdeConfig | undefined;
  shiftEnterTarget: 'focused' | 'current';
  onOpenIde: () => void;
  onOpenFocused: () => void;
  onNewFolder: () => void;
  onGoBack: () => void;
  onOpenSettings: () => void;
}

function firstKey(bindings: string[] | undefined, fallback: string): string {
  if (!bindings || bindings.length === 0) return fallback;
  return formatBindingForDisplay(bindings[0]);
}

function firstNonWheelKey(bindings: string[] | undefined, fallback: string): string {
  const candidate = bindings?.find((b) => b !== 'WheelUp' && b !== 'WheelDown');
  return candidate ? formatBindingForDisplay(candidate) : fallback;
}

export const ActionHud: React.FC<ActionHudProps> = ({
  keybinds,
  viewMode,
  selectedItem,
  currentPath,
  currentDisplayName,
  activeIde,
  shiftEnterTarget,
  onOpenIde,
  onOpenFocused,
  onNewFolder,
  onGoBack,
  onOpenSettings,
}) => {
  const isFileFocused = selectedItem?.kind === 'file';
  const isRootThisPc = currentPath === THIS_PC_PATH;

  const openActionKey = isFileFocused
    ? firstKey(keybinds.openFile, 'Enter')
    : firstKey(keybinds.openFolder, 'Enter');

  const isOrbitView = viewMode === 'orbit';
  const navPrevKey = isOrbitView
    ? firstKey(keybinds.scrollPrev, 'Scroll ↑')
    : firstNonWheelKey(keybinds.scrollPrev, '↑');
  const navNextKey = isOrbitView
    ? firstKey(keybinds.scrollNext, 'Scroll ↓')
    : firstNonWheelKey(keybinds.scrollNext, '↓');

  const ideKey = firstKey(keybinds.openInIde, 'Shift + Enter');
  const newFolderKey = firstKey(keybinds.newFolder, 'Ctrl + Shift + N');
  const backKey = firstKey(keybinds.goBack, 'Backspace');
  const settingsKey = firstKey(keybinds.openSettings, 'Ctrl + ,');

  let ideTargetLabel = '';
  let canOpenIde = false;

  if (shiftEnterTarget === 'current') {
    if (!isRootThisPc) {
      ideTargetLabel = currentDisplayName;
      canOpenIde = true;
    }
  } else {
    if (selectedItem && (selectedItem.kind === 'folder' || selectedItem.kind === 'drive')) {
      ideTargetLabel = selectedItem.name;
      canOpenIde = true;
    } else if (!isRootThisPc) {
      ideTargetLabel = currentDisplayName;
      canOpenIde = true;
    }
  }

  const ideName = activeIde?.name ?? 'IDE';
  const openLabel = isFileFocused ? 'Open File' : 'Open Folder';
  const isParentFallback =
    shiftEnterTarget !== 'current' && isFileFocused && !isRootThisPc;

  return (
    <footer className="action-hud" aria-label="Active controls">
      <div
        className="hud-chip hud-chip-scroll"
        {...tooltipProps(
          isOrbitView ? 'Scroll orbit' : 'Navigate items',
          `${navPrevKey} / ${navNextKey}`,
          isOrbitView
            ? 'Rotate the orbital bubble ring using scroll wheel or arrow keys'
            : 'Move selection focus across rows or cards with arrow keys',
          'top'
        )}
      >
        {isOrbitView ? <Mouse size={13} /> : <ArrowUpDown size={13} />}
        <kbd>{navPrevKey}</kbd>
        <span className="hud-divider">/</span>
        <kbd>{navNextKey}</kbd>
        <span className="hud-label">{isOrbitView ? 'Scroll' : 'Navigate'}</span>
      </div>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onOpenFocused}
        disabled={!selectedItem}
        {...tooltipProps(
          openLabel,
          openActionKey,
          selectedItem
            ? isFileFocused
              ? `Launch "${selectedItem.name}" with its default application`
              : `Open "${selectedItem.name}"`
            : 'Focus an item to open it',
          'top'
        )}
      >
        <CornerDownLeft size={13} />
        <kbd>{openActionKey}</kbd>
        <span className="hud-label">{openLabel}</span>
      </button>

      <button
        type="button"
        className={`hud-chip hud-chip-ide is-interactive is-accent ${!canOpenIde ? 'is-muted' : ''}`}
        onClick={onOpenIde}
        disabled={!canOpenIde}
        {...tooltipProps(
          canOpenIde ? `Open in ${ideName}` : `Open in ${ideName} (unavailable)`,
          ideKey,
          canOpenIde
            ? isParentFallback
              ? `Launch ${ideName} at containing folder "${ideTargetLabel}"`
              : `Launch ${ideName} at "${ideTargetLabel}"`
            : 'Navigate into a drive or folder to open it in your IDE',
          'top'
        )}
      >
        <Code2 size={13} />
        <kbd>{ideKey}</kbd>
        <span className="hud-label">
          {canOpenIde ? (
            isParentFallback ? (
              <>
                Open folder in {ideName}
              </>
            ) : (
              <>
                Open <strong>{ideTargetLabel}</strong> in {ideName}
              </>
            )
          ) : (
            `Open in ${ideName}`
          )}
        </span>
      </button>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onNewFolder}
        disabled={isRootThisPc}
        {...tooltipProps(
          'New Folder',
          newFolderKey,
          isRootThisPc
            ? 'Open a drive or folder to create a new folder'
            : `Create a folder inside "${currentDisplayName}"`,
          'top'
        )}
      >
        <FolderPlus size={13} />
        <kbd>{newFolderKey}</kbd>
        <span className="hud-label">New Folder</span>
      </button>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onGoBack}
        disabled={isRootThisPc}
        {...tooltipProps(
          'Back',
          backKey,
          isRootThisPc ? 'Already at This PC' : 'Return to the parent folder',
          'top'
        )}
      >
        <Undo2 size={13} />
        <kbd>{backKey}</kbd>
        <span className="hud-label">Back</span>
      </button>

      <button
        type="button"
        className="hud-chip is-interactive"
        onClick={onOpenSettings}
        {...tooltipProps(
          'Settings',
          settingsKey,
          'Customize selected IDE, layout preferences, and keybinds',
          'top'
        )}
      >
        <SlidersHorizontal size={13} />
        <kbd>{settingsKey}</kbd>
        <span className="hud-label">Settings</span>
      </button>
    </footer>
  );
};
