// Model: web.FileTree rule-076 / web.SideFile — "Download" hits ReadFile via a
// same-origin <a download>; no Tab is opened and the drawer stays put.
// download=1: any size, not only what the viewer can show.
export function downloadUrl(projectId: string, filePath: string): string {
  return `/api/fs/file?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(filePath)}&download=1`;
}

export function triggerDownload(projectId: string, filePath: string) {
  const a = document.createElement('a');
  a.href = downloadUrl(projectId, filePath);
  a.download = filePath.split('/').pop() || 'download';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
