// Mic permission page — requests getUserMedia, then notifies the extension and closes
const btn = document.getElementById('btn') as HTMLButtonElement;
const msg = document.getElementById('msg') as HTMLParagraphElement;

btn.addEventListener('click', async () => {
  btn.disabled = true;
  btn.textContent = 'Requesting...';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Stop immediately — we only needed the permission grant
    stream.getTracks().forEach(t => t.stop());
    msg.textContent = '✓ Microphone access granted! You can close this tab.';
    msg.style.color = '#34d399';
    // Notify the extension that permission was granted
    chrome.runtime.sendMessage({ type: 'MIC_PERMISSION_GRANTED' }).catch(() => {});
    // Auto-close after 1.5s
    setTimeout(() => window.close(), 1500);
  } catch (err: unknown) {
    const error = err as { name?: string; message?: string };
    btn.disabled = false;
    btn.textContent = 'Try Again';
    if (error.name === 'NotAllowedError') {
      msg.innerHTML = '❌ Blocked. Click the <strong>🔒 lock icon</strong> in the address bar above → Site settings → Microphone → Allow.';
    } else {
      msg.textContent = `Error: ${error.message ?? String(err)}`;
    }
    msg.style.color = '#f87171';
  }
});
