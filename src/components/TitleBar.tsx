import React from 'react';
import {
  ChevronRight,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { BreadcrumbItem } from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';

export interface TitleBarProps {
  breadcrumbs: BreadcrumbItem[];
  filterQuery: string;
  onFilterChange: (q: string) => void;
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  foldersOnly: boolean;
  onToggleFoldersOnly: () => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  onNavigateBreadcrumb: (path: string) => void;
  onOpenSettings: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  breadcrumbs,
  filterQuery,
  onFilterChange,
  filterInputRef,
  foldersOnly,
  onToggleFoldersOnly,
  showHidden,
  onToggleHidden,
  onNavigateBreadcrumb,
  onOpenSettings,
}) => {
  return (
    <header className="titlebar">
      <div className="titlebar-brand no-drag" onClick={() => onNavigateBreadcrumb(THIS_PC_PATH)}>
        <span className="brand-orb" aria-hidden="true" />
        <span className="brand-name">BubbleExplorer</span>
      </div>

      <nav className="breadcrumb-strip no-drag" aria-label="Current location">
        {breadcrumbs.map((crumb, idx) => {
          const isLast = idx === breadcrumbs.length - 1;
          return (
            <React.Fragment key={crumb.path}>
              {idx > 0 && <ChevronRight size={13} className="crumb-sep" />}
              <button
                type="button"
                className={`crumb-btn ${isLast ? 'is-current' : ''}`}
                onClick={() => !isLast && onNavigateBreadcrumb(crumb.path)}
                title={crumb.path === THIS_PC_PATH ? 'This PC' : crumb.path}
              >
                {idx === 0 && <HardDrive size={12} />}
                <span>{crumb.label}</span>
              </button>
            </React.Fragment>
          );
        })}
      </nav>

      <div className="titlebar-actions no-drag">
        <label className={`filter-pill ${filterQuery ? 'has-value' : ''}`}>
          <Search size={13} />
          <input
            ref={filterInputRef}
            type="text"
            value={filterQuery}
            placeholder="Filter (/)"
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onFilterChange('');
                e.currentTarget.blur();
              } else if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            aria-label="Filter items in current folder"
          />
          {filterQuery && (
            <button
              type="button"
              className="filter-clear"
              onClick={() => onFilterChange('')}
              aria-label="Clear filter"
            >
              <X size={12} />
            </button>
          )}
        </label>

        <button
          type="button"
          className={`toolbar-toggle ${foldersOnly ? 'is-active' : ''}`}
          onClick={onToggleFoldersOnly}
          title={foldersOnly ? 'Showing folders only (click to show files)' : 'Showing folders and files'}
        >
          <FolderOpen size={14} />
          <span>{foldersOnly ? 'Folders' : 'All'}</span>
        </button>

        <button
          type="button"
          className={`icon-btn ${showHidden ? 'is-active' : ''}`}
          onClick={onToggleHidden}
          title={showHidden ? 'Hidden items visible' : 'Hidden items hidden'}
          aria-label="Toggle hidden items"
        >
          {showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onOpenSettings}
          title="Settings (Ctrl+,)"
          aria-label="Open settings"
        >
          <Settings size={15} />
        </button>
      </div>
    </header>
  );
};
