use std::{path::Path, process::Command};

/// Prevent CUI sidecars from opening a visible console when the GUI app launches them.
pub fn hide_console(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Shows a folder in the system's file manager, creating it first.
pub fn open_directory(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let program = "/usr/bin/open";
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(not(any(target_os = "macos", windows)))]
    let program = "xdg-open";
    let mut child = Command::new(program).arg(dir).spawn().map_err(|error| {
        crate::message::msg(
            "native.openFailed",
            &[("error", crate::message::text(error))],
        )
    })?;
    // Reaped in the background; the file manager may outlive the request.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
