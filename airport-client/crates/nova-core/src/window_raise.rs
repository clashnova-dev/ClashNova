//! Puts one of this process's windows back above the other topmost ones. The Windows taskbar is
//! topmost too, so a press on it pushes a window docked over it underneath.

/// Raises this process's windows titled `title`, without moving or focusing them.
#[cfg(windows)]
pub fn raise(title: &str) {
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GetWindowThreadProcessId, SetWindowPos, HWND_TOPMOST, SWP_ASYNCWINDOWPOS,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    let mut window = std::ptr::null_mut();
    loop {
        // SAFETY: the title is NUL terminated and lives across the calls.
        window = unsafe {
            FindWindowExW(
                std::ptr::null_mut(),
                window,
                std::ptr::null(),
                title.as_ptr(),
            )
        };
        if window.is_null() {
            return;
        }
        let mut owner = 0;
        // SAFETY: `window` was just returned by the system and `owner` outlives the call.
        unsafe { GetWindowThreadProcessId(window, &mut owner) };
        // Another program may use the same title: only this process's windows are touched.
        // SAFETY: plain calls; the system refuses a window that has gone since.
        if owner == unsafe { GetCurrentProcessId() } {
            unsafe { SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, flags) };
        }
    }
}

/// Only Windows needs it.
#[cfg(not(windows))]
pub fn raise(_title: &str) {}
