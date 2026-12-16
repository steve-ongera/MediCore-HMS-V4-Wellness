// src/components/Modal.jsx
import { useState, useRef, useEffect } from "react";

const BASE_Z = 1000;      // normal modal
const NESTED_Z = 1100;    // modal opened on top of another modal

// Below this viewport width the modal is effectively full-screen, so dragging is disabled.
const DRAG_MIN_VIEWPORT = 641;
// How much of the modal must stay visible inside the viewport while dragging.
const DRAG_VISIBLE_MARGIN = 48;

export default function Modal({
  show,
  onClose,
  title,
  description,
  children,
  footer,
  size = "",
  nested = false,          // render as a stacked modal
  zIndex,                  // optional explicit override
  draggable = true,        // drag the modal by its header
}) {
  const [isResizing, setIsResizing] = useState(false);
  const [modalWidth, setModalWidth] = useState(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const modalRef = useRef(null);
  const startX = useRef(0);
  const startWidth = useRef(0);

  // Drag bookkeeping (refs so pointermove always sees fresh values)
  const dragStart = useRef({ px: 0, py: 0, x: 0, y: 0 });
  const dragBounds = useRef({ minX: 0, maxX: 0, minY: 0, maxY: 0 });

  useEffect(() => {
    if (!show) {
      setModalWidth(null);
      setPos({ x: 0, y: 0 });
      setIsDragging(false);
    }
  }, [show]);

  const handleResizeMove = (e) => {
    if (!isResizing) return;
    const delta = e.clientX - startX.current;
    const newWidth = Math.max(
      400,
      Math.min(window.innerWidth - 40, startWidth.current + delta)
    );
    setModalWidth(newWidth);
  };

  const handleResizeEnd = () => {
    setIsResizing(false);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  useEffect(() => {
    if (!isResizing) return;
    window.addEventListener("mousemove", handleResizeMove);
    window.addEventListener("mouseup", handleResizeEnd);
    return () => {
      window.removeEventListener("mousemove", handleResizeMove);
      window.removeEventListener("mouseup", handleResizeEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isResizing]);

  // Esc: only close if the event is targeted inside this dialog's subtree.
  // A nested modal's capture-phase handler + stopPropagation wins first,
  // and this guard is a second safety net.
  useEffect(() => {
    if (!show) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      const root = modalRef.current;
      if (root && e.target instanceof Node && root.contains(e.target)) {
        onClose?.();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [show, onClose]);

  // ---------- Dragging ----------

  const canDrag = draggable && typeof window !== "undefined" && window.innerWidth >= DRAG_MIN_VIEWPORT;

  const handleDragStart = (e) => {
    if (!canDrag) return;
    // Only the primary mouse button / touch / pen
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Don't start a drag from the header buttons (resize / close)
    if (e.target.closest("button")) return;

    const el = modalRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    // Untransformed position of the modal = current rect minus current offset
    const baseLeft = rect.left - pos.x;
    const baseTop = rect.top - pos.y;

    dragBounds.current = {
      minX: DRAG_VISIBLE_MARGIN - rect.width - baseLeft,
      maxX: window.innerWidth - DRAG_VISIBLE_MARGIN - baseLeft,
      minY: -baseTop,                                           // header never above the screen
      maxY: window.innerHeight - DRAG_VISIBLE_MARGIN - baseTop, // keep header reachable at the bottom
    };
    dragStart.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y };

    e.currentTarget.setPointerCapture?.(e.pointerId);
    document.body.style.userSelect = "none";
    setIsDragging(true);
  };

  const handleDragMove = (e) => {
    if (!isDragging) return;
    const { px, py, x, y } = dragStart.current;
    const { minX, maxX, minY, maxY } = dragBounds.current;
    const nextX = Math.min(maxX, Math.max(minX, x + (e.clientX - px)));
    const nextY = Math.min(maxY, Math.max(minY, y + (e.clientY - py)));
    setPos({ x: nextX, y: nextY });
  };

  const handleDragEnd = (e) => {
    if (!isDragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    document.body.style.userSelect = "";
    setIsDragging(false);
  };

  // Safety: never leave the page unselectable if the modal unmounts mid-drag
  useEffect(() => {
    return () => {
      document.body.style.userSelect = "";
    };
  }, []);

  if (!show) return null;

  const getSizeClass = () => {
    if (!size) return "";
    return size.startsWith("modal-") ? size : `modal-${size}`;
  };

  const handleResizeStart = (e) => {
    e.preventDefault();
    setIsResizing(true);
    startX.current = e.clientX;
    startWidth.current = modalRef.current?.offsetWidth || 0;
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
  };

  const modalStyle = modalWidth
    ? { width: `${modalWidth}px`, maxWidth: "100%" }
    : {};

  const styles = {
    overlay: {
      position: "fixed",
      inset: 0,
      // Nested modal: lighter, cooler scrim so the parent dialog remains
      // legible behind it — reads as "one level deeper", not a full reset.
      backgroundColor: nested
        ? "rgba(15, 23, 42, 0.35)"
        : "rgba(0, 0, 0, 0.5)",
      backdropFilter: nested ? "blur(2px)" : "none",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      zIndex: zIndex ?? (nested ? NESTED_Z : BASE_Z),
      padding: nested
        ? "clamp(16px, 5vw, 40px)"
        : "clamp(12px, 4vw, 20px)",
      boxSizing: "border-box",
    },
    modal: {
      backgroundColor: "#fff",
      borderRadius: nested ? "10px" : "8px",
      boxShadow: nested
        ? "0 20px 60px rgba(15, 23, 42, 0.35), 0 0 0 1px rgba(15, 23, 42, 0.06)"
        : "0 10px 40px rgba(0, 0, 0, 0.2)",
      maxWidth: "100%",
      maxHeight: nested ? "85vh" : "90vh",
      display: "flex",
      flexDirection: "column",
      // Nested dialog is deliberately a bit narrower — signals "child form"
      minWidth: nested ? "min(480px, 100%)" : "min(520px, 100%)",
      boxSizing: "border-box",
      width: modalWidth ? undefined : "auto",
      transition: isResizing ? "none" : "width 0.2s ease",
      // Drag offset (only applied once the modal has actually been moved)
      transform: pos.x || pos.y ? `translate(${pos.x}px, ${pos.y}px)` : undefined,
      willChange: isDragging ? "transform" : undefined,
    },
    header: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "flex-start",
      padding: "clamp(12px, 3.5vw, 20px) clamp(14px, 4vw, 24px)",
      borderBottom: "1px solid #e5e7eb",
      gap: "16px",
    },
    headerLeft: { flex: 1, minWidth: 0 },
    title: {
      margin: 0,
      fontSize: nested ? "17px" : "18px",
      fontWeight: 600,
      color: "#111827",
      overflowWrap: "anywhere",
    },
    description: {
      margin: "4px 0 0 0",
      fontSize: "14px",
      color: "#6b7280",
    },
    headerActions: {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      flexShrink: 0,
    },
    iconBtn: {
      background: "none",
      border: "none",
      color: "#9ca3af",
      padding: "4px 6px",
      fontSize: "16px",
      borderRadius: "4px",
      display: "flex",
      alignItems: "center",
      transition: "color 0.15s ease, background 0.15s ease",
    },
    body: {
      padding: "clamp(14px, 4vw, 24px)",
      overflowY: "auto",
      overflowX: "auto",
      flex: 1,
      minHeight: 0,
    },
    footer: {
      padding: "clamp(12px, 3.5vw, 16px) clamp(14px, 4vw, 24px)",
      borderTop: "1px solid #e5e7eb",
      display: "flex",
      justifyContent: "flex-end",
      flexWrap: "wrap",
      gap: "8px",
    },
  };

  const sizeStyles = {
    "modal-sm": { maxWidth: "min(400px, 100%)" },
    "modal-lg": { maxWidth: "min(800px, 100%)" },
    "modal-xl": { maxWidth: "min(1140px, 100%)" },
    "modal-full": { maxWidth: "100%" },
  };
  const sizeStyle = sizeStyles[getSizeClass()] || {};

  const dragClasses = [
    "modal-draggable",
    canDrag ? "is-draggable" : "",
    isDragging ? "is-dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      style={styles.overlay}
      role="presentation"
      // Backdrop-only close. Only fires when the mousedown STARTED on the
      // overlay itself (not a child, not a nested dialog, not the panel).
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={modalRef}
        className={dragClasses}
        style={{ ...styles.modal, ...sizeStyle, ...modalStyle }}
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div
          className="modal-drag-handle"
          style={styles.header}
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          onDoubleClick={(e) => {
            // Double-click the header (not its buttons) to snap back to center
            if (!e.target.closest("button")) setPos({ x: 0, y: 0 });
          }}
        >
          <div style={styles.headerLeft}>
            <h5 style={styles.title}>{title}</h5>
            {description && <p style={styles.description}>{description}</p>}
          </div>
          <div style={styles.headerActions}>
            <button
              type="button"
              style={{ ...styles.iconBtn, cursor: "ew-resize" }}
              onMouseDown={handleResizeStart}
              title="Drag to resize"
              aria-label="Resize modal"
              onMouseEnter={(e) => (e.currentTarget.style.color = "#111827")}
              onMouseLeave={(e) => (e.currentTarget.style.color = "#9ca3af")}
            >
              <i className="bi bi-arrows-angle-expand" />
            </button>
            <button
              type="button"
              style={{ ...styles.iconBtn, cursor: "pointer" }}
              onClick={onClose}
              aria-label="Close"
              onMouseEnter={(e) => (e.currentTarget.style.color = "#111827")}
              onMouseLeave={(e) => (e.currentTarget.style.color = "#9ca3af")}
            >
              <i className="bi bi-x-lg" />
            </button>
          </div>
        </div>
        <div style={styles.body}>{children}</div>
        {footer && <div style={styles.footer}>{footer}</div>}
      </div>
    </div>
  );
}