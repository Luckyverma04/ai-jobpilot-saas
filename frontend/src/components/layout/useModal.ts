import { useLayoutEffect, useRef } from 'react';
export function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const before = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    dialog.querySelector<HTMLElement>('input,button')?.focus();
    dialog.querySelector('[aria-current=page]')?.scrollIntoView?.({ block: 'nearest' });
    return () => {
      dialog.close?.();
      document.body.style.overflow = overflow;
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}
