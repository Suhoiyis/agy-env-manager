use std::fs::{self, File};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::config_io::app_data_root;
use crate::models::{
    AppConfig, IconMode, InstanceProfile, InstancesSnapshot, ShortcutStatus,
};
use crate::wsl::hidden_command;

const BADGE_WINDOWS: &[u8] = include_bytes!("../assets/distro-badges/windows.png");
const BADGE_ARCH: &[u8] = include_bytes!("../assets/distro-badges/archlinux.png");
const BADGE_UBUNTU: &[u8] = include_bytes!("../assets/distro-badges/ubuntu.png");
const BADGE_DEBIAN: &[u8] = include_bytes!("../assets/distro-badges/debian.png");
const BADGE_FEDORA: &[u8] = include_bytes!("../assets/distro-badges/fedora.png");
const BADGE_KALI: &[u8] = include_bytes!("../assets/distro-badges/kalilinux.png");
const BADGE_OPENSUSE: &[u8] = include_bytes!("../assets/distro-badges/opensuse.png");
const BADGE_ALPINE: &[u8] = include_bytes!("../assets/distro-badges/alpinelinux.png");
const BADGE_NIXOS: &[u8] = include_bytes!("../assets/distro-badges/nixos.png");
const BADGE_MANJARO: &[u8] = include_bytes!("../assets/distro-badges/manjaro.png");
const BADGE_CENTOS: &[u8] = include_bytes!("../assets/distro-badges/centos.png");
const BADGE_ROCKY: &[u8] = include_bytes!("../assets/distro-badges/rockylinux.png");
const BADGE_LINUX: &[u8] = include_bytes!("../assets/distro-badges/linux.png");
const FALLBACK_BASE_PNG: &[u8] = include_bytes!("../icons/128x128.png");

pub fn select_distro_badge_png(live_distro: &str) -> (&'static str, &'static [u8]) {
    let lower = live_distro.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return ("windows", BADGE_WINDOWS);
    }
    if lower.contains("arch") {
        ("archlinux", BADGE_ARCH)
    } else if lower.contains("ubuntu") {
        ("ubuntu", BADGE_UBUNTU)
    } else if lower.contains("debian") {
        ("debian", BADGE_DEBIAN)
    } else if lower.contains("fedora") {
        ("fedora", BADGE_FEDORA)
    } else if lower.contains("kali") {
        ("kalilinux", BADGE_KALI)
    } else if lower.contains("suse") {
        ("opensuse", BADGE_OPENSUSE)
    } else if lower.contains("alpine") {
        ("alpinelinux", BADGE_ALPINE)
    } else if lower.contains("nix") {
        ("nixos", BADGE_NIXOS)
    } else if lower.contains("manjaro") {
        ("manjaro", BADGE_MANJARO)
    } else if lower.contains("centos") {
        ("centos", BADGE_CENTOS)
    } else if lower.contains("rocky") {
        ("rockylinux", BADGE_ROCKY)
    } else {
        ("linux", BADGE_LINUX)
    }
}

fn fnv1a_64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn file_sig(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(m) => {
            let secs = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format!("{}:{secs}", m.len())
        }
        Err(_) => "missing".to_string(),
    }
}

