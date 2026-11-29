/** 弹窗初始焦点落在容器上，避免首个按钮自动出现蓝框；后续 Tab 仍使用正常焦点提示。 */
export function openDialog(dialog: HTMLDialogElement | null | undefined): void {
  if (!dialog || dialog.open) return;
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus({ preventScroll: true });
}
