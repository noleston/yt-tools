use serde::Deserialize;
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub struct WorkerHandle(pub Mutex<Option<Child>>);

#[derive(Deserialize, Clone)]
pub struct ProcessOptions {
    pub urls: Vec<String>,
    pub format: String,
    pub sort: String,
    pub limit: Option<i32>,
    #[serde(rename = "requestSleep", default)]
    pub request_sleep: u64,
    #[serde(rename = "betweenSleep", default)]
    pub between_sleep: u64,
    pub outdir: String,
    #[serde(rename = "exportComments", default)]
    pub export_comments: bool,
    #[serde(rename = "exportSubtitles", default)]
    pub export_subtitles: bool,
    #[serde(rename = "writeMaster", default)]
    pub write_master: bool,
    #[serde(rename = "writeSummary", default)]
    pub write_summary: bool,
}

fn find_python() -> Option<String> {
    for c in &["python", "python3", "py"] {
        let mut command = Command::new(c);
        command.arg("--version");

        #[cfg(target_os = "windows")]
        command.creation_flags(CREATE_NO_WINDOW);

        if let Ok(o) = command.output() {
            if o.status.success() {
                return Some(c.to_string());
            }
        }
    }
    None
}

fn worker_path(app: &AppHandle) -> PathBuf {
    if let Ok(res) = app.path().resource_dir() {
        for p in [res.join("worker.py"), res.join("_up_").join("worker.py")] {
            if p.exists() {
                return p;
            }
        }
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let mut cur = exe.parent();
    for _ in 0..8 {
        if let Some(dir) = cur {
            for c in [dir.join("worker.py"), dir.join("_up_").join("worker.py")] {
                if c.exists() {
                    return c;
                }
            }
            cur = dir.parent();
        }
    }
    exe.parent()
        .unwrap_or(std::path::Path::new("."))
        .join("worker.py")
}

mod commands {
    use super::*;

    #[tauri::command]
    pub fn nole_open_directory(path: String) {
        #[cfg(target_os = "windows")]
        {
            let mut command = Command::new("explorer");
            command.arg(&path).creation_flags(CREATE_NO_WINDOW);
            let _ = command.spawn();
        }
        #[cfg(target_os = "macos")]
        let _ = Command::new("open").arg(&path).spawn();
        #[cfg(target_os = "linux")]
        let _ = Command::new("xdg-open").arg(&path).spawn();
    }

    #[tauri::command]
    pub fn nole_open_file(path: String) {
        #[cfg(target_os = "windows")]
        {
            let mut command = Command::new("explorer");
            command.arg(&path).creation_flags(CREATE_NO_WINDOW);
            let _ = command.spawn();
        }
        #[cfg(target_os = "macos")]
        let _ = Command::new("open").arg(&path).spawn();
        #[cfg(target_os = "linux")]
        let _ = Command::new("xdg-open").arg(&path).spawn();
    }

    #[tauri::command]
    pub fn nole_load_file(path: String) -> Result<Vec<String>, String> {
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Cannot read file: {e}"))?;
        let urls: Vec<String> = content
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .collect();
        Ok(urls)
    }

    #[tauri::command]
    pub fn nole_load_state(app: AppHandle) -> Value {
        let path = app
            .path()
            .app_data_dir()
            .map(|d| d.join("app4_state.json"))
            .unwrap_or_default();
        if let Ok(raw) = std::fs::read_to_string(&path) {
            serde_json::from_str(&raw).unwrap_or(Value::Null)
        } else {
            Value::Null
        }
    }

    #[tauri::command]
    pub fn nole_save_state(app: AppHandle, state: Value) {
        if let Ok(dir) = app.path().app_data_dir() {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(dir.join("app4_state.json"), state.to_string());
        }
    }

    #[tauri::command]
    pub fn nole_stop(handle: tauri::State<'_, Arc<WorkerHandle>>) {
        if let Ok(mut g) = handle.0.lock() {
            if let Some(child) = g.as_mut() {
                let _ = child.kill();
            }
            *g = None;
        }
    }

    #[tauri::command]
    pub async fn nole_process(
        app: AppHandle,
        handle: tauri::State<'_, Arc<WorkerHandle>>,
        options: ProcessOptions,
    ) -> Result<(), String> {
        let python = find_python().ok_or_else(|| "Python not found in PATH".to_string())?;
        let worker = worker_path(&app);
        if !worker.exists() {
            return Err(format!("Worker not found: {}", worker.display()));
        }

        let opts_json = serde_json::json!({
            "urls":            options.urls,
            "format":          options.format,
            "sort":            options.sort,
            "limit":           options.limit,
            "requestSleep":    options.request_sleep,
            "betweenSleep":    options.between_sleep,
            "outdir":          options.outdir,
            "exportComments":  options.export_comments,
            "exportSubtitles": options.export_subtitles,
            "writeMaster":     options.write_master,
            "writeSummary":    options.write_summary,
        })
        .to_string();

        let mut command = Command::new(&python);
        command
            .arg(&worker)
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        command.creation_flags(CREATE_NO_WINDOW);

        let mut child = command
            .spawn()
            .map_err(|e| format!("Failed to start Python: {e}; worker: {}", worker.display()))?;

        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(opts_json.as_bytes());
        }

        let stdout = child.stdout.take().ok_or("No stdout")?;
        if let Some(stderr) = child.stderr.take() {
            let app_for_stderr = app.clone();
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        let _ = app_for_stderr.emit("worker_error", line);
                    }
                }
            });
        }

        if let Ok(mut guard) = handle.0.lock() {
            *guard = Some(child);
        }

        let reader = BufReader::new(stdout);

        for line in reader.lines() {
            let line = match line {
                Ok(l) => l,
                Err(_) => break,
            };
            if line.trim().is_empty() {
                continue;
            }
            if let Ok(ev) = serde_json::from_str::<Value>(&line) {
                let t = ev["type"].as_str().unwrap_or("log");
                let p = &ev["payload"];
                match t {
                    "log"          => { let _ = app.emit("log",          p.as_str().unwrap_or("")); }
                    "progress"     => { let _ = app.emit("progress",     p); }
                    "preview"      => { let _ = app.emit("preview",      p.as_str().unwrap_or("")); }
                    "item_done"    => { let _ = app.emit("item_done",    p); }
                    "item_error"   => { let _ = app.emit("item_error",   p); }
                    "finished"     => { let _ = app.emit("finished",     p); }
                    "error"        => { let _ = app.emit("worker_error", p.as_str().unwrap_or("")); }
                    _ => {}
                }
            }
        }

        if let Ok(mut guard) = handle.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.wait();
            }
        }

        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let handle = Arc::new(WorkerHandle(Mutex::new(None)));
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(handle)
        .invoke_handler(tauri::generate_handler![
            commands::nole_open_directory,
            commands::nole_open_file,
            commands::nole_load_file,
            commands::nole_load_state,
            commands::nole_save_state,
            commands::nole_stop,
            commands::nole_process,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
