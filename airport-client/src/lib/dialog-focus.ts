/** A dialog's initial focus lands on the container, so the first button does not come up ringed.
 * Tabbing on from there shows the usual focus indicator. */
export function openDialog(dialog: HTMLDialogElement | null | undefined): void {
  if (!dialog || dialog.open) return;
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus({ preventScroll: true });
}