fn decode_png_rgba(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("解析 PNG 失败：{e}"))?;
    let buf_size = reader
        .output_buffer_size()
        .ok_or_else(|| "无法计算 PNG 缓冲区大小".to_string())?;
    let mut buf = vec![0u8; buf_size];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("读取 PNG 像素失败：{e}"))?;
    let raw = &buf[..info.buffer_size()];
    let pixel_count = (info.width * info.height) as usize;

    let rgba = match info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity(pixel_count * 4);
            for chunk in raw.chunks_exact(3) {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity(pixel_count * 4);
            for chunk in raw.chunks_exact(2) {
                out.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity(pixel_count * 4);
            for &g in raw {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        other => return Err(format!("不支持的 PNG 色彩类型：{other:?}")),
    };

    Ok((info.width, info.height, rgba))
}

fn decode_ico_rgba(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let dir = ico::IconDir::read(Cursor::new(bytes))
        .map_err(|e| format!("解析 ICO 失败：{e}"))?;
    let best = dir
        .entries()
        .iter()
        .max_by_key(|e| (e.width(), e.height(), e.bits_per_pixel()))
        .ok_or_else(|| "ICO 文件中不包含图像条目".to_string())?;
    let img = best
        .decode()
        .map_err(|e| format!("解码 ICO 条目失败：{e}"))?;
    Ok((img.width(), img.height(), img.rgba_data().to_vec()))
}

fn decode_image_file_rgba(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
    let bytes = fs::read(path).map_err(|e| format!("读取图标文件失败 ({}): {e}", path.display()))?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "ico" {
        decode_ico_rgba(&bytes)
    } else if ext == "png" {
        decode_png_rgba(&bytes)
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        decode_png_rgba(&bytes)
    } else {
        decode_ico_rgba(&bytes)
    }
}

fn load_base_antigravity_rgba(antigravity_exe: &str) -> (u32, u32, Vec<u8>) {
    let exe_path = Path::new(antigravity_exe);
    if let Some(parent) = exe_path.parent() {
        let candidates = [
            parent.join("resources").join("app.asar.unpacked").join("icon.ico"),
            parent.join("icon.ico"),
            parent.join("resources").join("icon.ico"),
        ];
        for cand in candidates {
            if cand.exists() {
                if let Ok(decoded) = decode_image_file_rgba(&cand) {
                    return decoded;
                }
            }
        }
    }
    decode_png_rgba(FALLBACK_BASE_PNG).unwrap_or_else(|_| (1, 1, vec![3, 105, 161, 255]))
}

fn crop_center_square(w: u32, h: u32, rgba: &[u8]) -> (u32, Vec<u8>) {
    let side = w.min(h);
    if w == h {
        return (side, rgba.to_vec());
    }
    let ox = (w - side) / 2;
    let oy = (h - side) / 2;
    let mut out = Vec::with_capacity((side * side * 4) as usize);
    for y in 0..side {
        let row_start = (((oy + y) * w) + ox) as usize * 4;
        let row_end = row_start + side as usize * 4;
        out.extend_from_slice(&rgba[row_start..row_end]);
    }
    (side, out)
}

fn resize_rgba_bilinear(src_w: u32, src_h: u32, src: &[u8], dst_w: u32, dst_h: u32) -> Vec<u8> {
    if src_w == dst_w && src_h == dst_h {
        return src.to_vec();
    }
    let mut dst = vec![0u8; (dst_w * dst_h * 4) as usize];
    for y in 0..dst_h {
        let gy = ((y as f32 + 0.5) * src_h as f32 / dst_h as f32 - 0.5)
            .clamp(0.0, (src_h.saturating_sub(1)) as f32);
        let y0 = gy.floor() as u32;
        let y1 = (y0 + 1).min(src_h - 1);
        let fy = gy - y0 as f32;

        for x in 0..dst_w {
            let gx = ((x as f32 + 0.5) * src_w as f32 / dst_w as f32 - 0.5)
                .clamp(0.0, (src_w.saturating_sub(1)) as f32);
            let x0 = gx.floor() as u32;
            let x1 = (x0 + 1).min(src_w - 1);
            let fx = gx - x0 as f32;

            let p00 = ((y0 * src_w + x0) * 4) as usize;
            let p10 = ((y0 * src_w + x1) * 4) as usize;
            let p01 = ((y1 * src_w + x0) * 4) as usize;
            let p11 = ((y1 * src_w + x1) * 4) as usize;

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let a = src[p00 + 3] as f32 * w00
                + src[p10 + 3] as f32 * w10
                + src[p01 + 3] as f32 * w01
                + src[p11 + 3] as f32 * w11;

            let out_idx = ((y * dst_w + x) * 4) as usize;
            if a <= 0.001 {
                dst[out_idx..out_idx + 4].copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            for c in 0..3 {
                let pm = src[p00 + c] as f32 * (src[p00 + 3] as f32 / 255.0) * w00
                    + src[p10 + c] as f32 * (src[p10 + 3] as f32 / 255.0) * w10
                    + src[p01 + c] as f32 * (src[p01 + 3] as f32 / 255.0) * w01
                    + src[p11 + c] as f32 * (src[p11 + 3] as f32 / 255.0) * w11;
                dst[out_idx + c] = (pm / (a / 255.0)).clamp(0.0, 255.0).round() as u8;
            }
            dst[out_idx + 3] = a.clamp(0.0, 255.0).round() as u8;
        }
    }
    dst
}

fn alpha_composite_over(
    dst_w: u32,
    dst_h: u32,
    dst: &mut [u8],
    src_w: u32,
    src_h: u32,
    src: &[u8],
    off_x: u32,
    off_y: u32,
) {
    for y in 0..src_h {
        let dy = off_y + y;
        if dy >= dst_h {
            break;
        }
        for x in 0..src_w {
            let dx = off_x + x;
            if dx >= dst_w {
                break;
            }
            let si = ((y * src_w + x) * 4) as usize;
            let di = ((dy * dst_w + dx) * 4) as usize;
            let sa = src[si + 3] as f32 / 255.0;
            if sa <= 0.001 {
                continue;
            }
            let da = dst[di + 3] as f32 / 255.0;
            let out_a = sa + da * (1.0 - sa);
            if out_a <= 0.001 {
                continue;
            }
            for c in 0..3 {
                let out_c = (src[si + c] as f32 * sa + dst[di + c] as f32 * da * (1.0 - sa)) / out_a;
                dst[di + c] = out_c.clamp(0.0, 255.0).round() as u8;
            }
            dst[di + 3] = (out_a * 255.0).clamp(0.0, 255.0).round() as u8;
        }
    }
}

fn apply_circular_badge_ring(side: u32, inner_rgba: &[u8], ring_px: f32) -> Vec<u8> {
    let mut out = vec![0u8; (side * side * 4) as usize];
    let center = (side as f32 - 1.0) / 2.0;
    let outer_r = center + 0.3;
    let inner_r = outer_r - ring_px;

    for y in 0..side {
        for x in 0..side {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * side + x) * 4) as usize;
            if dist > outer_r + 0.7 {
                continue;
            }
            let outer_cov = (outer_r + 0.5 - dist).clamp(0.0, 1.0);
            let inner_cov = (inner_r + 0.5 - dist).clamp(0.0, 1.0);

            // White ring underneath, circularly masked image inside
            let bg_a = outer_cov;
            let fg_a = (inner_rgba[idx + 3] as f32 / 255.0) * inner_cov;
            let out_a = fg_a + bg_a * (1.0 - fg_a);
            if out_a <= 0.001 {
                continue;
            }
            for c in 0..3 {
                let col = (inner_rgba[idx + c] as f32 * fg_a + 255.0 * bg_a * (1.0 - fg_a)) / out_a;
                out[idx + c] = col.clamp(0.0, 255.0).round() as u8;
            }
            out[idx + 3] = (out_a * 255.0).clamp(0.0, 255.0).round() as u8;
        }
    }
    out
}

