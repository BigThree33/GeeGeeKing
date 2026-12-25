import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuAction {
  id: string;
  label: string;
  danger?: boolean;
  accent?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface PixelContextMenuProps {
  x: number;
  y: number;
  title?: string;
  actions: ContextMenuAction[];
  onClose: () => void;
}

export function PixelContextMenu({
  x,
  y,
  title,
  actions,
  onClose,
}: PixelContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.min(Math.max(pad, x), maxLeft),
      top: Math.min(Math.max(pad, y), maxTop),
    });
  }, [x, y, actions.length]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const handleWindowBlur = () => onClose();

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="pixel-context-menu"
      role="menu"
      aria-label={title ? `操作菜单：${title}` : "操作菜单"}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      {title && <div className="pixel-context-title">{title}</div>}
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          role="menuitem"
          className="pixel-context-item"
          data-danger={action.danger ? "true" : undefined}
          data-accent={action.accent ? "true" : undefined}
          disabled={action.disabled}
          onClick={() => {
            onClose();
            action.onSelect();
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
