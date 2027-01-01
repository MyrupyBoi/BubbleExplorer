import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

export interface TooltipAttributes {
  'data-tooltip': string;
  'data-tooltip-shortcut'?: string;
  'data-tooltip-detail'?: string;
  'data-tooltip-placement'?: TooltipPlacement;
  'aria-label'?: string;
}

/**
 * Builds delegated tooltip data attributes (and aria-label) without native `title`,
 * so browser tooltips never stack on top of BubbleExplorer's obsidian-purple tooltip.
 */
export function tooltipProps(
  label: string,
  shortcut?: string,
  detail?: string,
  placement?: TooltipPlacement
): TooltipAttributes {
  const attrs: TooltipAttributes = {
    'data-tooltip': label,
    'aria-label': shortcut ? `${label} (${shortcut})` : label,
  };
  if (shortcut) {
    attrs['data-tooltip-shortcut'] = shortcut;
  }
  if (detail) {
    attrs['data-tooltip-detail'] = detail;
  }
  if (placement) {
    attrs['data-tooltip-placement'] = placement;
  }
  return attrs;
}

interface ActiveTooltipState {
  anchor: HTMLElement;
  label: string;
  shortcut?: string;
  detail?: string;
  placement: TooltipPlacement;
}

interface TooltipCoords {
  top: number;
  left: number;
  resolvedPlacement: TooltipPlacement;
  measured: boolean;
}

const HOVER_DELAY_MS = 180;
const FOCUS_DELAY_MS = 80;
const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 8;

function parsePlacement(raw: string | null): TooltipPlacement {
  if (raw === 'top' || raw === 'bottom' || raw === 'left' || raw === 'right') {
    return raw;
  }
  return 'top';
}

function readTooltipFromElement(el: HTMLElement): ActiveTooltipState | null {
  const label = el.getAttribute('data-tooltip')?.trim();
  if (!label) return null;
  const shortcut = el.getAttribute('data-tooltip-shortcut')?.trim() || undefined;
  const detail = el.getAttribute('data-tooltip-detail')?.trim() || undefined;
  const placement = parsePlacement(el.getAttribute('data-tooltip-placement'));
  return { anchor: el, label, shortcut, detail, placement };
}

function isFocusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

function computeTooltipPosition(
  anchorRect: DOMRect,
  tipRect: DOMRect,
  preferred: TooltipPlacement
): { top: number; left: number; resolvedPlacement: TooltipPlacement } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let placement: TooltipPlacement = preferred;

  const spaceTop = anchorRect.top - VIEWPORT_MARGIN - ANCHOR_GAP;
  const spaceBottom = vh - anchorRect.bottom - VIEWPORT_MARGIN - ANCHOR_GAP;
  const spaceLeft = anchorRect.left - VIEWPORT_MARGIN - ANCHOR_GAP;
  const spaceRight = vw - anchorRect.right - VIEWPORT_MARGIN - ANCHOR_GAP;

  if (placement === 'top' && spaceTop < tipRect.height && spaceBottom > spaceTop) {
    placement = 'bottom';
  } else if (placement === 'bottom' && spaceBottom < tipRect.height && spaceTop > spaceBottom) {
    placement = 'top';
  } else if (placement === 'left' && spaceLeft < tipRect.width && spaceRight > spaceLeft) {
    placement = 'right';
  } else if (placement === 'right' && spaceRight < tipRect.width && spaceLeft > spaceRight) {
    placement = 'left';
  }

  let top = 0;
  let left = 0;

  if (placement === 'top') {
    top = anchorRect.top - ANCHOR_GAP - tipRect.height;
    left = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
  } else if (placement === 'bottom') {
    top = anchorRect.bottom + ANCHOR_GAP;
    left = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
  } else if (placement === 'left') {
    top = anchorRect.top + anchorRect.height / 2 - tipRect.height / 2;
    left = anchorRect.left - ANCHOR_GAP - tipRect.width;
  } else {
    top = anchorRect.top + anchorRect.height / 2 - tipRect.height / 2;
    left = anchorRect.right + ANCHOR_GAP;
  }

  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - tipRect.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - tipRect.height - VIEWPORT_MARGIN);

  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop),
    resolvedPlacement: placement,
  };
}

export interface TooltipProviderProps {
  children?: React.ReactNode;
}

/**
 * Global delegated tooltip layer. Mount once inside `App.tsx` (either wrapping
 * children or as a self-closing sibling). Automatically attaches to any element
 * carrying `data-tooltip` and optional shortcut/detail/placement attributes.
 */
