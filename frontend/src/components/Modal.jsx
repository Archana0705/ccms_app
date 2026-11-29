// Accessible modal: role="dialog", Escape closes, focus moves in on open, Tab stays inside, focus restored on close.
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export default function Modal({ title, onClose, children, footer, busy = false }) {
  const ref = useRef(null);

  useEffect(() => {
    const previous = document.activeElement;
    const box = ref.current;
    const focusables = () => box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    const first = box.querySelector('input, select, textarea') || focusables()[0];
    first?.focus();

    function onKey(e) {
      if (e.key === 'Escape' && !busy) onClose();
      if (e.key === 'Tab') {
        const els = [...focusables()].filter((el) => !el.disabled);
        if (!els.length) return;
        const [a, b] = [els[0], els[els.length - 1]];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
        else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [onClose, busy]);

  return (
    <div className="modal-backdrop-ccms" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal-box" role="dialog" aria-modal="true" aria-labelledby="modal-title" ref={ref}>
        <div className="modal-head">
          <h2 id="modal-title" className="h6 mb-0">{title}</h2>
          <button type="button" className="btn-icon" onClick={onClose} disabled={busy} aria-label="Close dialog"><X size={16} /></button>
        </div>
        <div className="modal-body-ccms">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
