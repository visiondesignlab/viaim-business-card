import { createIcon, Copy, Download, Expand, ExternalLink, Link, Plus, Redo2, RotateCcw, RotateCw, ScanQr, Undo2, Upload } from 'kubai-icons/line';

const icons = { Copy, Download, Expand, ExternalLink, Link, Plus, Redo2, RotateCcw, RotateCw, ScanQr, Undo2, Upload };

export function mountLineIcons(container) {
  for (const slot of container.querySelectorAll('[data-line-icon]')) {
    const icon = icons[slot.dataset.lineIcon];
    if (!icon) continue;
    const svg = createIcon(icon, { size: 16, strokeWidth: 2, trigger: 'parent' });
    svg.classList.add('action-icon');
    svg.setAttribute('aria-hidden', 'true');
    slot.replaceWith(svg);
  }
}