fn write_ico_atomic(out_path: &Path, master_size: u32, master_rgba: &[u8]) -> Result<(), String> {
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建图标缓存目录失败：{e}"))?;
    }
    let mut dir = ico::IconDir::new(ico::ResourceType::Icon);
    for size in [64u32, 32u32, 16u32] {
        let frame = resize_rgba_bilinear(master_size, master_size, master_rgba, size, size);
        let img = ico::IconImage::from_rgba_data(size, size, frame);
        let entry = ico::IconDirEntry::encode(&img)
            .map_err(|e| format!("编码 ICO ({size}px) 失败：{e}"))?;
        dir.add_entry(entry);
    }

    let tmp = out_path.with_extension("ico.tmp");
    {
        let mut f = File::create(&tmp).map_err(|e| format!("写入临时 ICO 失败：{e}"))?;
        dir.write(&mut f).map_err(|e| format!("序列化 ICO 失败：{e}"))?;
    }
    if out_path.exists() {
        if fs::rename(&tmp, out_path).is_err() {
            let _ = fs::remove_file(out_path);
            fs::rename(&tmp, out_path).map_err(|e| format!("提交 ICO 文件失败：{e}"))?;
        }
    } else {
        fs::rename(&tmp, out_path).map_err(|e| format!("提交 ICO 文件失败：{e}"))?;
    }
    Ok(())
}

pub fn compose_rgba_canvas(
    config: &AppConfig,
    icon_mode: &IconMode,
    icon_path: &str,
    live_distro: &str,
) -> Result<Vec<u8>, String> {
    let custom_path = Path::new(icon_path.trim());
    let has_custom = !icon_path.trim().is_empty() && custom_path.exists();
    let (_, badge_png) = select_distro_badge_png(live_distro);

    if *icon_mode == IconMode::None {
        let (bw, bh, brgba) = load_base_antigravity_rgba(&config.antigravity_exe);
        return Ok(resize_rgba_bilinear(bw, bh, &brgba, 64, 64));
    }

    if *icon_mode == IconMode::CustomFull && has_custom {
        let (cw, ch, crgba) = decode_image_file_rgba(custom_path)?;
        let (sq, sq_rgba) = crop_center_square(cw, ch, &crgba);
        return Ok(resize_rgba_bilinear(sq, sq, &sq_rgba, 64, 64));
    }

    let (bw, bh, brgba) = load_base_antigravity_rgba(&config.antigravity_exe);
    let mut canvas = vec![0u8; 64 * 64 * 4];
    let base_56 = resize_rgba_bilinear(bw, bh, &brgba, 56, 56);
    alpha_composite_over(64, 64, &mut canvas, 56, 56, &base_56, 1, 1);

    if *icon_mode == IconMode::CustomBadge && has_custom {
        if let Ok((cw, ch, crgba)) = decode_image_file_rgba(custom_path) {
            let (sq, sq_rgba) = crop_center_square(cw, ch, &crgba);
            let inner = resize_rgba_bilinear(sq, sq, &sq_rgba, 36, 36);
            let badged = apply_circular_badge_ring(36, &inner, 2.5);
            alpha_composite_over(64, 64, &mut canvas, 36, 36, &badged, 28, 28);
        } else {
            let (dw, dh, drgba) = decode_png_rgba(badge_png)?;
            let badge = resize_rgba_bilinear(dw, dh, &drgba, 36, 36);
            alpha_composite_over(64, 64, &mut canvas, 36, 36, &badge, 28, 28);
        }
    } else {
        let (dw, dh, drgba) = decode_png_rgba(badge_png)?;
        let badge = resize_rgba_bilinear(dw, dh, &drgba, 36, 36);
        alpha_composite_over(64, 64, &mut canvas, 36, 36, &badge, 28, 28);
    }

    Ok(canvas)
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn render_icon_preview_data_url(
    config: &AppConfig,
    icon_mode: &IconMode,
    icon_path: &str,
    live_distro: &str,
) -> Result<String, String> {
    let canvas = compose_rgba_canvas(config, icon_mode, icon_path, live_distro)?;
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, 64, 64);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("初始化预览 PNG 失败：{e}"))?;
        writer
            .write_image_data(&canvas)
            .map_err(|e| format!("编码预览 PNG 失败：{e}"))?;
    }
    Ok(format!("data:image/png;base64,{}", encode_base64(&png_bytes)))
}

