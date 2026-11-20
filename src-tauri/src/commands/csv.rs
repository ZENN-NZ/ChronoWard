/// commands/csv.rs — export_csv
///
/// CSV export intentionally writes PLAINTEXT — this is the user's deliberate
/// choice to export their data. The save dialog makes the destination visible.
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri_plugin_dialog::DialogExt;
use tracing::info;

#[derive(Debug, Serialize, Deserialize)]
pub struct ExportCsvPayload {
    pub content: String,
    pub date: String,
}

#[derive(Debug, Serialize)]
pub struct ExportResult {
    pub success: bool,
    pub path: Option<String>,
}

/// Validates `date` as strict `YYYY-MM-DD` for safe default CSV filenames.
fn sanitize_export_date(date: &str) -> String {
    let bytes = date.as_bytes();
    if bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[0..4].iter().all(|b| b.is_ascii_digit())
        && bytes[5..7].iter().all(|b| b.is_ascii_digit())
        && bytes[8..10].iter().all(|b| b.is_ascii_digit())
    {
        let month: u32 = date[5..7].parse().unwrap_or(0);
        let day: u32 = date[8..10].parse().unwrap_or(0);
        if (1..=12).contains(&month) && (1..=31).contains(&day) {
            return date.to_string();
        }
    }
    "export".to_string()
}

/// Presents a save dialog and writes CSV content to the chosen path.
/// The content is passed in from the renderer (already formatted).
#[tauri::command]
pub async fn export_csv(
    window: tauri::WebviewWindow,
    payload: ExportCsvPayload,
    app: tauri::AppHandle,
) -> Result<ExportResult, String> {
    if window.label() != "main" {
        return Err("Unauthorized window for export_csv".to_string());
    }

    let safe_date = sanitize_export_date(&payload.date);
    let default_name = format!("timesheet_{}.csv", safe_date);

    // Run blocking OS file dialog on a blocking thread pool worker
    let file_path = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Export Timesheet")
            .set_file_name(&default_name)
            .add_filter("CSV Files", &["csv"])
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("Save dialog task failed: {e}"))?;

    match file_path {
        Some(path) => {
            let path_buf: PathBuf = path
                .into_path()
                .map_err(|_| "Failed to parse file path".to_string())?;
            tokio::fs::write(&path_buf, &payload.content)
                .await
                .map_err(|e| format!("Failed to write CSV: {e}"))?;
            info!("CSV exported to {:?}", path_buf);
            Ok(ExportResult {
                success: true,
                path: Some(path_buf.to_string_lossy().to_string()),
            })
        }
        None => Ok(ExportResult {
            success: false,
            path: None,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sec06_sanitize_export_date() {
        assert_eq!(sanitize_export_date("2026-11-20"), "2026-11-20");
        assert_eq!(sanitize_export_date("../../etc/passwd"), "export");
        assert_eq!(sanitize_export_date("2026-13-01"), "export");
        assert_eq!(sanitize_export_date("2026-11-00"), "export");
        assert_eq!(sanitize_export_date("2026\\11\\20"), "export");
        assert_eq!(sanitize_export_date(""), "export");
    }
}
