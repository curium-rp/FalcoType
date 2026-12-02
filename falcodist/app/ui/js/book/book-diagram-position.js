// Keep the preferred top edge without letting the keyboard leave the canvas.
// Size fitting is temporary layout state; it never rewrites saved preferences.
export function positionBookDiagram(host, percent, { message = false, anchor = null } = {}) {
    const height = host.parentElement?.clientHeight || 0;
    host.style.bottom = "auto";
    host.style.maxHeight = `${height}px`;
    for (const node of host.querySelectorAll("svg, .book-emulator-text")) node.style.maxHeight = `${height}px`;
    const anchorHeight = anchor?.offsetHeight || host.offsetHeight;
    const anchorOffset = anchor ? anchor.offsetTop : 0;
    const desired = height * percent / 100 - (message ? host.offsetHeight : 0);
    const boardTop = Math.max(0, Math.min(desired, height - anchorHeight));
    host.style.top = `${Math.max(0, boardTop - anchorOffset)}px`;
    host.style.transform = "";
}
