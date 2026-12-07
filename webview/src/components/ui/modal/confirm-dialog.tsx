import { createPortal } from 'react-dom';
import { useRef } from 'react';
import { useEscapeKey } from '../../../hooks/use-escape-key';
import { useFocusTrap } from '../../../hooks/use-focus-trap';
import { useConfirmStore } from '../../../stores/confirm-store';
import { Button } from '../button';
import './modal-dialog.scss';

export function Modal() {
  const options = useConfirmStore((s) => s.options);
  const respond = useConfirmStore((s) => s.respond);
  const panelRef = useRef<HTMLDivElement>(null);

  useEscapeKey(() => respond(false), options !== null);
  // The trap is keyed on `options` rather than on the panel, because this component mounts empty and
  // the panel arrives with the first confirm — an effect that ran once at mount would have found no node.
  useFocusTrap(panelRef, options !== null);

  if (!options) return null;

  return createPortal(
    <div className="modal-overlay" onClick={() => respond(false)}>
      <div
        className="modal-dialog"
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{options.title}</div>
        {options.message != null && (
          <div className="modal-message">{options.message}</div>
        )}
        <div className="modal-actions">
          <Button
            variant="ghost"
            id="modal-cancel"
            onClick={() => respond(false)}>
            {options.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={options.confirmVariant ?? 'primary'}
            id="modal-confirm"
            autoFocus
            onClick={() => respond(true)}>
            {options.confirmLabel ?? 'Confirm'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
