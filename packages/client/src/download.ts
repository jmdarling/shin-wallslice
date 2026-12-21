export async function downloadFile(
  path: string,
  filename: string,
  png = false,
) {
  const response = await fetch(path);
  if (!response.ok) {
    let message = 'Download failed. Please retry.';
    try {
      message = ((await response.json()) as { message: string }).message;
    } catch {
      /* retain fallback */
    }
    throw new Error(message);
  }
  if (png && response.headers.get('content-type') !== 'image/png')
    throw new Error('Expected a PNG. Rescan saved wallpapers.');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