pub fn compose_instance_ico(
    config: &AppConfig,
    profile: &InstanceProfile,
    live_distro: &str,
) -> Result<PathBuf, String> {
    let cache_dir = app_data_root().join("icon-cache");
    let custom_path = Path::new(profile.icon_path.trim());
    let has_custom = !profile.icon_path.trim().is_empty() && custom_path.exists();
    let mode_tag = match profile.icon_mode {
        IconMode::None => "none",
        IconMode::Auto => "auto",
        IconMode::CustomBadge => "custom-badge",
        IconMode::CustomFull => "custom-full",
    };
    let (badge_key, _) = select_distro_badge_png(live_distro);
    let sig_input = format!(
        "v2|{}|{mode_tag}|{badge_key}|{}|{}|{}",
        profile.id,
        profile.icon_path.trim(),
        if has_custom { file_sig(custom_path) } else { "none".into() },
        file_sig(Path::new(&config.antigravity_exe)),
    );
    let hash = fnv1a_64_hex(sig_input.as_bytes());
    let out_path = cache_dir.join(format!("{}-{hash}.ico", profile.id));
    if out_path.exists() {
        return Ok(out_path);
    }

    if profile.icon_mode == IconMode::CustomFull && has_custom {
        let ext = custom_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "ico" {
            fs::create_dir_all(&cache_dir).map_err(|e| format!("创建图标缓存目录失败：{e}"))?;
            fs::copy(custom_path, &out_path).map_err(|e| format!("复制自定义 ICO 失败：{e}"))?;
            return Ok(out_path);
        }
    }

    let canvas = compose_rgba_canvas(config, &profile.icon_mode, &profile.icon_path, live_distro)?;
    write_ico_atomic(&out_path, 64, &canvas)?;
    Ok(out_path)
}

