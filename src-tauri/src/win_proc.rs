use chrono::{DateTime, Local};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeProcessBasic {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NativeProcessDetails {
    pub command_line: Option<String>,
    pub working_set_bytes: u64,
    pub creation_date: String,
}

const WINDOWS_EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;

/// Converts a Windows FILETIME (100-ns ticks since 1601-01-01 UTC) to local `YYYY-MM-DD HH:MM:SS`.
pub fn filetime_to_local_string(lo: u32, hi: u32) -> String {
    let ticks = ((hi as u64) << 32) | (lo as u64);
    if ticks <= WINDOWS_EPOCH_DIFF_100NS {
        return String::new();
    }
    let unix_secs = (ticks - WINDOWS_EPOCH_DIFF_100NS) / 10_000_000;
    let Ok(secs_i64) = i64::try_from(unix_secs) else {
        return String::new();
    };
    DateTime::from_timestamp(secs_i64, 0)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_default()
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};

    use super::{filetime_to_local_string, NativeProcessBasic, NativeProcessDetails};

    type Bool = i32;
    type Handle = isize;
    type NtStatus = i32;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: Handle = -1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_VM_READ: u32 = 0x0010;
    const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
    const STATUS_INFO_LENGTH_MISMATCH: NtStatus = 0xC000_0004_u32 as i32;
    const STATUS_BUFFER_TOO_SMALL: NtStatus = 0xC000_0023_u32 as i32;
    const STATUS_BUFFER_OVERFLOW: NtStatus = 0x8000_0005_u32 as i32;
    const MAX_CMDLINE_BYTES: usize = 131_072;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *const u16,
    }

    struct HandleGuard(Handle);

    impl HandleGuard {
        fn is_valid(&self) -> bool {
            self.0 != 0 && self.0 != INVALID_HANDLE_VALUE
        }
    }

    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if self.is_valid() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> Handle;
        fn Process32FirstW(h_snapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
        fn Process32NextW(h_snapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: Bool, dw_process_id: u32) -> Handle;
        fn CloseHandle(h_object: Handle) -> Bool;
        fn GetProcessTimes(
            h_process: Handle,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> Bool;
        fn K32GetProcessMemoryInfo(
            process: Handle,
            ppsmem_counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> Bool;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(
            process_handle: Handle,
            process_information_class: u32,
            process_information: *mut c_void,
            process_information_length: u32,
            return_length: *mut u32,
        ) -> NtStatus;
    }

    fn decode_utf16z(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn query_command_line(handle: Handle) -> Option<String> {
        let word_bytes = size_of::<usize>();
        let mut buf: Vec<usize> = vec![0; 4096 / word_bytes];

        for attempt in 0..2 {
            let buf_bytes = buf.len() * word_bytes;
            let mut ret_len: u32 = 0;
            let status = unsafe {
                NtQueryInformationProcess(
                    handle,
                    PROCESS_COMMAND_LINE_INFORMATION,
                    buf.as_mut_ptr() as *mut c_void,
                    buf_bytes as u32,
                    &mut ret_len,
                )
            };

            if status >= 0 {
                if buf_bytes < size_of::<UnicodeString>() {
                    return None;
                }
                let us = unsafe { &*(buf.as_ptr() as *const UnicodeString) };
                if us.buffer.is_null() || us.length == 0 {
                    return None;
                }
                let buf_start = buf.as_ptr() as usize;
                let buf_end = buf_start + buf_bytes;
                let str_start = us.buffer as usize;
                let str_bytes = us.length as usize;
                if str_start < buf_start || str_start.saturating_add(str_bytes) > buf_end {
                    return None;
                }
                let char_count = str_bytes / 2;
                if char_count == 0 {
                    return None;
                }
                let slice = unsafe { std::slice::from_raw_parts(us.buffer, char_count) };
                return Some(String::from_utf16_lossy(slice));
            }

            let needs_grow = status == STATUS_INFO_LENGTH_MISMATCH
                || status == STATUS_BUFFER_TOO_SMALL
                || status == STATUS_BUFFER_OVERFLOW;
            let target_bytes = ret_len as usize;
            if attempt == 0 && needs_grow && target_bytes > buf_bytes && target_bytes <= MAX_CMDLINE_BYTES {
                let next_words = (target_bytes + word_bytes - 1) / word_bytes;
                buf.resize(next_words, 0);
                continue;
            }
            return None;
        }
        None
    }

    pub fn enumerate_processes() -> Result<Vec<NativeProcessBasic>, String> {
        let snap = HandleGuard(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) });
        if !snap.is_valid() {
            return Err("CreateToolhelp32Snapshot failed".to_string());
        }

        let mut entry: ProcessEntry32W = unsafe { zeroed() };
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;

        let mut out = Vec::with_capacity(256);
        let mut ok = unsafe { Process32FirstW(snap.0, &mut entry) };
        while ok != 0 {
            out.push(NativeProcessBasic {
                pid: entry.th32_process_id,
                parent_pid: entry.th32_parent_process_id,
                name: decode_utf16z(&entry.sz_exe_file),
            });
            ok = unsafe { Process32NextW(snap.0, &mut entry) };
        }
        Ok(out)
    }

    pub fn query_process_details(pid: u32, need_memory: bool) -> NativeProcessDetails {
        let handle = if need_memory {
            let full = HandleGuard(unsafe {
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid)
            });
            if full.is_valid() {
                full
            } else {
                HandleGuard(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
            }
        } else {
            HandleGuard(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
        };

        if !handle.is_valid() {
            return NativeProcessDetails::default();
        }

        let command_line = query_command_line(handle.0);

        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let creation_date = unsafe {
            if GetProcessTimes(handle.0, &mut creation, &mut exit, &mut kernel, &mut user) != 0 {
                filetime_to_local_string(creation.dw_low_date_time, creation.dw_high_date_time)
            } else {
                String::new()
            }
        };

        let working_set_bytes = if need_memory {
            let mut pmc = ProcessMemoryCounters {
                cb: size_of::<ProcessMemoryCounters>() as u32,
                ..Default::default()
            };
            unsafe {
                if K32GetProcessMemoryInfo(handle.0, &mut pmc, pmc.cb) != 0 {
                    pmc.working_set_size as u64
                } else {
                    0
                }
            }
        } else {
            0
        };

        NativeProcessDetails {
            command_line,
            working_set_bytes,
            creation_date,
        }
    }
}

#[cfg(windows)]
pub use imp::{enumerate_processes, query_process_details};

#[cfg(not(windows))]
pub fn enumerate_processes() -> Result<Vec<NativeProcessBasic>, String> {
    Err("unsupported".to_string())
}

#[cfg(not(windows))]
pub fn query_process_details(_pid: u32, _need_memory: bool) -> NativeProcessDetails {
    NativeProcessDetails::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_filetime_to_local_timestamp() {
        assert_eq!(filetime_to_local_string(0, 0), "");
        // 2026-01-01T00:00:00Z = unix 1767225600
        let ticks: u64 = 116_444_736_000_000_000 + 1_767_225_600_u64 * 10_000_000;
        let formatted = filetime_to_local_string(ticks as u32, (ticks >> 32) as u32);
        assert_eq!(formatted.len(), 19);
        assert_eq!(&formatted[4..5], "-");
        assert_eq!(&formatted[7..8], "-");
        assert_eq!(&formatted[10..11], " ");
        assert_eq!(&formatted[13..14], ":");
        assert_eq!(&formatted[16..17], ":");
    }

    #[cfg(windows)]
    #[test]
    fn enumerates_and_queries_current_process() {
        let my_pid = std::process::id();
        let list = enumerate_processes().expect("enumerate_processes should succeed");
        assert!(list.iter().any(|p| p.pid == my_pid), "current pid missing from snapshot");

        let details = query_process_details(my_pid, true);
        let cmd = details.command_line.unwrap_or_default();
        assert!(!cmd.trim().is_empty(), "command line should not be empty");
        assert!(details.working_set_bytes > 0, "working set should be > 0");
        assert_eq!(details.creation_date.len(), 19, "creation_date should be YYYY-MM-DD HH:MM:SS");
    }
}
