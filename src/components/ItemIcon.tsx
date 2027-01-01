import React, { useEffect, useState } from 'react';
import {
  Cloud,
  CircleCheck,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  HardDrive,
  Link2,
  Lock,
  Pin,
  type LucideIcon,
} from 'lucide-react';
import type { CloudStatus, FsItem } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { isWindowsApp } from '../utils/platform';
import {
  getFileIconCategory,
  getNormalizedExt,
  type FileIconCategory,
} from '../utils/sortAndFilter';

const CATEGORY_ICONS: Record<FileIconCategory, LucideIcon> = {
  drive: HardDrive,
  folder: Folder,
  json: FileJson,
  code: FileCode2,
  image: FileImage,
  archive: FileArchive,
  text: FileText,
  file: File,
};

/** These files have an icon of their own. All others share the one of their type. */
const OWN_ICON = new Set(['exe', 'lnk', 'url', 'ico', 'cur', 'scr', 'msc', 'appref-ms']);
const MAX_ICONS = 500;
const icons = new Map<string, Promise<string | null>>();

function loadIcon(item: FsItem): Promise<string | null> {
  const ext = getNormalizedExt(item.extension);
  const hasOwnIcon = OWN_ICON.has(ext);
  // Reading the icon out of an online-only file would download it.
  if (hasOwnIcon && item.cloudStatus === 'online') return Promise.resolve(null);
  const key = hasOwnIcon ? `${item.path}|${item.modifiedMs ?? 0}` : ext;
  let icon = icons.get(key);
  if (!icon) {
    icon = bubbleApi.getFileIcon(item.path).catch(() => null);
    icons.set(key, icon);
    const [oldest] = icons.keys();
    if (icons.size > MAX_ICONS) icons.delete(oldest);
  }
  return icon;
}

export interface ItemIconProps {
  item: FsItem;
  size: number;
  strokeWidth?: number;
}

/** The icon Windows shows for a file. Folders, drives and other systems get the app's own icons. */
export const ItemIcon: React.FC<ItemIconProps> = ({ item, size, strokeWidth = 1.8 }) => {
  const [icon, setIcon] = useState<{ path: string; url: string | null } | null>(null);
  const wantsIcon = isWindowsApp && item.kind === 'file';

  useEffect(() => {
    if (!wantsIcon) return;
    let isCurrent = true;
    void loadIcon(item).then((url) => {
      if (isCurrent) setIcon({ path: item.path, url });
    });
    return () => {
      isCurrent = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsIcon, item.path, item.modifiedMs]);

  if (wantsIcon && icon?.url && icon.path === item.path) {
    return <img src={icon.url} width={size} height={size} alt="" draggable={false} />;
  }
  const Icon = CATEGORY_ICONS[getFileIconCategory(item)];
  return <Icon size={size} strokeWidth={strokeWidth} />;
};

const CLOUD_LABELS: Record<CloudStatus, string> = {
  online: 'Only online. Opening it downloads it.',
  local: 'Also on this device',
  pinned: 'Always kept on this device',
};

const CLOUD_ICONS: Record<CloudStatus, LucideIcon> = {
  online: Cloud,
  local: CircleCheck,
  pinned: Pin,
};

const Flag: React.FC<{ icon: LucideIcon; label: string }> = ({ icon: Icon, label }) => (
  <span className="details-item-flag" role="img" aria-label={label} data-tooltip={label}>
    <Icon size={12} />
  </span>
);

/** Small marks for links, read-only files and the OneDrive status. */
export const ItemFlags: React.FC<{ item: FsItem }> = ({ item }) => (
  <>
    {item.isSymlink && <Flag icon={Link2} label="Symbolic link" />}
    {item.isReadOnly && <Flag icon={Lock} label="Read-only" />}
    {item.cloudStatus && (
      <Flag icon={CLOUD_ICONS[item.cloudStatus]} label={CLOUD_LABELS[item.cloudStatus]} />
    )}
  </>
);