#[cfg(windows)]
mod win32 {
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};

    type Bool = i32;
    type Hwnd = isize;
    type Hicon = isize;
    type Hresult = i32;

    const IMAGE_ICON: u32 = 1;
    const LR_LOADFROMFILE: u32 = 0x0010;
    const WM_SETICON: u32 = 0x0080;
    const ICON_SMALL: usize = 0;
    const ICON_BIG: usize = 1;
    const GW_OWNER: u32 = 4;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const VT_LPWSTR: u16 = 31;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PropertyKey {
        fmtid: Guid,
        pid: u32,
    }

    #[repr(C)]
    struct PropVariant {
        vt: u16,
        reserved1: u16,
        reserved2: u16,
        reserved3: u16,
        ptr: *mut c_void,
        pad: usize,
    }

    #[repr(C)]
    struct IPropertyStoreVtbl {
        query_interface: extern "system" fn(*mut IPropertyStore, *const Guid, *mut *mut c_void) -> Hresult,
        add_ref: extern "system" fn(*mut IPropertyStore) -> u32,
        release: extern "system" fn(*mut IPropertyStore) -> u32,
        get_count: extern "system" fn(*mut IPropertyStore, *mut u32) -> Hresult,
        get_at: extern "system" fn(*mut IPropertyStore, u32, *mut PropertyKey) -> Hresult,
        get_value: extern "system" fn(*mut IPropertyStore, *const PropertyKey, *mut PropVariant) -> Hresult,
        set_value: extern "system" fn(*mut IPropertyStore, *const PropertyKey, *const PropVariant) -> Hresult,
        commit: extern "system" fn(*mut IPropertyStore) -> Hresult,
    }

    #[repr(C)]
    struct IPropertyStore {
        lp_vtbl: *const IPropertyStoreVtbl,
    }

    // {886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}
    const IID_IPROPERTY_STORE: Guid = Guid {
        data1: 0x886d_8eeb,
        data2: 0x8cf2,
        data3: 0x4446,
        data4: [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99],
    };

    // {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}
    const APP_USER_MODEL_FMTID: Guid = Guid {
        data1: 0x9f4c_2855,
        data2: 0x9f79,
        data3: 0x4b39,
        data4: [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3],
    };

    const PKEY_APP_USER_MODEL_ID: PropertyKey = PropertyKey {
        fmtid: APP_USER_MODEL_FMTID,
        pid: 5,
    };

    const PKEY_APP_USER_MODEL_RELAUNCH_ICON: PropertyKey = PropertyKey {
        fmtid: APP_USER_MODEL_FMTID,
        pid: 3,
    };

    const SW_SHOW: i32 = 5;
    const SW_RESTORE: i32 = 9;

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(cb: extern "system" fn(Hwnd, isize) -> Bool, lparam: isize) -> Bool;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: Hwnd) -> Bool;
        fn IsIconic(hwnd: Hwnd) -> Bool;
        fn ShowWindow(hwnd: Hwnd, cmd_show: i32) -> Bool;
        fn SetForegroundWindow(hwnd: Hwnd) -> Bool;
        fn BringWindowToTop(hwnd: Hwnd) -> Bool;
        fn AllowSetForegroundWindow(process_id: u32) -> Bool;
        fn GetWindow(hwnd: Hwnd, cmd: u32) -> Hwnd;
        fn LoadImageW(
            hinst: isize,
            name: *const u16,
            img_type: u32,
            cx: i32,
            cy: i32,
            load: u32,
        ) -> Hicon;
        fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, dw_co_init: u32) -> Hresult;
        fn CoUninitialize();
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHGetPropertyStoreForWindow(
            hwnd: Hwnd,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> Hresult;
    }

    struct EnumCtx {
        target_pid: u32,
        hwnds: Vec<Hwnd>,
    }

    extern "system" fn enum_windows_cb(hwnd: Hwnd, lparam: isize) -> Bool {
        unsafe {
            let ctx = &mut *(lparam as *mut EnumCtx);
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == ctx.target_pid && IsWindowVisible(hwnd) != 0 && GetWindow(hwnd, GW_OWNER) == 0 {
                ctx.hwnds.push(hwnd);
            }
        }
        1
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn set_app_user_model_props(hwnd: Hwnd, app_id: &str, icon_resource: &str) {
        unsafe {
            let hr_co = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED);
            let need_uninit = hr_co == 0 || hr_co == 1; // S_OK or S_FALSE
            let mut raw_store: *mut c_void = std::ptr::null_mut();
            let hr = SHGetPropertyStoreForWindow(hwnd, &IID_IPROPERTY_STORE, &mut raw_store);
            if hr >= 0 && !raw_store.is_null() {
                let store = raw_store as *mut IPropertyStore;
                let vtbl = &*(*store).lp_vtbl;

                let mut app_id_w = to_wide_null(app_id);
                let pv_id = PropVariant {
                    vt: VT_LPWSTR,
                    reserved1: 0,
                    reserved2: 0,
                    reserved3: 0,
                    ptr: app_id_w.as_mut_ptr() as *mut c_void,
                    pad: 0,
                };
                let _ = (vtbl.set_value)(store, &PKEY_APP_USER_MODEL_ID, &pv_id);

                let mut icon_w = to_wide_null(icon_resource);
                let pv_icon = PropVariant {
                    vt: VT_LPWSTR,
                    reserved1: 0,
                    reserved2: 0,
                    reserved3: 0,
                    ptr: icon_w.as_mut_ptr() as *mut c_void,
                    pad: 0,
                };
                let _ = (vtbl.set_value)(store, &PKEY_APP_USER_MODEL_RELAUNCH_ICON, &pv_icon);

                let _ = (vtbl.commit)(store);
                let _ = (vtbl.release)(store);
            }
            if need_uninit {
                CoUninitialize();
            }
        }
    }

    static APPLIED_CACHE: OnceLock<Mutex<HashMap<u32, (Hwnd, String, bool)>>> = OnceLock::new();

    fn applied_cache() -> &'static Mutex<HashMap<u32, (Hwnd, String, bool)>> {
        APPLIED_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn apply_window_identity_for_pid(
        pid: u32,
        instance_id: &str,
        ico_path: &Path,
        separate_taskbar: bool,
    ) {
        let mut ctx = EnumCtx {
            target_pid: pid,
            hwnds: Vec::new(),
        };
        unsafe {
            EnumWindows(enum_windows_cb, (&mut ctx as *mut EnumCtx) as isize);
        }
        if ctx.hwnds.is_empty() {
            return;
        }
        let ico_str = ico_path.to_string_lossy().to_string();
        let primary_hwnd = ctx.hwnds[0];
        if let Ok(guard) = applied_cache().lock() {
            if let Some((prev_hwnd, prev_ico, prev_sep)) = guard.get(&pid) {
                if *prev_hwnd == primary_hwnd
                    && prev_ico == &ico_str
                    && *prev_sep == separate_taskbar
                {
                    return;
                }
            }
        }

        let ico_wide = to_wide_null(&ico_str);
        let h_big = unsafe { LoadImageW(0, ico_wide.as_ptr(), IMAGE_ICON, 32, 32, LR_LOADFROMFILE) };
        let h_small = unsafe { LoadImageW(0, ico_wide.as_ptr(), IMAGE_ICON, 16, 16, LR_LOADFROMFILE) };

        let app_id = format!("AgyEnvManager.Instance.{instance_id}");
        let icon_res = format!("{ico_str},0");
        for hwnd in ctx.hwnds {
            unsafe {
                if h_big != 0 {
                    SendMessageW(hwnd, WM_SETICON, ICON_BIG, h_big);
                }
                if h_small != 0 {
                    SendMessageW(hwnd, WM_SETICON, ICON_SMALL, h_small);
                }
            }
            if separate_taskbar {
                set_app_user_model_props(hwnd, &app_id, &icon_res);
            }
        }

        if let Ok(mut guard) = applied_cache().lock() {
            guard.insert(pid, (primary_hwnd, ico_str, separate_taskbar));
        }
    }

    pub fn retain_live_pids(live_pids: &HashSet<u32>) {
        if let Ok(mut guard) = applied_cache().lock() {
            guard.retain(|pid, _| live_pids.contains(pid));
        }
    }

    pub fn focus_window_for_pid(pid: u32) -> bool {
        let mut ctx = EnumCtx {
            target_pid: pid,
            hwnds: Vec::new(),
        };
        unsafe {
            EnumWindows(enum_windows_cb, (&mut ctx as *mut EnumCtx) as isize);
        }
        if ctx.hwnds.is_empty() {
            return false;
        }
        let hwnd = ctx.hwnds[0];
        unsafe {
            let _ = AllowSetForegroundWindow(pid);
            if IsIconic(hwnd) != 0 {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            } else {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }
        true
    }
}

