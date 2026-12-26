use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn run_cmd(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn format_utc_date(secs: u64) -> String {
    // Howard Hinnant civil-from-days algorithm
    let days = (secs / 86_400) as i64;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}-{d:02}")
}

fn main() {
    println!("cargo:rerun-if-changed=../.git/HEAD");
    println!("cargo:rerun-if-changed=../.git/refs");

    let git_commit =
        run_cmd("git", &["rev-parse", "--short", "HEAD"]).unwrap_or_else(|| "unknown".to_string());
    let git_commit_date = run_cmd("git", &["show", "-s", "--format=%cs", "HEAD"])
        .unwrap_or_else(|| "unknown".to_string());
    let build_date = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| format_utc_date(d.as_secs()))
        .unwrap_or_else(|_| "unknown".to_string());
    let rustc_version = run_cmd("rustc", &["--version"])
        .and_then(|s| s.split_whitespace().nth(1).map(|v| v.to_string()))
        .unwrap_or_else(|| "unknown".to_string());

    println!("cargo:rustc-env=AGY_GIT_COMMIT={git_commit}");
    println!("cargo:rustc-env=AGY_GIT_COMMIT_DATE={git_commit_date}");
    println!("cargo:rustc-env=AGY_BUILD_DATE={build_date}");
    println!("cargo:rustc-env=AGY_RUSTC_VERSION={rustc_version}");

    tauri_build::build()
}
