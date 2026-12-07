use tauri_plugin_dialog::DialogExt;

fn validate_png(png: &[u8]) -> Result<(), String> {
    if png.len() > 8 * 1024 * 1024 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("quality.exportFailed".into());
    }
    Ok(())
}

/// Saves the report image the user generated and nothing else. The path comes from the system
/// save dialog.
#[tauri::command]
pub async fn save_quality_report(app: tauri::AppHandle, png: Vec<u8>) -> Result<bool, String> {
    validate_png(&png)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("PNG", &["png"])
        .set_file_name("ClashNova-quality.png")
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    let Some(path) = rx.await.map_err(|_| "quality.exportFailed")? else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|_| "quality.exportFailed")?;
    tauri::async_runtime::spawn_blocking(move || std::fs::write(path, png))
        .await
        .map_err(|_| "quality.exportFailed")?
        .map_err(|_| "quality.exportFailed")?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_accepts_only_bounded_png_payloads() {
        assert!(validate_png(b"\x89PNG\r\n\x1a\nimage").is_ok());
        assert!(validate_png(b"<svg></svg>").is_err());
        let mut oversized = b"\x89PNG\r\n\x1a\n".to_vec();
        oversized.resize(8 * 1024 * 1024 + 1, 0);
        assert!(validate_png(&oversized).is_err());
    }
}