pub fn focus_window_for_pid(pid: u32) -> bool {
    #[cfg(windows)]
    {
        win32::focus_window_for_pid(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        false
    }
}

pub fn apply_window_identity_for_pid(
    pid: u32,
    instance_id: &str,
    ico_path: &Path,
    separate_taskbar: bool,
) {
    #[cfg(windows)]
    win32::apply_window_identity_for_pid(pid, instance_id, ico_path, separate_taskbar);
    #[cfg(not(windows))]
    {
        let _ = (pid, instance_id, ico_path, separate_taskbar);
    }
}

pub fn sync_running_window_icons(config: &AppConfig, snapshot: &InstancesSnapshot) {
    let mut live_pids = std::collections::HashSet::new();
    for item in &snapshot.managed {
        if !item.running {
            continue;
        }
        let Some(pid) = item.pid else {
            continue;
        };
        live_pids.insert(pid);
        if let Ok(ico_path) = compose_instance_ico(config, &item.profile, &item.live_distro) {
            apply_window_identity_for_pid(
                pid,
                &item.profile.id,
                &ico_path,
                config.separate_taskbar_icons,
            );
        }
    }
    #[cfg(windows)]
    win32::retain_live_pids(&live_pids);
}

fn sanitize_shortcut_name(name: &str, fallback_id: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        format!("Antigravity-{fallback_id}")
    } else {
        trimmed.to_string()
    }
}

pub fn shortcut_paths_for_instance(profile: &InstanceProfile) -> (PathBuf, PathBuf) {
    let file_stem = sanitize_shortcut_name(&profile.name, &profile.id);
    let desktop = dirs::desktop_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(format!("{file_stem}.lnk"));
    let start_menu = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs")
        .join("Antigravity 实例")
        .join(format!("{file_stem}.lnk"));
    (desktop, start_menu)
}

pub fn get_instance_shortcuts(profile: &InstanceProfile) -> ShortcutStatus {
    let (desktop, start_menu) = shortcut_paths_for_instance(profile);
    ShortcutStatus {
        desktop_exists: desktop.exists(),
        start_menu_exists: start_menu.exists(),
        desktop_path: desktop.to_string_lossy().to_string(),
        start_menu_path: start_menu.to_string_lossy().to_string(),
    }
}

