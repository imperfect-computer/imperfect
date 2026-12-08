// The seam (piece.md): the page learns it is in the desk app before its own script runs, and makes its own
// <webview partition="persist:imperfect"> where it would make a frame. Nothing else crosses.
require('electron').contextBridge.exposeInMainWorld('imperfectShell', { kind: 'electron' });
