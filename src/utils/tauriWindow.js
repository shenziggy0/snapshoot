import {
    LogicalPosition,
    LogicalSize,
    PhysicalPosition,
    PhysicalSize,
} from '@tauri-apps/api/dpi';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';

export { LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, currentMonitor, getCurrentWindow };

/**
 * Lazy proxy for the current Tauri v2 WebviewWindow so callers written for
 * v1's `appWindow` singleton keep working across all windows without invoking
 * Tauri IPC at module-load time.
 * @type {ReturnType<typeof getCurrentWindow>}
 */
export const appWindow = /** @type {any} */ (
    new Proxy(
        {},
        {
            get(_target, prop) {
                const win = getCurrentWindow();
                const value = win[prop];
                return typeof value === 'function' ? value.bind(win) : value;
            },
        }
    )
);