fn write_windows_shortcut(lnk_path: &Path, profile: &InstanceProfile, ico_path: &Path) -> Result<(), String> {
    if let Some(parent) = lnk_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建快捷方式目录失败：{e}"))?;
    }
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("获取当前程序路径失败：{e}"))?;
    let args = format!("--launch-instance {}", profile.id);
    let icon_loc = format!("{},0", ico_path.to_string_lossy());
    let desc = format!("Antigravity 实例：{}", profile.name);
    let work_dir = current_exe
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let script = r#"
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($env:AGY_LNK_PATH)
$s.TargetPath = $env:AGY_LNK_TARGET
$s.Arguments = $env:AGY_LNK_ARGS
$s.IconLocation = $env:AGY_LNK_ICON
$s.Description = $env:AGY_LNK_DESC
$s.WorkingDirectory = $env:AGY_LNK_WORKDIR
$s.Save()
"#;
    let output = hidden_command("powershell")
        .args(["-NoProfile", "-Command", script])
        .env("AGY_LNK_PATH", lnk_path)
        .env("AGY_LNK_TARGET", &current_exe)
        .env("AGY_LNK_ARGS", &args)
        .env("AGY_LNK_ICON", &icon_loc)
        .env("AGY_LNK_DESC", &desc)
        .env("AGY_LNK_WORKDIR", &work_dir)
        .output()
        .map_err(|e| format!("调用 PowerShell 创建快捷方式失败：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("创建快捷方式失败：{err}"));
    }
    Ok(())
}

pub fn create_instance_shortcut(
    config: &AppConfig,
    profile: &InstanceProfile,
    live_distro: &str,
    target: &str,
) -> Result<ShortcutStatus, String> {
    let ico_path = compose_instance_ico(config, profile, live_distro)?;
    let (desktop, start_menu) = shortcut_paths_for_instance(profile);
    match target {
        "desktop" => write_windows_shortcut(&desktop, profile, &ico_path)?,
        "start-menu" => write_windows_shortcut(&start_menu, profile, &ico_path)?,
        other => return Err(format!("不支持的快捷方式位置：{other}")),
    }
    Ok(get_instance_shortcuts(profile))
}

pub fn remove_instance_shortcut(
    profile: &InstanceProfile,
    target: &str,
) -> Result<ShortcutStatus, String> {
    let (desktop, start_menu) = shortcut_paths_for_instance(profile);
    let path = match target {
        "desktop" => desktop,
        "start-menu" => start_menu,
        other => return Err(format!("不支持的快捷方式位置：{other}")),
    };
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("删除快捷方式失败：{e}"))?;
    }
    Ok(get_instance_shortcuts(profile))
}