export const TooltipProvider: React.FC<TooltipProviderProps> = ({ children }) => {
  const [active, setActive] = useState<ActiveTooltipState | null>(null);
  const [coords, setCoords] = useState<TooltipCoords>({
    top: 0,
    left: 0,
    resolvedPlacement: 'top',
    measured: false,
  });

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const pendingAnchorRef = useRef<HTMLElement | null>(null);
  const tooltipId = useId();

  useEffect(() => {
    activeAnchorRef.current = active?.anchor ?? null;
  }, [active]);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingAnchorRef.current = null;
    };

    const hideTooltip = () => {
      clearTimer();
      activeAnchorRef.current = null;
      setActive((prev) => (prev === null ? prev : null));
    };

    const scheduleShow = (anchor: HTMLElement, delayMs: number) => {
      const next = readTooltipFromElement(anchor);
      if (!next) {
        hideTooltip();
        return;
      }
      if (activeAnchorRef.current === anchor) {
        // Keep metadata fresh in case label/shortcut changed dynamically.
        setActive(next);
        return;
      }
      if (pendingAnchorRef.current === anchor) {
        return;
      }
      clearTimer();
      pendingAnchorRef.current = anchor;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        pendingAnchorRef.current = null;
        if (!anchor.isConnected) return;
        const fresh = readTooltipFromElement(anchor);
        if (!fresh) return;
        setCoords((prev) => ({ ...prev, measured: false }));
        setActive(fresh);
      }, delayMs);
    };

    const handlePointerOver = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLElement>('[data-tooltip]');
      if (!anchor) return;
      scheduleShow(anchor, HOVER_DELAY_MS);
    };

    const handlePointerOut = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLElement>('[data-tooltip]');
      if (!anchor) return;
      const related = e.relatedTarget;
      if (related instanceof Node && anchor.contains(related)) {
        return;
      }
      if (pendingAnchorRef.current === anchor || activeAnchorRef.current === anchor) {
        hideTooltip();
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLElement>('[data-tooltip]');
      if (!anchor || !isFocusVisible(anchor)) return;
      scheduleShow(anchor, FOCUS_DELAY_MS);
    };

    const handleFocusOut = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLElement>('[data-tooltip]');
      if (!anchor) return;
      const related = e.relatedTarget;
      if (related instanceof Node && anchor.contains(related)) {
        return;
      }
      if (pendingAnchorRef.current === anchor || activeAnchorRef.current === anchor) {
        hideTooltip();
      }
    };

    const handlePointerDown = () => {
      hideTooltip();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        hideTooltip();
      }
    };

    const handleScroll = () => {
      hideTooltip();
    };

    document.addEventListener('pointerover', handlePointerOver, true);
    document.addEventListener('pointerout', handlePointerOut, true);
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);

    return () => {
      clearTimer();
      document.removeEventListener('pointerover', handlePointerOver, true);
      document.removeEventListener('pointerout', handlePointerOut, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tooltipRef.current) return;
    if (!active.anchor.isConnected) {
      setActive(null);
      return;
    }
    const anchorRect = active.anchor.getBoundingClientRect();
    const tipRect = tooltipRef.current.getBoundingClientRect();
    const positioned = computeTooltipPosition(anchorRect, tipRect, active.placement);
    setCoords({ ...positioned, measured: true });
  }, [active]);

  const portal =
    active && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            className={`bubble-tooltip is-placement-${coords.resolvedPlacement}${
              coords.measured ? ' is-visible' : ''
            }`}
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              pointerEvents: 'none',
              zIndex: 950,
              visibility: coords.measured ? 'visible' : 'hidden',
            }}
          >
            <div className="bubble-tooltip-header">
              <span className="bubble-tooltip-label">{active.label}</span>
              {active.shortcut && (
                <kbd className="bubble-tooltip-shortcut">{active.shortcut}</kbd>
              )}
            </div>
            {active.detail && <div className="bubble-tooltip-detail">{active.detail}</div>}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {children}
      {portal}
    </>
  );
};

export interface TooltipProps {
  label: string;
  shortcut?: string;
  detail?: string;
  placement?: TooltipPlacement;
  children: React.ReactElement<Record<string, unknown>>;
}

/**
 * Convenience wrapper that attaches delegated tooltip attributes directly onto its
 * single child element without introducing an extra DOM wrapper node.
 */
export const Tooltip: React.FC<TooltipProps> = ({
  label,
  shortcut,
  detail,
  placement,
  children,
}) => {
  if (!React.isValidElement(children)) {
    return (
      <span {...tooltipProps(label, shortcut, detail, placement)}>{children}</span>
    );
  }
  const existingAriaLabel =
    typeof children.props['aria-label'] === 'string'
      ? children.props['aria-label']
      : undefined;
  const attrs = tooltipProps(label, shortcut, detail, placement);
  return React.cloneElement(children, {
    ...attrs,
    'aria-label': existingAriaLabel ?? attrs['aria-label'],
  });
};