pub fn refresh_existing_shortcuts(
    config: &AppConfig,
    profile: &InstanceProfile,
    live_distro: &str,
) {
    let (desktop, start_menu) = shortcut_paths_for_instance(profile);
    if !desktop.exists() && !start_menu.exists() {
        return;
    }
    if let Ok(ico_path) = compose_instance_ico(config, profile, live_distro) {
        if desktop.exists() {
            let _ = write_windows_shortcut(&desktop, profile, &ico_path);
        }
        if start_menu.exists() {
            let _ = write_windows_shortcut(&start_menu, profile, &ico_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EnvPolicy, GlobalInstancePrefs, MountMode};

    fn make_profile(id: &str, name: &str) -> InstanceProfile {
        InstanceProfile {
            id: id.into(),
            name: name.into(),
            user_data_dir: format!(r"D:\AGY-Profiles\{id}"),
            env_policy: EnvPolicy::AutoFollow,
            preferred_distro: String::new(),
            last_seen_distro: String::new(),
            isolate_home: false,
            isolate_user_profile: false,
            isolate_config: true,
            isolate_conversations: true,
            home_dir: String::new(),
            wsl_home_dir: String::new(),
            icon_mode: IconMode::Auto,
            icon_path: String::new(),
            proxy: crate::models::InstanceProxyConfig::default(),
            created_at: String::new(),
        }
    }

    fn make_cfg() -> AppConfig {
        AppConfig {
            schema_version: 1,
            antigravity_exe: String::new(),
            profiles_root: String::new(),
            library_root: String::new(),
            default_wsl_mount_mode: MountMode::Symlink,
            poll_interval_seconds: 3,
            default_isolate_config: true,
            default_isolate_conversations: true,
            default_isolate_user_profile: true,
            global_instance_prefs: GlobalInstancePrefs::default(),
            separate_taskbar_icons: true,
            close_behavior: crate::models::CloseBehavior::Ask,
            language: crate::models::LanguagePref::default(),
            dismissed_guard_warnings: Vec::new(),
            proxy: crate::models::ProxyConfig::default(),
            instances: Vec::new(),
        }
    }

    #[test]
    fn maps_known_and_unknown_distros_to_badges() {
        assert_eq!(select_distro_badge_png("").0, "windows");
        assert_eq!(select_distro_badge_png("archlinux").0, "archlinux");
        assert_eq!(select_distro_badge_png("Ubuntu-24.04").0, "ubuntu");
        assert_eq!(select_distro_badge_png("Debian").0, "debian");
        assert_eq!(select_distro_badge_png("Fedora-41").0, "fedora");
        assert_eq!(select_distro_badge_png("kali-linux").0, "kalilinux");
        assert_eq!(select_distro_badge_png("openSUSE-Tumbleweed").0, "opensuse");
        assert_eq!(select_distro_badge_png("Alpine").0, "alpinelinux");
        assert_eq!(select_distro_badge_png("NixOS").0, "nixos");
        assert_eq!(select_distro_badge_png("Manjaro").0, "manjaro");
        assert_eq!(select_distro_badge_png("CentOS-Stream").0, "centos");
        assert_eq!(select_distro_badge_png("Rocky-9").0, "rockylinux");
        assert_eq!(select_distro_badge_png("my-custom-wsl").0, "linux");
    }

    #[test]
    fn composes_valid_multi_size_ico_for_auto_and_custom_modes() {
        let cfg = make_cfg();
        let mut p = make_profile(&format!("t{}", uuid::Uuid::new_v4().simple()), "ArchTest");
        let ico_auto = compose_instance_ico(&cfg, &p, "archlinux").unwrap();
        let dir_auto = ico::IconDir::read(File::open(&ico_auto).unwrap()).unwrap();
        assert_eq!(dir_auto.entries().len(), 3);
        let img_64 = dir_auto
            .entries()
            .iter()
            .find(|e| e.width() == 64 && e.height() == 64)
            .unwrap()
            .decode()
            .unwrap();
        let corner_alpha = img_64.rgba_data()[((63 * 64 + 63) * 4) + 3];
        assert_eq!(corner_alpha, 0, "bottom-right corner outside badge should stay transparent");

        p.icon_mode = IconMode::None;
        let ico_none = compose_instance_ico(&cfg, &p, "archlinux").unwrap();
        assert_ne!(ico_none, ico_auto);
        let dir_none = ico::IconDir::read(File::open(&ico_none).unwrap()).unwrap();
        assert_eq!(dir_none.entries().len(), 3);
        let _ = fs::remove_file(&ico_none);
        let _ = fs::remove_file(&ico_auto);

        // Write a valid custom PNG badge image
        let tmp_png = std::env::temp_dir().join(format!("agy-custom-{}.png", uuid::Uuid::new_v4()));
        fs::write(&tmp_png, BADGE_UBUNTU).unwrap();

        p.icon_mode = IconMode::CustomBadge;
        p.icon_path = tmp_png.to_string_lossy().to_string();
        let ico_badge = compose_instance_ico(&cfg, &p, "Ubuntu").unwrap();
        let dir_badge = ico::IconDir::read(File::open(&ico_badge).unwrap()).unwrap();
        assert_eq!(dir_badge.entries().len(), 3);
        let _ = fs::remove_file(&ico_badge);

        p.icon_mode = IconMode::CustomFull;
        let ico_full = compose_instance_ico(&cfg, &p, "Ubuntu").unwrap();
        let dir_full = ico::IconDir::read(File::open(&ico_full).unwrap()).unwrap();
        assert_eq!(dir_full.entries().len(), 3);
        let _ = fs::remove_file(&ico_full);
        let _ = fs::remove_file(&tmp_png);
    }

    #[test]
    fn serializes_icon_mode_none_as_kebab_case() {
        let json = serde_json::to_string(&IconMode::None).unwrap();
        assert_eq!(json, "\"none\"");
        let parsed: IconMode = serde_json::from_str("\"none\"").unwrap();
        assert_eq!(parsed, IconMode::None);
    }

    #[test]
    fn encodes_base64_vectors_and_renders_preview_data_url() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");

        let cfg = make_cfg();
        let none_url = render_icon_preview_data_url(&cfg, &IconMode::None, "", "archlinux").unwrap();
        assert!(none_url.starts_with("data:image/png;base64,"));
        assert!(none_url.len() > 64);

        let auto_url = render_icon_preview_data_url(&cfg, &IconMode::Auto, "", "Ubuntu").unwrap();
        assert!(auto_url.starts_with("data:image/png;base64,"));
        assert_ne!(none_url, auto_url);
    }
}
